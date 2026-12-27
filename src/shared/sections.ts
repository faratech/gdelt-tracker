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
  world: /\b(ukrain\w*|russian?s?|gaza|israeli?s?|iran\w*|kremlin|nato|ceasefire|troops|missiles?|airstrikes?|war|embassy|foreign minister|united nations|refugees|pope|earthquake|militants?)\b/i,
  politics: /\b(trump|president|senat\w+|congress\w*|parliament|elections?|ministers?|governor|supreme court|democrats?|republicans?|white house|legislation|lawmakers?|mayor|vot(e|es|ers|ing))\b/i,
  business: /\b(stocks?|shares (fall|rise|jump|drop|slide|gain|slip|surge|climb)|(stock|bond|housing|oil|job|labou?r) markets?|economy|inflation|tariffs?|trade deal|earnings|revenue|investors?|bank\w*|interest rates?|merger|acquisition|billion|ipo|oil prices?|gold|bitcoin|crypto\w*|retail\w*|jobs report|gdp|ceo)\b/i,
  technology: /\b(ai|artificial intelligence|chatgpt|openai|anthropic|nvidia|chips?|semiconductors?|iphone|android|smartphones?|software|apps|cyber\w*|hackers?|robots?|google|microsoft|apple|meta|tiktok|data cent(er|re)s?)\b/i,
  science: /\b(nasa|spacex|astronom\w+|astronauts?|scientists?|researchers|telescope|planet|asteroid|climate|species|fossils?|satellites?|storm|hurricane|winter weather|snow\w*|flooding|wildfires?|emissions|physicists?|moon)\b/i,
  health: /\b(health(care)?|cancer|vaccin\w+|virus|flu|disease|patients|drugs?|fda|medic\w+|covid\S*|measles|outbreak|surgery|diet|obesity|mental health|nhs)\b/i,
  sport: /\b(nfl|nba|nhl|mlb|ufc|fifa|uefa|premier league|champions league|quarterback|touchdowns?|coach|playoffs?|striker|midfielder|knockout|boxing(?! day)|cricket|wickets?|tennis|grand prix|olympi\w+|world cup|season opener|head-to-head|lakers|knicks|warriors|cowboys|chiefs|steelers|packers|arsenal|chelsea|liverpool|innings|batting|bowl game|injury report|vs\.?|test match)\b/i,
  culture: /\b(movies?|films?|box office|actors?|actress|singer|album|songs?|netflix|celebrit\w+|hollywood|bollywood|grammys?|oscars?|emmys?|tv|concert|museum|taylor swift|beyonc[eé]|season \d|trailer|royals?|king charles|kardashian|streaming|novel)\b/i,
};

const names = Object.keys(SECTIONS) as Section[];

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

/** A subject counts if it has at least this share of the leading one's votes. */
const CLOSE = 0.5;
/** What the headlines are worth, in outlets that filed the story under a subject. They weigh as much as all of those. */
const HEADLINES = 3;
const ENOUGH = 1.5;

/**
 * Which sections a story belongs in. Most outlets do not say, but among many
 * reports of one story some file it under a subject, and headlines tell the rest.
 */
export function sectionsOf(articles: Pick<Article, "title" | "url">[]): Section[] {
  const votes = new Map<Section, number>();
  const add = (name: Section, by: number): void => void votes.set(name, (votes.get(name) ?? 0) + by);
  const folders = articles.map(({ url }) => folderOf(url)).filter((name) => name !== undefined);
  for (const folder of folders) add(folder, 1);
  const each = Math.max(HEADLINES, folders.length) / articles.length;
  for (const { title } of articles) {
    // Avoid interpreting a television programme as a football club.
    const text = title.replace(/\bmade in chelsea\b/gi, "TV show");
    for (const name of names) if (WORDS[name].test(text)) add(name, each);
  }
  // Almost anything abroad is filed under world, so a real subject does not need as many votes.
  const top = Math.max(0, ...votes.values());
  return names.filter((name) => {
    const count = votes.get(name) ?? 0;
    return count >= ENOUGH && count >= top * CLOSE;
  });
}
