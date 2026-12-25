import { ageBand, type AgeBand } from "../shared/time.ts";
import type { Article } from "../shared/types.ts";
import type { Period } from "./state.ts";

export interface Bin {
  from: number;
  count: number;
  newest: number;
}

/** Count articles in equal parts of the period. */
export function toBins(articles: Article[], { from, to }: Period, parts: number): Bin[] {
  const width = (to - from) / parts;
  const bins = Array.from({ length: parts }, (_, i): Bin => ({ from: from + i * width, count: 0, newest: 0 }));
  for (const { seenAt } of articles) {
    if (seenAt === null) continue;
    // GDELT rounds times, so the newest can fall just outside.
    const bin = bins[Math.max(0, Math.min(parts - 1, Math.floor((seenAt - from) / width)))];
    if (!bin) continue;
    bin.count++;
    bin.newest = Math.max(bin.newest, seenAt);
  }
  return bins;
}

type Group = AgeBand | "later";
const GROUPS: Group[] = ["later", "older", "recent", "new"];
const NS = "http://www.w3.org/2000/svg";

/** A small chart of upright marks, coloured by age. What has not happened yet at the moment shown is faint. */
export class Marks {
  readonly svg = document.createElementNS(NS, "svg");
  private readonly paths = new Map<Group, SVGPathElement>();
  private readonly parts: number;
  private readonly width: number;
  private readonly height: number;

  constructor(parts: number, width: number, height: number) {
    [this.parts, this.width, this.height] = [parts, width, height];
    this.svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    this.svg.setAttribute("preserveAspectRatio", "none");
    this.svg.setAttribute("class", "marks");
    this.svg.setAttribute("aria-hidden", "true");
    for (const group of GROUPS) {
      const path = document.createElementNS(NS, "path");
      path.setAttribute("class", `mark-${group}`);
      path.setAttribute("vector-effect", "non-scaling-stroke");
      this.paths.set(group, path);
      this.svg.append(path);
    }
  }

  update(articles: Article[], period: Period, now: number): void {
    const bins = toBins(articles, period, this.parts);
    const top = Math.max(1, ...bins.map((b) => b.count));
    const lines: Record<Group, string> = { later: "", older: "", recent: "", new: "" };
    bins.forEach((bin, i) => {
      if (bin.count === 0) return;
      const x = ((i + 0.5) / this.parts) * this.width;
      const y = this.height - 2.1 - (this.height - 5) * (bin.count / top);
      lines[bin.from >= now ? "later" : ageBand(bin.newest, now)] += `M${x.toFixed(1)} ${this.height - 2}V${y.toFixed(1)}`;
    });
    for (const [group, path] of this.paths) path.setAttribute("d", lines[group]);
  }
}
