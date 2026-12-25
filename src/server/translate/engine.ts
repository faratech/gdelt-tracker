import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { LanguageCode } from "./languages.ts";
import models from "./models.json" with { type: "json" };

const DOWNLOAD_TIMEOUT_MS = 30_000;

/** The parts of the Bergamot WebAssembly module used here. */
interface Deletable {
  delete(): void;
}
interface Vector<T> extends Deletable {
  push_back(value: T): void;
}
interface Memory extends Deletable {
  getByteArrayView(): Uint8Array;
}
interface Bergamot {
  asm: Record<string, (...args: number[]) => number>;
  BlockingService: new (options: { cacheSize: number }) => {
    translate(
      model: Deletable,
      texts: Vector<string>,
      options: Vector<object>,
    ): Deletable & { get(i: number): { getTranslatedText(): string } };
  };
  AlignedMemory: new (size: number, alignment: number) => Memory;
  AlignedMemoryList: new () => Vector<Memory>;
  TranslationModel: new (config: string, model: Memory, shortlist: Memory, vocabs: Vector<Memory>, quality: null) => Deletable;
  VectorString: new () => Vector<string>;
  VectorResponseOptions: new () => Vector<object>;
}

/** Matrix routines a browser may supply. Here the module's own are used. */
const GEMM = {
  int8_prepare_a: "int8PrepareAFallback",
  int8_prepare_b: "int8PrepareBFallback",
  int8_prepare_b_from_transposed: "int8PrepareBFromTransposedFallback",
  int8_prepare_b_from_quantized_transposed: "int8PrepareBFromQuantizedTransposedFallback",
  int8_prepare_bias: "int8PrepareBiasFallback",
  int8_multiply_and_add_bias: "int8MultiplyAndAddBiasFallback",
  int8_select_columns_of_b: "int8SelectColumnsOfBFallback",
};

const CONFIG = {
  "beam-size": 1,
  normalize: 1,
  "word-penalty": 0,
  "max-length-break": 128,
  "mini-batch-words": 1024,
  workspace: 16,
  "max-length-factor": 2,
  "skip-cost": true,
  "cpu-threads": 0,
  quiet: true,
  "quiet-translation": true,
  "gemm-precision": "int8shiftAlphaAll",
  alignment: "soft",
};

/** Runs Mozilla's translation models. Translating blocks, so use it in a worker. */
export class Engine {
  private readonly bergamot: Bergamot;
  private readonly service: InstanceType<Bergamot["BlockingService"]>;
  private readonly directory: string;
  /** Only one is kept: with several, the module runs out of its 2 GB of memory. */
  private loaded: { code: LanguageCode; model: Deletable } | null = null;

  private constructor(bergamot: Bergamot, directory: string) {
    this.bergamot = bergamot;
    this.service = new bergamot.BlockingService({ cacheSize: 0 });
    this.directory = directory;
  }

  /** @param script Path of bergamot-translator-worker.js, with its .wasm beside it. */
  static async start(script: string, directory: string): Promise<Engine> {
    const [glue, wasm] = await Promise.all([
      readFile(script, "utf8"),
      readFile(script.replace(/\.js$/, ".wasm")),
    ]);
    await mkdir(directory, { recursive: true });
    const bergamot = await new Promise<Bergamot>((resolve, reject) => {
      const module = {
        instantiateWasm(imports: WebAssembly.Imports, done: (instance: WebAssembly.Instance) => void) {
          const gemm = Object.fromEntries(
            Object.entries(GEMM).map(([name, own]) => [
              name,
              (...args: number[]) => (module as unknown as Bergamot).asm[own]?.(...args),
            ]),
          );
          WebAssembly.instantiate(new Uint8Array(wasm), { ...imports, wasm_gemm: gemm }).then(
            ({ instance }) => done(instance),
            reject,
          );
          return {};
        },
        onRuntimeInitialized: () => resolve(module as unknown as Bergamot),
      };
      // The script expects to find a variable named Module, not to be imported.
      new Function("Module", "require", "__dirname", glue)(module, createRequire(script), dirname(script));
    });
    return new Engine(bergamot, directory);
  }

  async translate(code: LanguageCode, texts: string[]): Promise<string[]> {
    const model = await this.load(code);
    const input = new this.bergamot.VectorString();
    const options = new this.bergamot.VectorResponseOptions();
    for (const text of texts) {
      input.push_back(text);
      options.push_back({ qualityScores: false, alignment: false, html: false });
    }
    const replies = this.service.translate(model, input, options);
    const translated = texts.map((_, i) => replies.get(i).getTranslatedText());
    for (const used of [input, options, replies]) used.delete();
    return translated;
  }

  private async load(code: LanguageCode): Promise<Deletable> {
    if (this.loaded?.code === code) return this.loaded.model;
    const files = models.languages[code];
    const [weights, shortlist, ...vocabs] = await Promise.all(
      [files.model, files.shortlist, ...files.vocabs].map((file) => this.file(file)),
    );
    this.loaded?.model.delete();
    this.loaded = null;
    const list = new this.bergamot.AlignedMemoryList();
    for (const vocab of vocabs) list.push_back(this.memory(vocab, 64));
    const config = Object.entries(CONFIG).map(([key, value]) => `${key}: ${value}\n`).join("");
    const model = new this.bergamot.TranslationModel(
      config,
      this.memory(weights!, 256),
      this.memory(shortlist!, 64),
      list,
      null,
    );
    this.loaded = { code, model };
    return model;
  }

  private memory(bytes: Buffer, alignment: number): Memory {
    const memory = new this.bergamot.AlignedMemory(bytes.length, alignment);
    memory.getByteArrayView().set(bytes);
    return memory;
  }

  /** Read a model file, downloading it the first time. */
  private async file({ path, sha256 }: { path: string; sha256: string }): Promise<Buffer> {
    const local = join(this.directory, `${sha256.slice(0, 16)}-${basename(path, ".gz")}`);
    const saved = await readFile(local).catch(() => null);
    if (saved && hash(saved) === sha256) return saved;

    const response = await fetch(`${models.baseUrl}/${path}`, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`model download answered HTTP ${response.status}`);
    const bytes = gunzipSync(await response.arrayBuffer());
    if (hash(bytes) !== sha256) throw new Error(`${basename(path)} is not the expected file`);
    await writeFile(`${local}.${process.pid}`, bytes);
    await rename(`${local}.${process.pid}`, local);
    return bytes;
  }
}

const hash = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");
