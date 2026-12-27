import { SECTIONS, sectionsOf, type Section } from "../shared/sections.ts";
import type { Story } from "../shared/stories.ts";
import type { Drawing } from "./drawings.ts";
import { drawingFor } from "./topics.ts";

export type Illustration = Section | "city" | "security" | "climate" | "society" | "travel" | "maritime"
  | "diplomacy" | "sky" | "aid" | "economy" | "energy" | "law" | "football";

interface Subject {
  label: string;
  pictures: Illustration[];
}

const topics: Partial<Record<Drawing, Illustration>> = {
  quake: "world", flame: "climate", flood: "climate", cyclone: "climate", snow: "climate", storm: "climate", heat: "climate",
  ballot: "politics", scales: "law", capitol: "politics", talks: "diplomacy",
  coin: "economy", ship: "business", oil: "energy", turbine: "energy", chart: "economy", case: "business", bag: "business", house: "city",
  chip: "technology", lock: "technology", phone: "technology",
  rocket: "science", planet: "science", flask: "science", virus: "health", pill: "health", heart: "health",
  gridiron: "sport", hoop: "sport", cricket: "sport", racket: "sport", baseball: "sport", race: "sport", football: "football", medal: "sport",
  film: "culture", music: "culture", crown: "culture", book: "culture", plane: "travel", train: "travel", car: "city",
};

const themes: [RegExp, string, Illustration[]][] = [
  [/\b(earthquakes?|aftershocks?|quake|seismic|tremors?)\b/i, "Earthquakes", ["world", "city"]],
  [/\b(hurricane|typhoon|tsunami|weather|storms?|flood\w*|blizzard|tornado|cyclone|snowfall|heatwave|wildfires?)\b/i, "Weather", ["climate", "world"]],
  [/\b(refugees?|humanitarian|famine|displaced|aid (?:workers|delivery|convoy))\b/i, "Humanitarian aid", ["aid", "world"]],
  [/\b(missiles?|air ?strikes?|drone attack|air raids?|bombard\w*|bombing)\b/i, "World", ["sky", "security", "world"]],
  [/\b(navy|warships?|shipwreck|tanker|naval|shipping lanes?|coast guard|at sea)\b/i, "Maritime", ["maritime", "world"]],
  [/\b(cease-?fire|truce|peace (?:plan|talks|deal)|diplomac\w*|embassy|diplomat\w*|summit)\b/i, "World", ["diplomacy", "security", "politics", "world"]],
  [/\b(military|militia|troops|army|hamas|hezbollah|war|armed|invasion|insurgents?|conflict)\b/i, "World", ["security", "diplomacy", "sky", "world"]],
  [/\b(judge|lawsuit|court|lawyers?|guilty|sentenced|prosecut\w+|verdict)\b/i, "Law", ["law", "politics"]],
  [/\b(stabb\w*|shooting|gunfire|murder\w*|suspect|police|arrest\w*|building fire|stampede|crowd crush|hostages?)\b/i, "Public safety", ["city", "society"]],
  [/\b(airlines?|airport|flights?|aviation|jetliner|aircraft|tourism)\b/i, "Travel", ["travel", "world"]],
  [/\b(protests?|marchers|demonstrators|riots?)\b/i, "Society", ["society", "politics", "city"]],
  [/\b(virus|outbreak|pandemic|vaccin\w*|public health|cancer|ebola|measles)\b/i, "Health", ["health"]],
  [/\b(oil|power grid|electricity|energy|gas prices|coal|wind farm|gasoline|diesel)\b/i, "Energy", ["energy", "business"]],
  [/\b(economy|inflation|interest rates|stock market|bitcoin|stocks?|wall street)\b/i, "Economy", ["economy", "business"]],
  [/\b(AI|artificial intelligence|semiconductors?|software|cyber\w*)\b/i, "Technology", ["technology"]],
  [/\b(soccer|premier league|uefa|fifa|la liga)\b/i, "Sport", ["football", "sport"]],
];

const subjects = new WeakMap<Story, Subject>();

/** Illustrate a topic, never infer the location of an event from a publisher.
 * Cache classification independently of the clock and hover state. */
export function subjectOf(story: Story): Subject {
  const previous = subjects.get(story);
  if (previous) return previous;
  const theme = themes.find(([pattern]) => pattern.test(story.lead.title));
  let subject: Subject;
  if (theme) {
    subject = { label: theme[1], pictures: theme[2] };
  } else {
    const subset = story.articles.slice(0, 15);
    const sections = sectionsOf(subset);
    const main = sections.find((name) => name !== "world") ?? "world";
    const drawing = drawingFor(subset, story.lead);
    const preferred = drawing && topics[drawing];
    const pictures: Illustration[] = preferred ? [preferred, main] : [main];
    if (main === "business") pictures.push("economy");
    if (main === "politics") pictures.push("diplomacy");
    subject = { label: SECTIONS[main], pictures };
  }
  subjects.set(story, subject);
  return subject;
}

/** Avoid putting the same picture on adjacent reports of a developing story. */
export function illustrationFor(subject: Subject, recent: Map<Illustration, number>, index: number): Illustration | null {
  const picture = subject.pictures.find((name) => index - (recent.get(name) ?? -10) >= 7);
  if (!picture) return null;
  recent.set(picture, index);
  return picture;
}
