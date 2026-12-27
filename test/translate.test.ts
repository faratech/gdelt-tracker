import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { modelFor } from "../src/server/translate/languages.ts";
import { Translator, type Backend } from "../src/server/translate/translator.ts";
import type { Article, Translation } from "../src/shared/types.ts";
import { fixtureGet } from "../src/server/fixture.ts";
import { readFileSync } from "node:fs";

const article = (n: number, language: string): Article => ({
  url: `https://a.test/${n}`, title: `Title ${n}`, summary: "", seenAt: n, image: null,
  domain: "a.test", language, country: "", relevance: 0,
});

function setUp(translate: Backend["translate"] = async (_, texts) => texts.map((t) => `${t} in English`)) {
  const calls: [string, number][] = [];
  const translator = new Translator(
    { translate: (code, texts) => (calls.push([code, texts.length]), translate(code, texts)) },
    () => undefined,
  );
  const run = async (articles: Article[], signal = new AbortController().signal) => {
    const all: Translation[] = [];
    for await (const batch of translator.translate(articles, "title", signal)) all.push(...batch);
    return all;
  };
  return { calls, run };
}

describe("translation", () => {
  it("knows GDELT's language names, and which kind of Chinese a headline is", () => {
    assert.equal(modelFor("Turkish", ""), "tr");
    assert.equal(modelFor("Serbian", ""), "sr");
    assert.equal(modelFor("Norwegian", ""), "no");
    assert.equal(modelFor("Persian", ""), "fa");
    assert.equal(modelFor("Chinese", "北海道强震"), "zh");
    assert.equal(modelFor("Chinese", "日本氣象廳: 會有地震"), "zh_hant");
    assert.equal(modelFor("English", ""), undefined);
    assert.equal(modelFor("Armenian", ""), undefined);
    assert.equal(modelFor("", ""), undefined);
  });

  it("translates by language in batches, and only once", async () => {
    const { calls, run } = setUp();
    const articles = Array.from({ length: 20 }, (_, i) => article(i, i % 2 ? "French" : "English"));
    const all = await run(articles);
    assert.equal(all.length, 10);
    assert.deepEqual(all[0], { url: "https://a.test/1", text: "Title 1 in English" });
    assert.deepEqual(calls, [["fr", 8], ["fr", 2]]);
    assert.equal((await run(articles)).length, 10);
    assert.equal(calls.length, 2);
  });

  it("shares work between readers who ask at the same time", async () => {
    const { calls, run } = setUp();
    const articles = [article(1, "French")];
    const [a, b] = await Promise.all([run(articles), run(articles)]);
    assert.deepEqual(a, b);
    assert.equal(calls.length, 1);
  });

  it("only caches non-empty results and retries gaps in a partial batch", async () => {
    let index = 0;
    const { calls, run } = setUp(async () => index++ === 0 ? ["First", "  "] : ["Second", "Third"]);
    const articles = [article(1, "French"), article(2, "French"), article(3, "French")];
    assert.deepEqual((await run(articles)).map((t) => t.text), ["First"]);
    assert.deepEqual((await run(articles)).map((t) => t.text), ["First", "Second", "Third"]);
    assert.equal((await run(articles)).length, 3);
    assert.deepEqual(calls, [["fr", 3], ["fr", 2]]);
  });

  it("carries on with other languages when one fails, and does not keep trying it", async () => {
    const { calls, run } = setUp(async (code, texts) => {
      if (code === "fr") throw new Error("no model");
      return texts;
    });
    const articles = [article(1, "French"), article(2, "Greek")];
    assert.deepEqual((await run(articles)).map((t) => t.url), ["https://a.test/2"]);
    await run(articles);
    assert.deepEqual(calls.map(([code]) => code), ["fr", "el"]);
  });

  it("stops when the reader leaves", async () => {
    const left = new AbortController();
    const { calls, run } = setUp(async (_, texts) => (left.abort(), texts));
    await run(Array.from({ length: 20 }, (_, i) => article(i, "French")), left.signal);
    assert.equal(calls.length, 1);
  });
});

describe("sample data", () => {
  it("does not answer other searches with earthquake articles", async () => {
    const get = fixtureGet(readFileSync(new URL("./fixture.json", import.meta.url), "utf8"));
    const count = async (query: string): Promise<number> => {
      const url = new URL(`http://x/?${new URLSearchParams({ query, timespan: "7d" })}`);
      return (JSON.parse((await get(url, 0)).body) as { articles: unknown[] }).articles.length;
    };
    assert.ok((await count('"earthquake"')) > 150);
    assert.equal(await count('"football"'), 0);
    const van = await count('"van"');
    assert.ok(van > 0 && van < 150);
    assert.equal(await count("(van OR football)"), van);
    assert.equal(await count("earthquake -van"), await count("earthquake") - van);
  });
});
