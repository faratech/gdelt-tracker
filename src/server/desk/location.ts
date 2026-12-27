import { COUNTRIES, findCountry } from "../../shared/countries.ts";
import { opening, type NewsReport, type ReportBody, type ReportParagraph } from "../../shared/reports.ts";
import { idOf } from "../../shared/links.ts";
import type { Article, Briefing } from "../../shared/types.ts";
import type { PlaceHint } from "../knowledge.ts";

export type PlaceIndex = ReadonlyMap<string, PlaceHint[]>;

const codes = new Map(COUNTRIES.map(({ code, name }) => [code, name]));
const aliases = new Map([
  ["US", "United States"], ["USA", "United States"], ["U.S.", "United States"], ["U.S.A.", "United States"],
  ["UK", "United Kingdom"], ["U.K.", "United Kingdom"], ["UAE", "United Arab Emirates"],
  ["DR Congo", "Democratic Republic of the Congo"], ["DRC", "Democratic Republic of the Congo"],
  ["Democratic Republic of Congo", "Democratic Republic of the Congo"],
  ["Gaza", "Gaza"], ["Gaza City", "Gaza City"],
]);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
const alternatives = (names: string[]) => names.sort((a, b) => b.length - a.length).map(escape).join("|");
const nations = alternatives([...aliases.keys(), ...COUNTRIES.map((c) => c.name)]);
const countryPattern = new RegExp(`(?<![\\p{L}'’.-])(${nations})(?![\\p{L}-])`, "gu");
const aliasPattern = new RegExp(`(?<![\\p{L}])(?:${alternatives([...aliases.keys()])})(?![\\p{L}])`, "gu");
const normal = (s: string) => s.replace(aliasPattern, (word) => aliases.get(word)!)
  .normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const contains = (text: string, words: string) => ` ${normal(text)} `.includes(` ${normal(words)} `);
const direction = "(?:north|south|east|west|northwest|northeast|southwest|southeast)";
const position = `(?:near|off(?: the coast of)?|outside|around|${direction} of|${direction}ern|central|coastal)`;
const prefix = new RegExp(`^(${position}) (?:the )?`, "iu");
const anchor = new RegExp(`\\b(in|at|across|throughout|inside|within|struck|hit|strikes? on|enter(?:ed)?|at the port of|through|${position}) (?:the )?$`, "iu");
const connector = /(?:\b(?:to|at) |^)(?:the )?$/u;
const unlocated = /^(?:unknown|none|n\/a|not (?:specified|reported|applicable|known)|multiple(?: locations)?|worldwide|global|international|online|undisclosed|various)$/iu;

/** The model may label a location only with names found in the cited
 * reporting. The event site must also occur in the article's opening.
 * No publisher-country metadata is available to this check. */
export function supportedLocation(text: string, body: ReportBody, citedText: string): boolean {
  if (text.length < 2 || text.length > 105 || unlocated.test(text) ||
      !/^\p{L}[\p{M}\p{L} .,’'&()-]*$/u.test(text)) return false;
  const parts = text.split(/, *| (?:and|&) /u);
  if (parts.length > 4 || !parts.every((p) => p.length > 1 && /\p{Lu}/u.test(p) && contains(citedText, p))) return false;
  const first = parts[0]!;
  const lead = [body.summary, body.happened[0]].filter((p) => p !== undefined).map((p) => p.text);
  return lead.some((t) => contains(t, first)) && !lead.some((t) => {
    // Never replace "near a city" with an assertion that it happened there.
    const found = new RegExp(`\\b(${position}) (?:the )?${escape(first)}(?!\\p{L})`, "iu").test(t);
    return !prefix.test(first) && found;
  });
}

interface Area {
  code: string;
  state?: string;
  sources: Set<string>;
}

/** Geographic hints help disambiguate a place already named by an
 * attributed lead. A mentioned capital, sports team, company name or
 * publisher address alone is insufficient. Preserve distance and bearing. */
export function located(report: NewsReport, places?: PlaceIndex): NewsReport {
  if (report.location || !report.happened.length) return report;
  const lead = opening(report).summary;
  const context = [report.headline, ...report.happened.map((p) => p.text)].join("\n");
  const location = findPlace([lead, report.happened[0]!], report.sources, context, places);
  return location ? { ...report, location } : report;
}

/** Short briefs have no article body. Only expose a marker for a
 * location named both in the brief and the cited headlines/excerpts. */
export function briefLocation(brief: Briefing, articles: Article[], places?: PlaceIndex): string | undefined {
  const lead = brief.points[0];
  if (!lead) return;
  const cited = new Set(lead.sources);
  const sources = articles.filter((a) => cited.has(idOf(a.url))).map((a) => ({ id: idOf(a.url), title: a.title, summary: a.summary }));
  const supporting = sources.map((a) => a.title + " " + a.summary).join("\n");
  const found = findPlace([lead], sources, supporting, places);
  if (found && contains(supporting, found.text.split(",")[0]!)) return found.text;
  return;
}

function findPlace(paragraphs: ReportParagraph[], sources: { id: string; title: string }[], text: string, places?: PlaceIndex): ReportParagraph | undefined {
  const names = new Map<string, Area | null>();
  for (const source of sources) {
    for (const [name, code, state] of places?.get(source.id) ?? []) {
      if (names.has(name)) {
        const known = names.get(name);
        if (known?.code !== code || known.state !== state) names.set(name, null);
        else known.sources.add(source.id);
      } else names.set(name, { code, state, sources: new Set([source.id]) });
    }
  }
  const localities = alternatives([...names.keys()].filter((n) => names.get(n) && !aliases.has(n)));
  const scan = localities ? new RegExp(`(?<![\\p{L}'’.-])(${localities})(?![\\p{L}-])`, "gu") : null;
  const context = [...sources.map((s) => s.title), text].join("\n");
  for (const p of paragraphs) {
    const start = p.text.slice(0, 320);
    const matches = [...start.matchAll(countryPattern), ...(scan ? start.matchAll(scan) : [])];
    matches.sort((a, b) => a.index - b.index || b[0].length - a[0].length);
    for (const match of matches) {
      const name = match[0];
      const before = start.slice(0, match.index);
      const after = start.slice(match.index + name.length);
      const venue = /^(?: airport| international airport| air force base| bases?| port| district| stadium)\b/iu.test(after);
      const city = /\b(?:at|in|near|outside) (?:an? |the )?((?:St\.? |San |Saint |Fort |New )?\p{Lu}[\p{L}’-]+(?: \p{Lu}[\p{L}’-]+){0,2}), $/u.exec(before);
      const cue = anchor.exec(before)?.[1] ?? (venue && connector.test(before) ? "at" : city?.[0].split(" ")[0]);
      const country = aliases.get(name) ?? findCountry(name)?.name;
      const area = names.get(name);
      // A country's own decision, election, economy or outbreak can have
      // national scope. Never turn a person's nationality into a venue.
      const national = country && (!before || before === "The ") && /^(?:['’]s | (?:voted|votes|raised|declared|placed|approved|has |will ))/u.test(after);
      if (!cue && !national) continue;
      if (/\b(?:from|between) [^,;.!?]{0,60}$/iu.test(before) && /^ to /iu.test(after)) continue;
      if (!country && (!area || !p.sources.some((id) => area.sources.has(id)))) continue;
      if (/\b(?:St|Mt|Fort|San|Port|New|West|North|South|East)\.? $/u.test(before)) continue;
      if (/^(?: (?:United|City FC|FC|State University|Times|Post|government|officials|authorities)\b)/iu.test(after)) continue;
      let label = country ?? name;
      if (!country && area) {
        const parent = codes.get(area.code);
        if (area.state && contains(context, area.state)) label += ", " + area.state;
        // A shared body of water cannot be assigned to the country of
        // one of its shorelines. Do not expand disputed jurisdictions.
        const specific = !/\b(?:lake|sea|river|gulf|ocean|strait|bay|border|Gaza|West Bank)\b/iu.test(name);
        if (specific && parent && parent !== label && (area.sources.size >= 2 || contains(context, parent))) label += ", " + parent;
      }
      if (city && area?.code === "US" && !area.state && city[1] && !contains(label, city[1])) label = city[1] + ", " + label;
      if (cue && prefix.test(cue + " ")) label = cue[0]!.toUpperCase() + cue.slice(1) + " " + label;
      return { text: label, sources: p.sources };
    }
  }
  return;
}
