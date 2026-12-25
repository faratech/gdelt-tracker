import L from "leaflet";
import { MarkerClusterGroup } from "leaflet.markercluster";
import { HeatLayer } from "leaflet.heat";
import { findCountry } from "../shared/countries.ts";
import { ageBand, formatAge, type AgeBand } from "../shared/time.ts";
import type { Article } from "../shared/types.ts";
import { drawWorld } from "./basemap.ts";
import { h, plural } from "./dom.ts";
import { icon } from "./icons.ts";
import type { MapMode } from "./state.ts";

interface Place {
  name: string;
  position: L.LatLngTuple;
  count: number;
  newest: Article;
}

interface CountMarker extends L.Marker {
  place: Place;
}

const HOME: L.LatLngTuple = [25, 12];
const ATTRIBUTION =
  'Map: <a href="https://www.naturalearthdata.com/">Natural Earth</a>. ' +
  'News: <a href="https://www.gdeltproject.org/">GDELT</a>';
const HEAT = {
  light: { 0.2: "#a9d8d2", 0.5: "#1d8f86", 1: "#0c3a38" },
  dark: { 0.2: "#1c4f4d", 0.5: "#1fa598", 1: "#dcfaf5" },
};

/** Group articles by the countries that can be drawn. */
export function toPlaces(articles: Article[]): { places: Place[]; unplaced: number } {
  const places = new Map<string, Place>();
  let unplaced = 0;
  for (const article of articles) {
    const country = findCountry(article.country);
    if (!country) {
      unplaced++;
      continue;
    }
    const place = places.get(country.name);
    if (!place) {
      const [lat, lng] = country.position;
      places.set(country.name, { name: country.name, position: [lat, lng], count: 1, newest: article });
    } else {
      place.count++;
      if ((article.seenAt ?? 0) > (place.newest.seenAt ?? 0)) place.newest = article;
    }
  }
  return { places: [...places.values()].sort((a, b) => b.count - a.count), unplaced };
}

export class NewsMap {
  private readonly map: L.Map;
  private readonly circles = new Map<string, L.CircleMarker>();
  private readonly circleLayer = L.layerGroup();
  private groups: MarkerClusterGroup | null = null;
  private heat: HeatLayer | null = null;
  private places: Place[] = [];
  private mode: MapMode = "circles";
  private dark: boolean;
  private highlighted: string | null = null;
  private readonly onSelect: (country: string) => void;

  constructor(element: HTMLElement, dark: boolean, onSelect: (country: string) => void) {
    this.dark = dark;
    this.onSelect = onSelect;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    this.map = L.map(element, {
      zoomControl: false,
      attributionControl: false,
      zoomSnap: 0.25,
      zoomDelta: 1,
      maxZoom: 6,
      maxBounds: [[-85, -180], [85, 180]],
      maxBoundsViscosity: 1,
      zoomAnimation: !still,
      fadeAnimation: !still,
      markerZoomAnimation: !still,
    }).setView(HOME, 2);

    drawWorld(this.map).catch((error: unknown) => console.error(error));
    L.control.attribution({ prefix: false }).addAttribution(ATTRIBUTION).addTo(this.map);
    L.control.zoom({ position: "topright" }).addTo(this.map);
    this.addHomeButton();
    this.circleLayer.addTo(this.map);

    this.fitWorld();
    this.map.setView(HOME, this.map.getMinZoom(), { animate: false });
    new ResizeObserver(() => {
      const atHome = this.map.getZoom() <= this.map.getMinZoom();
      this.map.invalidateSize({ animate: false });
      this.fitWorld();
      if (this.mode === "circles") this.sizeCircles();
      if (atHome) this.map.setView(this.map.getCenter(), this.map.getMinZoom(), { animate: false });
    }).observe(element);
  }

  setTheme(dark: boolean): void {
    if (dark === this.dark) return;
    this.dark = dark;
    if (this.mode === "heat") this.drawHeat();
  }

  update(places: Place[], mode: MapMode, selected: string | null, now: number): void {
    this.places = places;
    if (mode !== this.mode) {
      this.mode = mode;
      if (mode === "circles") this.circleLayer.addTo(this.map);
      else this.circleLayer.remove();
      if (mode !== "groups") this.clearGroups();
      if (mode !== "heat") this.clearHeat();
    }
    if (mode === "circles") this.drawCircles(selected, now);
    else if (mode === "groups") this.drawGroups(selected, now);
    else this.drawHeat();
  }

  /** Bring a country into view, without moving if it already is. */
  reveal(country: string): void {
    const position = findCountry(country)?.position;
    if (position && !this.map.getBounds().pad(-0.1).contains([position[0], position[1]])) {
      this.map.panTo([position[0], position[1]]);
    }
  }

  highlight(country: string | null): void {
    if (this.highlighted) this.circles.get(this.highlighted)?.getElement()?.classList.remove("is-hot");
    this.highlighted = country;
    if (country) this.circles.get(country)?.getElement()?.classList.add("is-hot");
  }

  private drawCircles(selected: string | null, now: number): void {
    const wanted = new Set(this.places.map((p) => p.name));
    for (const [name, circle] of this.circles) {
      if (wanted.has(name)) continue;
      circle.remove();
      this.circleLayer.removeLayer(circle);
      this.circles.delete(name);
    }
    // Largest first, so small circles are drawn on top and stay clickable.
    for (const place of this.places) {
      let circle = this.circles.get(place.name);
      if (!circle) {
        circle = L.circleMarker(place.position);
        circle.on("click", () => this.onSelect(place.name));
        circle.bindTooltip("", { direction: "top", opacity: 1 });
        this.circles.set(place.name, circle);
        this.circleLayer.addLayer(circle);
      }
      circle.setTooltipContent(tooltip(place, now));
      circle.bringToFront();
      circle.getElement()?.setAttribute("class", `leaflet-interactive ${this.classes(place, selected, now)}`);
    }
    this.sizeCircles();
    this.highlight(this.highlighted);
  }

  /** Also needed when the map changes size: on a phone it starts out hidden. */
  private sizeCircles(): void {
    const max = Math.max(1, ...this.places.map((p) => p.count));
    const spread = Math.min(23, this.map.getSize().x / 26);
    // Area, not radius, follows the count.
    for (const { name, count } of this.places) {
      this.circles.get(name)?.setRadius(5 + spread * Math.sqrt(count / max));
    }
  }

  private classes(place: Place, selected: string | null, now: number): string {
    const state = selected === null ? "" : selected === place.name ? " is-selected" : " is-dimmed";
    return `dot age-${ageBand(place.newest.seenAt, now)}${state}`;
  }

  private drawGroups(selected: string | null, now: number): void {
    this.clearGroups();
    this.groups = new MarkerClusterGroup({
      showCoverageOnHover: false,
      maxClusterRadius: 55,
      clusterLabel: (cluster) => {
        const inside = cluster.getAllChildMarkers().map((m) => (m as CountMarker).place);
        return `${plural(inside.length, "country", "countries")}, ${plural(inside.reduce((sum, p) => sum + p.count, 0), "article")}`;
      },
      iconCreateFunction: (cluster) => {
        const inside = cluster.getAllChildMarkers().map((m) => (m as CountMarker).place);
        const count = inside.reduce((sum, p) => sum + p.count, 0);
        const newest = Math.max(...inside.map((p) => p.newest.seenAt ?? 0));
        const chosen = selected === null || inside.some((p) => p.name === selected);
        return countIcon(count, ageBand(newest, now), `is-group${chosen ? "" : " is-dimmed"}`);
      },
    });
    for (const place of this.places) {
      const state = selected === null ? "" : selected === place.name ? "is-selected" : "is-dimmed";
      const marker = L.marker(place.position, {
        icon: countIcon(place.count, ageBand(place.newest.seenAt, now), state),
        alt: `${place.name}, ${plural(place.count, "article")}`,
      }) as CountMarker;
      marker.place = place;
      marker.bindTooltip(tooltip(place, now), { direction: "top", opacity: 1 });
      marker.on("click", () => this.onSelect(place.name));
      this.groups.addLayer(marker);
    }
    // The plugin's types are for Leaflet 2, though it runs on 1.9 too.
    this.map.addLayer(this.groups as unknown as L.Layer);
  }

  private drawHeat(): void {
    this.clearHeat();
    const max = Math.max(1, ...this.places.map((p) => p.count));
    const points = this.places.map(
      ({ position: [lat, lng], count }): L.LatLngTuple => [lat, lng, Math.sqrt(count / max)],
    );
    this.heat = new HeatLayer(points, {
      radius: 34,
      blur: 26,
      maxZoom: 1,
      minOpacity: 0.2,
      max: 1.6,
      gradient: this.dark ? HEAT.dark : HEAT.light,
    });
    this.map.addLayer(this.heat as unknown as L.Layer);
  }

  private clearGroups(): void {
    if (this.groups) this.map.removeLayer(this.groups as unknown as L.Layer);
    this.groups = null;
  }

  private clearHeat(): void {
    if (this.heat) this.map.removeLayer(this.heat as unknown as L.Layer);
    this.heat = null;
  }

  /** Never zoom out so far that the map has empty edges. */
  private fitWorld(): void {
    const { x, y } = this.map.getSize();
    if (x === 0 || y === 0) return;
    const zoom = Math.max(Math.log2(x / 256), Math.log2(y / 256), 0.5);
    this.map.setMinZoom(Math.ceil(zoom * 4) / 4);
  }

  private addHomeButton(): void {
    const control = new L.Control({ position: "topright" });
    control.onAdd = () => {
      const button = h("a", { href: "#", title: "Show the whole world", role: "button" }, icon("world"));
      button.setAttribute("aria-label", "Show the whole world");
      L.DomEvent.on(button, "click", (event) => {
        L.DomEvent.stop(event);
        this.map.setView(HOME, this.map.getMinZoom());
      });
      return h("div", { className: "leaflet-bar" }, button);
    };
    control.addTo(this.map);
  }
}

function countIcon(count: number, age: AgeBand, state: string): L.DivIcon {
  const size = count < 10 ? 30 : count < 100 ? 38 : 46;
  return L.divIcon({
    html: h("span", null, String(count)),
    className: `count age-${age} ${state}`,
    iconSize: [size, size],
  });
}

function tooltip(place: Place, now: number): HTMLElement {
  return h(
    "div",
    { className: "tip" },
    h("strong", null, plural(place.count, "article")),
    ` ${place.name}`,
    h("p", null, place.newest.title),
    h("small", null, `Newest: ${formatAge(place.newest.seenAt, now).toLowerCase()}`),
  );
}
