import type { Article } from "../shared/types.ts";
import type { Drawing } from "./drawings.ts";

/** Words in headlines that call for a drawing. Earlier ones win a tie. */
const SUBJECTS: [Drawing, RegExp][] = [
  ["quake", /\b(earthquakes?|quake|tremors?|aftershocks?|seismic)\b/i],
  ["flame", /\b(wild|bush|forest )fires?\b|\bblaze\b|\bfirefighters?\b/i],
  ["flood", /\b(floods?|flooding|flooded|tsunami|dam burst)\b/i],
  ["cyclone", /\b(hurricane|typhoon|cyclone|tornado\w*|tropical storm)\b/i],
  ["snow", /\b(snow\w*|blizzard|ice storm|winter storm|avalanche|frost|freezing)\b/i],
  ["storm", /\b(storms?|thunderstorms?|lightning|heavy rain|strong winds)\b/i],
  ["heat", /\b(heat ?wave|drought|climate|global warming|record (heat|temperatures?))\b/i],
  ["ballot", /\b(elections?|ballots?|voters?|voting|polls (open|close)|referendum|primary election|runoff)\b/i],
  ["scales", /\b(court|judges?|lawsuits?|sues?|sued|on trial|verdict|ruling|prosecut\w+|indict\w+|sentenced)\b/i],
  ["capitol", /\b(parliament|senat\w+|congress|lawmakers?|legislation|cabinet|prime minister|white house|bill passes)\b/i],
  ["talks", /\b(talks|summit|negotiat\w+|diplomat\w*|treaty|peace deal|foreign ministers?|ambassador)\b/i],
  ["coin", /\b(inflation|interest rates?|central bank|federal reserve|bank of \w+|rate (cut|hike)s?|currency|bitcoin|crypto\w*|banks?|tax(es)?|budget)\b/i],
  ["ship", /\b(tariffs?|exports?|imports?|cargo|container ships?|shipping|port strike|trade (deal|war|talks))\b/i],
  ["oil", /\b(oil|crude|opec\+?|barrels?|petrol|gasoline|fuel prices?|gas prices?)\b/i],
  ["turbine", /\b(wind (farm|power|turbines?)|solar|renewables?|power (grid|plant|outage)|electricity|energy)\b/i],
  ["chart", /\b(stocks?|shares|markets?|wall street|dow|nasdaq|nifty|sensex|ftse|earnings|revenue|ipo|profits?|gdp)\b/i],
  ["house", /\b(housing|home prices|mortgages?|rents?|homebuyers?|real estate|property market)\b/i],
  ["case", /\b(jobs|layoffs?|unemployment|workers|hiring|wages?|strike action|minimum wage)\b/i],
  ["bag", /\b(retail\w*|shoppers?|shopping|black friday|boxing day sales|walmart|supermarkets?)\b/i],
  ["chip", /\b(ai|artificial intelligence|chatgpt|openai|nvidia|chips?|semiconductors?|chipmakers?|data cent(er|re)s?|robots?)\b/i],
  ["lock", /\b(cyber\w*|hack(ers?|ed|ing)?|data breach|ransomware|password|scams?|phishing)\b/i],
  ["phone", /\b(iphone|android|smartphones?|samsung galaxy|apps?|whatsapp|tiktok|instagram|social media)\b/i],
  ["rocket", /\b(rocket|spacex|nasa|launch(es)? (satellite|mission|crew)|astronauts?|space station|spacecraft|starship)\b/i],
  ["planet", /\b(planets?|asteroid|comet|moon|telescope|galaxy|mars|saturn|jupiter|astronom\w+|eclipse|meteor\w*)\b/i],
  ["flask", /\b(scientists?|researchers|study finds|new study|discover(y|ed)|fossils?|physic\w+|chemi\w+)\b/i],
  ["virus", /\b(virus|covid\S*|flu|influenza|measles|outbreak|pandemic|infections?|vaccin\w+|bird flu|norovirus)\b/i],
  ["pill", /\b(drugs?|fda|medicines?|weight.loss|pharma\w*|pills?|ozempic|antibiotics?)\b/i],
  ["heart", /\b(health(care)?|hospitals?|patients|doctors|nurses|cancer|heart|surgery|nhs|mental health)\b/i],
  ["paw", /\b(dogs?|cats?|animals?|wildlife|zoo|species|(polar|grizzly|brown|black) bears?|whales?|elephants?|pets?|tigers? (cub|reserve)s?)\b/i],
  ["gridiron", /\b(nfl|quarterback|touchdowns?|super bowl|steelers|cowboys|packers|49ers|ravens|patriots|broncos|college football|bowl game)\b/i],
  ["hoop", /\b(nba|basketball|lakers|knicks|celtics|wnba|lebron|three-pointers?)\b/i],
  ["cricket", /\b(cricket|wickets?|innings|test match|t20|odi|ipl|ashes|batsman|batters?|bcci)\b/i],
  ["racket", /\b(tennis|wimbledon|australian open|djokovic|alcaraz|sinner|grand slam|badminton)\b/i],
  ["baseball", /\b(mlb|baseball|yankees|dodgers|home run|mets|red sox|pitcher)\b/i],
  ["race", /\b(formula (1|one)|f1|grand prix|nascar|motogp|verstappen|hamilton wins)\b/i],
  ["football", /\b(football|soccer|premier league|fifa|uefa|champions league|striker|midfielder|la liga|bundesliga|arsenal|liverpool|chelsea|real madrid|barcelona|manchester (city|united)|afcon)\b/i],
  ["medal", /\b(olympi\w+|medals?|athletics|marathon|championships?|world record|trophy|title)\b/i],
  ["film", /\b(movies?|films?|box office|actors?|actress|hollywood|bollywood|oscars?|trailer|netflix)\b/i],
  ["music", /\b(singer|album|songs?|concert|music\w*|grammys?|rapper|band|tour dates|taylor swift|beyonc[eé]|k-pop|bts)\b/i],
  ["crown", /\b(king|queen|prince|princess|royals?|royal family|monarch\w*|buckingham)\b/i],
  ["book", /\b(books?|novels?|authors?|librar(y|ies)|booker prize|literature)\b/i],
  ["cap", /\b(schools?|students?|universit(y|ies)|teachers?|education|exams?|campus)\b/i],
  ["bowl", /\b(food|recipes?|restaurants?|chefs?|cooking|recall\w* .*(food|meat|milk)|harvest|wheat|rice|farmers?)\b/i],
  ["plane", /\b(flights?|airlines?|airports?|boeing|airbus|passengers|air travel)\b/i],
  ["train", /\b(trains?|rail\w*|subway|metro line|high-speed rail)\b/i],
  ["car", /\b(cars?|electric vehicles?|evs?|tesla|toyota|automakers?|byd|ford|traffic)\b/i],
];

/** Where people were hurt, a drawing would look flippant. Such a story gets a map. */
const GRAVE = /\b(dead|dies?|died|deaths?|deadly|kill(s|ed|ing|er)?|murder\w*|fatal\w*|shooting|shot|stabb\w+|attack(s|ed)?|bomb\w*|missiles?|airstrikes?|strikes? (on|hit|kill)|war|troops|terror\w*|rape\w*|sexual\w*|abuse\w*|assault\w*|suicide|victims?|injur\w+|wounded|hostages?|genocide|massacre|crash(es|ed)?|funeral|mourn\w*|cancer|missing|kidnap\w*|refugees?|famine)\b/i;

/** A drawing must suit this share of the headlines. */
const AGREE = 0.5;
const HEADLINES = 15;

/** What a story is about, if there is a drawing that fits it. */
export function drawingFor(articles: Article[], lead: Article): Drawing | null {
  const titles = [lead, ...articles.filter((a) => a !== lead)].slice(0, HEADLINES).map((a) => a.title);
  if (GRAVE.test(lead.title) || titles.filter((t) => GRAVE.test(t)).length >= titles.length / 4) return null;
  let best: Drawing | null = null;
  let most = titles.length * AGREE;
  for (const [name, words] of SUBJECTS) {
    if (!words.test(lead.title)) continue;
    const count = titles.filter((t) => words.test(t)).length;
    if (count >= most && (best === null || count > most)) [best, most] = [name, count];
  }
  return best;
}
