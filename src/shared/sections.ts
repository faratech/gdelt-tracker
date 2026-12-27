import { idOf } from "./links.ts";
import type { Article } from "./types.ts";

export const SECTIONS = {
  world: "World",
  politics: "Politics",
  business: "Business",
  technology: "Technology",
  science: "Science",
  health: "Health",
  sport: "Sport",
  culture: "Culture",
} as const;

export type Section = keyof typeof SECTIONS;
export const isSection = (value: unknown): value is Section => typeof value === "string" && Object.hasOwn(SECTIONS, value);

/** Folder names that outlets use in the addresses of their articles, as in /sport/football/. */
const FOLDERS: Record<Section, RegExp> = {
  world: /^(world|international|global|world-news|asia|europe|africa|middle-?east|americas)$/,
  politics: /^(politics|elections?|government|congress|white-house|us-politics)$/,
  business: /^(business|economy|markets?|finance|money|companies|investing|stocks?|economics)$/,
  technology: /^(tech|technology|gadgets|ai|artificial-intelligence|cybersecurity|gaming)$/,
  science: /^(science|environment|climate|space|climate-change|weather|nature)$/,
  health: /^(health|healthcare|wellness|medical|medicine|health-news)$/,
  sport: /^(sports?|football|soccer|nfl|nba|nhl|mlb|cricket|baseball|basketball|hockey|golf|tennis|boxing|rugby|motorsports?|wwe|mma|f1|college-\w+)$/,
  culture: /^(entertainment|culture|celebrity|celebrities|celebs|movies?|film|music|tv|tv-shows|arts|showbiz|television|books|bollywood)$/,
};

/** Words that show the subject where the addresses do not. */
const WORDS: Record<Section, RegExp> = {
  world: /\b(ukrain\w*|russian?s?|gaza|israeli?s?|iran\w*|kremlin|nato|ceasefire|troops|stampede|crowd crush|cross-border|missiles?|airstrikes?|war|embassy|foreign minister|united nations|refugees|pope|earthquake|militants?)\b/i,
  politics: /\b(trump|president|government|senat\w+|congress\w*|parliament|elections?|ministers?|governor|supreme court|democrats?|republicans?|white house|legislation|lawmakers?|mayor|vot(e|es|ers|ing))\b/i,
  business: /\b(stocks?|(?:transfer|sell|buy|distribute|donate) (?:\w+ )?shares|shares (fall|rise|jump|drop|slide|gain|slip|surge|climb)|(stock|bond|housing|oil|job|labou?r|currency|commodity) markets?|economy|inflation|tariffs?|trade deal|earnings|revenue|investors?|(?<!west )banks?|banking|bankruptc\w*|interest rates?|central bank|forex|nasdaq|dow jones|s&p 500|rupee|dividends?|industrial profits?|corporate|debt|economic|economists?|industrial output|exports?|imports?|unemployment|merger|acquisition|ipo|oil prices?|gold prices?|bitcoin|crypto\w*|retail\w*|jobs report|gdp|ceo)\b/i,
  technology: /\b(ai|artificial intelligence|chatgpt|openai|anthropic|nvidia|microchips?|chipmakers?|chipsets?|memory chips?|chip (?:production|exports?|manufacturing)|chipmaking|processors?|linux|windows 1[01]|smartwatch\w*|laptops?|databases?|ransomware|malware|passwords?|data breach|semiconductor\w*|iphone|android|smartphones?|software|apps|cyber(?![- ]?fraud)\w*|hackers?|robots?|google|microsoft|apple|meta|tiktok|whatsapp|instagram|samsung|playstation|xbox|macbook|pixel phones?|chatbots?|data cent(er|re)s?)\b/i,
  science: /\b(spacex(?=.*\b(?:launch\w*|starship|orbit\w*|rocket\w*)\b)|nasa|space (?:station|exploration|mission|telescope)|lunar|rocket launch|astronom\w+|astronauts?|scientists?|researchers|telescope|planet|asteroid|climate|species|fossils?|satellites?|research team|galaxies|galaxy cluster|neuroscience|genome|quantum|dinosaurs?|archaeolog\w*|scientific|storm|hurricane|winter weather|snow(?:fall|storms?|ing|y)?|flooding|wildfires?|emissions|physicists?|moon)\b/i,
  health: /\b(health(care)?|cancer|vaccin\w+|virus|flu|diseases?|patients?|ebola|pandemic|antibiotics?|clinical trials?|hiv|malaria|dengue|diabetes|dementia|doctors?|treatments?|fda|medic(?:al(?! episode)|ine|are|aid|ations?)|covid\S*|measles|outbreak|surgery|diet|obesity|mental health|nhs)\b/i,
  sport: /\b(bowl (?:game|win|victory|streak|loss)|(?:quarterback|cactus|mayo|cotton|rose|sugar|orange|fiesta) bowl|nfl|nba|nhl|mlb|ufc|fifa|uefa|premier league|champions league|quarterback|touchdowns?|coach|playoffs?|striker|midfielder|knockout|boxing(?! day)|cricket|wickets?|tennis|grand prix|olympi\w+|world cup|season opener|head-to-head|bbl|legspinner|batsman|fast bowler|bowlers?|wicketkeeper|ipl|derby|skipper|hat-trick|lakers|knicks|warriors|cowboys|chiefs|steelers|packers|arsenal|chelsea|liverpool|innings|batting|bowl game|injury report|goalkeepers?|ballon d.or|hat.trick|test match|f1|formula one|football|basketball|\d+ points?(?:,| (?:as|in|and))|\d+ assists?|matches|team india|baseball|boxing day test)\b/i,
  culture: /\b(first edition|rare book|book fair|book prize|movies?|films?|cinema|box office|broadway|filmmakers?|directors? guild|actors?|actress|singer|album|songs?|netflix|celebrit\w+|hollywood|bollywood|grammys?|oscars?|emmys?|tv|concert|museum|taylor swift|beyonc[eé]|season \d|trailer|royals?|king charles|kardashian|streaming|novel|cast member|(?<!medical )episodes?|hbo|series finale|screenplay|festivals?|comedians?|reality show|pop star|rapper|musicians?)\b/i,
};

const names = Object.keys(SECTIONS) as Section[];
/** Compact votes stored by the Global Knowledge Graph reader. */
export const sectionBit = (section: Section): number => 1 << names.indexOf(section);

function folderOf(url: string): Section | undefined {
  if (!URL.canParse(url)) return undefined;
  // The last part is the article itself.
  const { hostname, pathname } = new URL(url);
  const folders = [hostname.split(".")[0] ?? "", ...pathname.toLowerCase().split("/").slice(1, -1)];
  // The deepest one says most: /world/sport/ is about sport.
  for (const folder of folders.reverse()) {
    const found = names.find((name) => FOLDERS[name].test(folder) || FOLDERS[name].test(folder.replace(/-?news-?/, "")));
    if (found) return found;
  }
  return undefined;
}

export interface Assignment {
  section: Section;
  /** Agreement with this section, including the strongest alternative. */
  fit: number;
}

type Filing = Pick<Article, "title" | "url"> & Partial<Pick<Article, "summary">>;

/** File the story once, with a second section for genuine crossovers.
 * Each publisher gets one vote per channel. A lone tag or one stray
 * headline in a large story cannot cause a second placement. */
export function classify(articles: Filing[], topics?: ReadonlyMap<string, number>,
  phrases?: ReadonlyMap<string, { sections: number }>): Assignment[] {
  if (!articles.length) return [];
  const folders = new Map<Section, number>(), titles = new Map<Section, number>(), tags = new Map<Section, number>();
  const excerpts = new Map<Section, number>();
  const add = (counts: Map<Section, number>, name: Section) => counts.set(name, (counts.get(name) ?? 0) + 1);
  let filed = 0, matched = 0, emergencies = 0, personalHealth = 0, winterSport = 0;
  for (const { url, title, summary } of articles) {
    const folder = folderOf(url);
    if (folder) {
      add(folders, folder);
      filed++;
    }
    // One publisher has one vote, even when both GDELT feeds agree.
    const key = idOf(url);
    const graph = topics?.get(key);
    const mask = (graph ?? 0) | (phrases?.get(key)?.sections ?? 0);
    if (graph !== undefined || mask) matched++;
    const text = title.replace(/\bmade in chelsea\b/giu, "TV show");
    if (/\b(?:stampede|crowd crush|killed|shooting|stabbing|murder|airstrike|militant attack|body (?:of|found)|found dead|bus crash|car crash|killing|drown(?:ed|ing))\b/iu.test(text)) emergencies++;
    if (WORDS.sport.test(text) || WORDS.culture.test(text) || folder === "sport" || folder === "culture") personalHealth++;
    if (/\b(?:winter olympics|skiing|snowboard\w*)\b/iu.test(text)) winterSport++;
    for (const name of names) {
      if (WORDS[name].test(text)) add(titles, name);
      if (summary && mask && (mask & sectionBit(name)) && WORDS[name].test(summary.slice(0, 260))) add(excerpts, name);
      if (mask && (mask & sectionBit(name))) add(tags, name);
    }
  }
  const votes = names.map((section) => {
    const n = folders.get(section) ?? 0, h = titles.get(section) ?? 0, g = tags.get(section) ?? 0;
    // Many outlets use World as a catch-all. Strong evidence for a more
    // specific section should survive that broad filing.
    const desk = (section === "world" ? 0.65 : 1) * n / Math.max(3, filed);
    const words = h / articles.length;
    const support = g >= 2 ? g / Math.max(3, matched, articles.length / 2) : 0;
    const confirms = (excerpts.get(section) ?? 0) >= Math.max(2, articles.length * 0.35);
    // Full-text topics can reflect background or an incidental reference.
    // Require corroboration from publisher placement or the article lead.
    const direct = n >= 2 || words >= 0.5 || (words >= 0.15 && (n > 0 || g >= 2));
    // A personal diagnosis, a sports injury or an attack on a company
    // named Health rarely tells readers about health policy or medicine.
    const incidental = !n && ((section === "health" &&
      (personalHealth >= articles.length / 2 || ((titles.get("technology") ?? 0) >= articles.length / 2 && g < 2)))
      || (section === "science" && winterSport >= articles.length / 2 && g < 2));
    const incident = emergencies >= articles.length * 0.45 && section !== "world" &&
      !(section === "health" && h >= articles.length / 2) && n < articles.length / 4;
    const score = desk + words + 0.40 * support + (confirms ? 0.14 : 0);
    const eligible = !incidental && !incident && (direct || (support >= 0.5 && confirms));
    return { section, score, eligible };
  });
  votes.sort((a, b) => b.score - a.score);
  const top = votes.find((v) => v.eligible)?.score ?? 0;
  return votes.filter((v) => v.eligible && v.score >= Math.max(0.32, top * 0.52))
    .slice(0, 2).map(({ section, score }) => ({ section, fit: Math.min(1, score / Math.max(top, 0.9)) }));
}

export function sectionsOf(articles: Filing[]): Section[] {
  return classify(articles).map((v) => v.section);
}
