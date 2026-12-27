import type { Section } from "./sections.ts";

export type Illustration = Section | "city" | "security" | "climate" | "society" | "travel" | "maritime"
  | "diplomacy" | "sky" | "aid" | "economy" | "energy" | "law" | "football";

export interface Subject {
  label: string;
  pictures: Illustration[];
}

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

export function themeFor(headline: string): Subject | null {
  const theme = themes.find(([pattern]) => pattern.test(headline));
  return theme ? { label: theme[1], pictures: theme[2] } : null;
}

/** Avoid putting the same picture on adjacent reports of a developing story. */
export function illustrationFor(subject: Subject, recent: Map<Illustration, number>, index: number): Illustration | null {
  const picture = subject.pictures.find((name) => index - (recent.get(name) ?? -10) >= 7);
  if (!picture) return null;
  recent.set(picture, index);
  return picture;
}
