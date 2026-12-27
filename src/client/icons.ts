const PATHS = {
  calendar: "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM3 10h18M8 3v4M16 3v4",
  info: "M12 3a9 9 0 1 0 .01 0M11 11h1v5h1m-1-8v.1",
  bookmark: "M6 3.5h12a1 1 0 0 1 1 1V21l-7-4.6L5 21V4.5a1 1 0 0 1 1-1Z",
  arrow: "M4 12h15m-6-6 6 6-6 6",
  moon: "M20.5 14A9 9 0 0 1 10 3.5 8.8 8.8 0 1 0 20.5 14Z",
  sun: "M12 7a5 5 0 1 0 .01 0M12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.5 1.5m13 13L20 20M20 4l-1.5 1.5m-13 13L4 20",
  sparkles: "M10 4.5C9 11 8 12 2 13c6 1 7 2 8 8.5 1-6.5 2-7.5 8-8.5-6-1-7-2-8-8.5ZM18 1.5c-.4 3-1 3.6-4 4 3 .4 3.6 1 4 4 .4-3 1-3.6 4-4-3-.4-3.6-1-4-4Z",
  filters: "M3 7h4M11 7h10M3 17h10M17 17h4M9 5a2 2 0 1 0 .01 0M15 15a2 2 0 1 0 .01 0",
  bell: "M5 11a7 7 0 1 1 14 0c0 3 1 4 2 6H3c1-2 2-3 2-6M10 20q2 2 4 0",
  chart: "M4 4v16h16M8 15v-4M13 15V6M18 15V9",
  time: "M3 12a9 9 0 1 1 18 0 9 9 0 1 1-18 0M12 7v5l4 2",
  down: "m6 9 6 6 6-6",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM16 16l4.5 4.5",
  refresh: "M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6",
  share: "M12 15V4M8 7.5 12 3.5l4 4M5 12v7a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19v-7",
  help: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM9.5 9.5a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.1.9-1.1 1.8M12 16.8v.1",
  close: "M6 6l12 12M18 6 6 18",
  world: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM3 12h18M12 3c5 5 5 13 0 18M12 3c-5 5-5 13 0 18",
  star: "M12 3.8l2.5 5.2 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8z",
  theme: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16ZM12 4v16M15 5v14M18 7.5v9",
  left: "M14.5 6l-6 6 6 6",
  right: "M9.5 6l6 6-6 6",
  more: "M5.5 12v.01M12 12v.01M18.5 12v.01",
  outlets: "M4 5h12v14H6a2 2 0 0 1-2-2zM16 9h4v8a2 2 0 0 1-4 0M7.5 9h5M7.5 12.5h5M7.5 16h3",
  expand: "M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7",
  shrink: "M20 10h-6V4M14 10l6-6M4 14h6v6M10 14l-6 6",
  play: "M8 4.5v15L19.5 12z",
  pause: "M8.5 5v14M15.5 5v14",
} as const;

export type IconName = keyof typeof PATHS;

export function icon(name: IconName): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "icon");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", PATHS[name]);
  svg.append(path);
  return svg;
}
