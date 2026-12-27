import { bestAccount } from "../shared/accounts.ts";
import { byId, h, plural } from "./dom.ts";
import { Outlets } from "./prefs.ts";
import { readStories, visibleSaved } from "./saved.ts";

const outlets = new Outlets();
const list = byId("saved-list", HTMLOListElement);
const stories = visibleSaved(readStories(), outlets);
byId("retry", HTMLButtonElement).onclick = () => location.reload();

if (!stories.length) {
  byId("offline-note", HTMLElement).textContent = "Live news is unavailable. Once you reconnect, bookmark a story to read its headline and excerpts here.";
}
for (const story of stories) {
  const best = bestAccount(story, (a) => outlets.of(a.domain) === "prefer");
  const item = h("li", null,
    h("h3", { dir: "auto" }, story.lead.title),
    best && h("p", { dir: "auto" }, best.summary),
    best && h("small", null, best.domain),
  );
  const reports = h("details", null, h("summary", null, plural(story.articles.length, "saved report")));
  reports.ontoggle = () => {
    if (!reports.open || reports.childElementCount > 1) return;
    for (const a of story.articles) {
      reports.append(h("section", null,
        h("a", { dir: "auto", href: a.url, target: "_blank", rel: "noopener noreferrer" }, a.title),
        a.summary && h("p", { dir: "auto" }, a.summary), h("small", null, a.domain)));
    }
  };
  item.append(reports);
  list.append(item);
}
