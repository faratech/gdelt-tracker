import { isPlain, OPERATOR, plainWords } from "../shared/query.ts";

/** Scripts written without spaces between words, or with endings joined on. Each character is indexed by itself. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu;

/** Prepare text for the index. Searches go through the same step, so both split alike. */
export const toIndexed = (text: string): string => text.normalize("NFC").replace(UNSPACED, " $& ").replace(/\s+/g, " ").trim();

const HAS_TEXT = /[\p{L}\p{N}]/u;

/** One word or phrase, in the index's own syntax. */
function phrase(text: string): string | null {
  if (!HAS_TEXT.test(text)) return null;
  const words = toIndexed(text).replaceAll('"', " ").trim();
  const last = /[\p{L}\p{M}\p{N}]+$/u.exec(words)?.[0] ?? "";
  // "election" also finds "elections".
  if (/[a-z0-9]$/i.test(last)) return `("${words}" OR "${words}s")`;
  // Words in many other alphabets change their endings.
  if (last.length > 3 && !/\p{Script=Latin}/u.test(last)) return `"${words}" *`;
  return `"${words}"`;
}

type Token = { kind: "(" } | { kind: ")" } | { kind: "or" } | { kind: "term"; text: string; not: boolean };

function* tokens(q: string): Generator<Token | null> {
  for (const [, not, quoted, symbol, word] of q.matchAll(/(-?)"([^"]*)"|([()])|([^\s"()]+)/g)) {
    if (symbol) yield symbol === "(" ? { kind: "(" } : { kind: ")" };
    else if (word === "OR") yield { kind: "or" };
    else if (word === "AND") continue;
    // These need GDELT.
    else if (word && OPERATOR.test(word)) yield null;
    else if (word) yield { kind: "term", text: word.replace(/^-/, ""), not: word.startsWith("-") };
    else yield { kind: "term", text: quoted ?? "", not: not === "-" };
  }
}

/**
 * Put a search in the index's syntax, or return null if only GDELT can answer
 * it. All words have to match, in any order. Quotes hold a phrase together,
 * (a OR b) means either, and -word leaves a word out.
 */
export function toMatch(q: string): string | null {
  const list = [...tokens(isPlain(q) ? plainWords(q).join(" ") : q)];
  let at = 0;

  /** Everything up to a closing bracket or the end. */
  const group = (): string | null => {
    const either: string[] = [];
    let all: string[] = [];
    let none: string[] = [];
    const close = (): boolean => {
      if (all.length === 0) return false;
      const wanted = all.join(" AND ");
      either.push(none.length > 0 ? `((${wanted}) NOT (${none.join(" OR ")}))` : `(${wanted})`);
      [all, none] = [[], []];
      return true;
    };
    for (; at < list.length; at++) {
      const token = list[at];
      if (!token) return null;
      if (token.kind === ")") break;
      if (token.kind === "or") {
        if (!close()) return null;
      } else if (token.kind === "(") {
        at++;
        const inner = group();
        if (inner === null || list[at]?.kind !== ")") return null;
        all.push(inner);
      } else {
        const text = phrase(token.text);
        if (text === null) return null;
        (token.not ? none : all).push(text);
      }
    }
    return close() ? `(${either.join(" OR ")})` : null;
  };
  const match = group();
  return at === list.length ? match : null;
}
