/** JSON.parse silently keeps the last of two identically named fields.
 * Count the member separators outside strings, including escaped keys,
 * and compare with the number of fields that survived parsing. */
export function modelJson(text: string): unknown {
  let fields = 0;
  const result: unknown = JSON.parse(text, (_key, value: unknown) => {
    if (value && typeof value === "object" && !Array.isArray(value)) fields += Object.keys(value).length;
    return value;
  });
  for (const match of text.matchAll(/"(?:[^"\\]|\\.)*"|:/gu)) {
    if (match[0] === ":") fields--;
  }
  if (fields) throw new SyntaxError("Repeated field in model response");
  return result;
}

export function exactFields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every((k) => Object.hasOwn(value, k));
}

export function passage(numbers: number[], minItems: number) {
  return {
    type: "object", required: ["text", "sources"], additionalProperties: false,
    properties: {
      text: { type: "string" },
      sources: { type: "array", minItems, maxItems: Math.min(2, numbers.length), items: { type: "integer", enum: numbers } },
    },
  };
}
