import models from "./models.json" with { type: "json" };

export type LanguageCode = keyof typeof models.languages;

/** GDELT's names for languages, where they differ from the usual English one. */
const ALIASES: Record<string, LanguageCode> = {
  bengali: "bn",
  chineset: "zh_hant",
  farsi: "fa",
  filipino: "tl",
  tagalog: "tl",
  "norwegian nynorsk": "nn",
  uighur: "ug",
};

const names = new Intl.DisplayNames("en", { type: "language" });
const CODES = new Map<string, LanguageCode>(Object.entries(ALIASES));
for (const code of Object.keys(models.languages) as LanguageCode[]) {
  const name = names.of(code.replace("_", "-"))?.toLowerCase();
  if (name && !CODES.has(name)) CODES.set(name, code);
}

/** Common characters that are written differently in Simplified Chinese. */
const TRADITIONAL = /[國會說時實體經對發開關無從這個們過還進電話車門問間東長馬龍災東報學點區黨軍島灣縣廣傳題樓]/;

/** The model that reads this headline, or undefined if there is none. */
export function modelFor(language: string, title: string): LanguageCode | undefined {
  const code = CODES.get(language.toLowerCase());
  return code === "zh" && TRADITIONAL.test(title) ? "zh_hant" : code;
}
