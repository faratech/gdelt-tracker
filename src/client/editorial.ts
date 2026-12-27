import { SECTIONS, sectionsOf } from "../shared/sections.ts";
import type { Story } from "../shared/stories.ts";
import type { Drawing } from "./drawings.ts";
import { drawingFor } from "./topics.ts";

import { themeFor, type Illustration, type Subject } from "../shared/themes.ts";
export { illustrationFor, type Illustration } from "../shared/themes.ts";

const topics: Partial<Record<Drawing, Illustration>> = {
  quake: "world", flame: "climate", flood: "climate", cyclone: "climate", snow: "climate", storm: "climate", heat: "climate",
  ballot: "politics", scales: "law", capitol: "politics", talks: "diplomacy",
  coin: "economy", ship: "business", oil: "energy", turbine: "energy", chart: "economy", case: "business", bag: "business", house: "city",
  chip: "technology", lock: "technology", phone: "technology",
  rocket: "science", planet: "science", flask: "science", virus: "health", pill: "health", heart: "health",
  gridiron: "sport", hoop: "sport", cricket: "sport", racket: "sport", baseball: "sport", race: "sport", football: "football", medal: "sport",
  film: "culture", music: "culture", crown: "culture", book: "culture", plane: "travel", train: "travel", car: "city",
};

const subjects = new WeakMap<Story, Subject>();

/** Illustrate a topic, never infer the location of an event from a publisher.
 * Cache classification independently of the clock and hover state. */
export function subjectOf(story: Story): Subject {
  const previous = subjects.get(story);
  if (previous) return previous;
  const theme = themeFor(story.lead.title);
  let subject: Subject;
  if (theme) {
    subject = theme;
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
