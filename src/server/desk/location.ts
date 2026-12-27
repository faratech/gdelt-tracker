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

const institution = /^ (?:United|FC|State University|Times|Post|Herald|Tribune|Daily|Times Magazine|News|government|officials|authorities|team|newspaper|military|embassy)\b/u;
const matchDay = /\b(?:match|scored?|goalkeeper|defeated|beat|win|wins|won|lost|league|tournament|victory|quarterback)\b/iu;
const postponed = /\b(?:may|might|could|proposed|weighs?|plans?|planning|considering|expected|possible|scheduled|would|will)\b/iu;

function incidental(name: string, before: string, after: string): boolean {
  if (institution.test(after) || / (?:FC|Post|Tribune|Times|Herald|Daily|News|United|University)$/u.test(name)) return true;
  if (matchDay.test(before + after)) {
    if (/^ City\b/u.test(after) || / (?:City|FC)$/u.test(name) && !anchor.test(before)) return true;
    if (/^ (?:won|beat|lost|defeated|scored|secured|striker|coach|player|goalkeeper)\b/iu.test(after) ||
      /\b(?:against|beat|defeated|victory over|lost to|played by) $/iu.test(before)) return true;
  }
  return false;
}

function relevantMention(text: string, candidate: string): boolean {
  const words = normal(candidate);
  const normalized = normal(text);
  if (!words || !` ${normalized} `.includes(` ${words} `)) return false;
  const pattern = new RegExp(`(?<![\\p{L}])${escape(candidate)}(?![\\p{L}])`, "giu");
  const matches = [...text.matchAll(pattern)];
  // Dotted country abbreviations can differ between the label and lead.
  return !matches.length || matches.some((m) =>
    !incidental(m[0], text.slice(0, m.index), text.slice(m.index + m[0].length)));
}

/** The model may label a location only with names found in the cited
 * reporting. The event site must also occur in the article's opening.
 * No publisher-country metadata is available to this check. */
export function supportedLocation(text: string, body: ReportBody, citedText: string): boolean {
  if (text.length < 2 || text.length > 105 || unlocated.test(text) ||
      !/^\p{L}[\p{M}\p{L} .,’'&()-]*$/u.test(text)) return false;
  const parts = text.split(/, *| (?:and|&) /u);
  if (parts.length > 4 || !parts.every((p) => p.length > 1 && /\p{Lu}/u.test(p) && contains(citedText, p))) return false;
  const first = parts[0]!;
  // A second country can feature in the same story as the event.
  // Reject a mismatched suffix if the source directly places the town
  // elsewhere. Separate national jurisdictions are valid in their own right.
  const last = parts.at(-1)!;
  if (parts.length > 1 && (aliases.has(last) || findCountry(last)) && !(aliases.has(first) || findCountry(first))) {
    const site = first.replace(prefix, "");
    const linked = new RegExp(`(?<!\\p{L})${escape(site)}(?:, | in )(${nations})(?![\\p{L}-])`, "gu");
    for (const link of citedText.matchAll(linked)) {
      if (normal(link[1]!) !== normal(last)) return false;
    }
  }
  const lead = [body.summary, body.happened[0]].filter((p) => p !== undefined).map((p) => p.text);
  return lead.some((t) => relevantMention(t, first)) && !lead.some((t) => {
    // Never replace "near a city" with an assertion that it happened there.
    const found = new RegExp(`\\b(${position}) (?:the )?${escape(first)}(?!\\p{L})`, "iu").test(t);
    return !prefix.test(first) && found;
  });
}

// A local lead can name a state without naming its country. Resolve
// only an explicit pairing in the same cited text as the named area.
// For example, "in West Bengal state" and "India’s West Bengal state".
const regional = new RegExp(`(?<![\\p{L}.-])(${nations})['’]s ((?:\\p{Lu}[\\p{L}’'-]{1,30} ){1,3})([Ss]tate|[Pp]rovince|[Pp]refecture|[Cc]ounty|[Dd]istrict)(?![\\p{L}-]| University| College| Police)`, "gu");
export function reportedRegion(lead: ReportParagraph, reports: { id: string; text: string }[]): ReportParagraph | undefined {
  if (!/\b(?:state|province|prefecture|county|district)\b/iu.test(lead.text)) return;
  const found = new Map<string, string[]>();
  for (const { id, text } of reports) {
    if (!lead.sources.includes(id)) continue;
    for (const [, country, place, type] of text.matchAll(regional)) {
      const name = place! + type!;
      const mention = new RegExp(`\\b(?:in|throughout|across|within) (?:${escape(country!)}['’]s )?${escape(name)}(?![\\p{L}-]| University| College| Police)`, "iu");
      if (!mention.test(lead.text)) continue;
      const label = name + ", " + (aliases.get(country!) ?? country!);
      const ids = found.get(label) ?? [];
      if (!ids.includes(id)) ids.push(id);
      found.set(label, ids);
    }
  }
  const candidate = found.size === 1 && [...found][0];
  return candidate ? { text: candidate[0], sources: candidate[1].slice(0, 2) } : undefined;
}

interface Area {
  code: string;
  state?: string;
  sources: Set<string>;
}

/** Geographic hints help disambiguate a place already named by an
 * attributed lead. A mentioned capital, sports team, company name or
 * publisher address alone is insufficient. Preserve distance and bearing. */
export function inferLocation(report: ReportBody & Pick<NewsReport, "sources">, places?: PlaceIndex): ReportParagraph | undefined {
  if (!report.happened.length) return;
  const lead = opening(report).summary;
  const context = [report.headline, ...report.happened.map((p) => p.text)].join("\n");
  // Some older leads describe a journey or a response before identifying
  // the site. Accept a later sentence only when it explicitly locates
  // the same kind of event named in the opening or headline.
  const sites: ReportParagraph[] = [];
  for (const paragraph of report.happened.slice(1)) {
    for (const match of paragraph.text.matchAll(/\b(?:the )?(crash|collision|fire|explosion|shooting|attack|earthquake|accident|incident|protest|match|hearing|vote|meeting) (?:occurred|happened|took place|was held|broke out) (?:at|in|near|outside) [^.!?]+/giu)) {
      if (contains(report.headline + " " + lead.text, match[1]!)) sites.push({ ...paragraph, text: match[0] });
    }
  }
  const openingLines = [...new Set([lead, report.happened[0]!])];
  let location = findPlace([...openingLines, ...sites], report.sources, context, places);
  if (!location) {
    // "Near" and "off" are often clearer in the headline than in a
    // technical opening. Keep the qualifier and require agreement from
    // at least two of the cited titles before labelling the event.
    const headline = { text: report.headline, sources: report.sources.map((s) => s.id) };
    const candidate = findPlace([headline], report.sources, context, places);
    if (candidate && prefix.test(candidate.text) && !postponed.test(report.headline.split(/\s+(?:as|while|after)\s+/iu)[0]!)) {
      const supporting = report.sources.filter((s) => contains(s.title, candidate.text));
      if (supporting.length >= 2) location = { text: candidate.text, sources: supporting.slice(0, 2).map((s) => s.id) };
    }
  }
  if (!location) {
    for (const p of openingLines) {
      const venue = /\b(?:at|inside) (?:the )?((?:\p{Lu}[\p{L}\p{M}’'.-]* ){1,5}(?:Park|Stadium|Ground|Arena|Field|Ballpark|Dome|Racecourse))\b/u.exec(p.text)?.[1];
      if (venue && matchDay.test(p.text)) {
        location = { text: venue, sources: p.sources };
        break;
      }
      // Regional weather coverage can span many cities. Only expand a
      // named coast when multiple source records put a named locality
      // from the lead in the same country.
      const coast = /\b(?:along|across|on) the ((?:East|West|Gulf|Atlantic|Pacific) Coast)\b(?! of)/u.exec(p.text)?.[1];
      if (!coast || !places || !/\b(?:storms?|alerts?|weather|warnings?|winds?|rain|flood\w*|snow\w*|hurricane)\b/iu.test(p.text)) continue;
      const mentions = new Map<string, Set<string>>();
      for (const { id } of report.sources) for (const [name, code] of places.get(id) ?? []) {
        if (name === coast || !contains(p.text, name)) continue;
        const ids = mentions.get(code) ?? new Set();
        ids.add(id);
        mentions.set(code, ids);
      }
      const [country, ids] = [...mentions.entries()][0] ?? [];
      if (mentions.size === 1 && country && codes.has(country) && ids && ids.size >= 2 && p.sources.some((id) => ids.has(id))) {
        location = { text: coast + ", " + codes.get(country), sources: p.sources };
        break;
      }
    }
  }
  return location;
}

/** Preserve legacy hints without changing a new edition after review. */
export function located(report: NewsReport, places?: PlaceIndex): NewsReport {
  if (report.location !== undefined) return report;
  const location = inferLocation(report, places);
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
      const clause = before.split(/[.!?;]/u).at(-1)!;
      const arrival = /\b(?:landed|moved|arrived|relocated|deployed|repositioned|transferred)\b[^.!?;]{0,125}\bto $/iu.test(clause) && !postponed.test(clause);
      const target = /\b(?:attack|strike|bombardment|missile|drone)\b[^.!?;]{0,60}\btarget(?:ed|ing) (?:the )?$/iu.test(clause) && !postponed.test(clause);
      const cue = anchor.exec(before)?.[1] ?? (arrival || target || venue && connector.test(before) && !postponed.test(clause) ? "at" : city?.[0].split(" ")[0]);
      const country = aliases.get(name) ?? findCountry(name)?.name;
      const area = names.get(name);
      // A country's own decision, election, economy or outbreak can have
      // national scope. Never turn a person's nationality into a venue.
      const national = country && (!before || before === "The ") && /^(?:['’]s | (?:voted|votes|raised|declared|placed|approved|has |will ))/u.test(after);
      if (!cue && !national) continue;
      if (/\b(?:from|between) [^,;.!?]{0,60}$/iu.test(before) && /^ to /iu.test(after)) continue;
      if (!country && (!area || !p.sources.some((id) => area.sources.has(id)))) continue;
      if (/\b(?:St|Mt|Fort|San|Port|New|West|North|South|East)\.? $/u.test(before)) continue;
      if (incidental(name, before, after) || /^ (?:government|officials|authorities)\b/iu.test(after)) continue;
      let label = country ?? name;
      if (!country && area) {
        const explicit = after.startsWith(", ") ? [...after.slice(2).matchAll(countryPattern)].find((m) => !m.index)?.[0] : undefined;
        const parent = explicit ? aliases.get(explicit) ?? findCountry(explicit)?.name : codes.get(area.code);
        if (/^ district\b/iu.test(after) && !/ district$/iu.test(name)) label += " district";
        if (area.state && contains(context, area.state)) label += ", " + area.state;
        // A shared body of water cannot be assigned to the country of
        // one of its shorelines. Do not expand disputed jurisdictions.
        const specific = !/\b(?:lake|sea|river|gulf|ocean|strait|bay|border|Gaza|West Bank)\b/iu.test(name);
        if (specific && parent && parent !== label && (explicit || area.sources.size >= 2 || contains(context, parent))) label += ", " + parent;
      }
      if (city && area?.code === "US" && !area.state && city[1] && !contains(label, city[1])) label = city[1] + ", " + label;
      if (cue && prefix.test(cue + " ")) label = cue[0]!.toUpperCase() + cue.slice(1) + " " + label;
      return { text: label, sources: p.sources };
    }
  }
  return;
}
