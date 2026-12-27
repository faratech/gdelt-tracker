import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { briefLocation, located, supportedLocation, type PlaceIndex } from "../src/server/desk/location.ts";
import { reportMarkup } from "../src/shared/reportMarkup.ts";
import { article, reference, sampleReport } from "./deskFixtures.ts";

function example(lead: string) {
  const report = sampleReport();
  report.happened[0]!.text = lead;
  return report;
}

describe("event geography", () => {
  it("limits the short brief marker to the lead and its cited material, ignoring publisher country", () => {
    const a = article(1, "Israeli police close a road in Tel Aviv after a parade");
    const b = article(2);
    const id = reference(a).id;
    const places: PlaceIndex = new Map([[id, [["Tel Aviv", "IS"]]]]);
    const text = "A parade in Tel Aviv, Israel, forced traffic onto side streets.";
    a.summary = "The road in Israel was closed on Monday.";
    const brief = { points: [{ text, sources: [id] }] };
    assert.equal(briefLocation(brief, [a, b], places), "Tel Aviv, Israel");
    assert.equal(briefLocation(brief, [b], places), undefined);
    assert.equal(briefLocation({ points: [{ text, sources: [reference(b).id] }] }, [a, b], places), undefined);
    assert.equal(briefLocation({ points: [{ text: "Police in Canada closed a road.", sources: [id] }] }, [a, b], places), undefined);
  });

  it("requires a named site in the lead and its cited evidence, including regional qualifiers", () => {
    const r = example("Rescue crews searched for survivors south of Beirut in Lebanon on Sunday.");
    const text = "The collision took place south of Beirut, Lebanon, late on Saturday.";
    assert.ok(supportedLocation("South of Beirut, Lebanon", r, text));
    assert.ok(!supportedLocation("Beirut, Lebanon", r, text));
    assert.ok(!supportedLocation("South of Beirut, Canada", r, text));
    assert.ok(!supportedLocation("Paris, France", r, text + " The ministry held talks in Paris, France."));
    assert.ok(!supportedLocation("No location", r, text));
    assert.ok(!supportedLocation("<script>", r, text));
  });

  it("uses geographic mentions only to interpret a place an attributed paragraph identifies", () => {
    const r = example("Police closed a road near Beirut after a collision.");
    const [a,b] = r.sources;
    const hints: PlaceIndex = new Map([
      [a!.id, [["Beirut", "LE"], ["London", "UK"]]], [b!.id, [["Beirut", "LE"]]],
    ]);
    const story = located(r, hints);
    assert.equal(story.location?.text, "Near Beirut, Lebanon");
    assert.deepEqual(story.location?.sources, r.happened[0]?.sources);
    const markup = reportMarkup(story);
    assert.match(markup, /itemprop="contentLocation">Near Beirut, Lebanon/);
    assert.ok(markup.indexOf("Near Beirut, Lebanon") < markup.indexOf("What happened"));
    assert.equal(r.location, undefined);
    r.happened[0]!.text = "Reporters with a London daily wrote that the roads were closed.";
    assert.equal(located(r, hints).location, undefined);
    r.happened[0]!.text = "The Ireland team won a late victory over England in a football match.";
    assert.equal(located(r, hints).location, undefined);
  });

  it("does not assign the wrong country when the graph is ambiguous or the name is incomplete", () => {
    const r = example("Firefighters were called to an apartment in St. Petersburg, Florida.");
    const [a,b] = r.sources;
    const graph: PlaceIndex = new Map([[a!.id, [["Petersburg", "RS"], ["Paris", "FR"]]], [b!.id, [["Paris", "US", "Texas"]]]]);
    assert.doesNotMatch(located(r, graph).location?.text ?? "", /Russia/);
    r.happened[0]!.text = "A bus broke down in Paris during the parade.";
    assert.equal(located(r, graph).location, undefined);
    r.happened[0]!.text = "The vessel was sighted off Cuba while crossing the strait.";
    assert.equal(located(r, graph).location?.text, "Off Cuba");
  });

  it("does not attach a neighbouring country's name to disputed territories or cross-border waters", () => {
    const r = example("An air strike in northern Gaza damaged several buildings.");
    const graph: PlaceIndex = new Map(r.sources.map((s) => [s.id, [["Gaza", "IS"], ["Lake Chad", "NI"]]]));
    assert.equal(located(r, graph).location?.text, "Northern Gaza");
    r.happened[0]!.text = "The army reported heavy fighting near Lake Chad overnight.";
    assert.equal(located(r, graph).location?.text, "Near Lake Chad");
  });
});
