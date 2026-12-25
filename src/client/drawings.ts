// Pictures of common subjects, drawn by hand on a sheet of 120 by 80. Classes
// give the colours: p is pale, y yellow, d dark. l draws a line and not a shape.
const line = (d: string, more = ""): string => `<path class="l ${more}" d="${d}"/>`;
const shape = (d: string, tone = "p"): string => `<path class="${tone}" d="${d}"/>`;
const disc = (x: number, y: number, r: number, tone = "p"): string => `<circle class="${tone}" cx="${x}" cy="${y}" r="${r}"/>`;
const box = (x: number, y: number, w: number, h: number, tone = "p", r = 0): string => `<rect class="${tone}" x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/>`;
const turned = (degrees: number, inner: string): string => `<g transform="rotate(${degrees} 60 40)">${inner}</g>`;
const around = (count: number, inner: string): string => Array.from({ length: count }, (_, i) => turned((i * 360) / count, inner)).join("");
const cloud = (tone = "p"): string => shape("M40 48a11 11 0 0 1 1-22 17 17 0 0 1 32-3 13 13 0 0 1 8 25z", tone);

export const DRAWINGS = {
  quake: line("M10 40h22l5-10 6 22 7-40 8 58 7-46 6 26 5-10h34", "thick"),
  flame: shape("M60 8c4 14 22 22 22 42a22 22 0 0 1-44 0c0-10 6-14 8-22 4 3 6 6 7 10 6-8 8-18 7-30z", "y") + shape("M60 40c2 8 10 11 10 20a10 10 0 0 1-20 0c0-7 7-11 10-20z"),
  flood: shape("M36 40l24-20 24 20v18H36z") + box(54, 42, 12, 16, "d") + shape("M30 42l30-25 30 25-4 4-26-22-26 22z", "y") + shape("M0 58q10-7 20 0t20 0 20 0 20 0 20 0 20 0v22H0z", "d") + line("M0 58q10-7 20 0t20 0 20 0 20 0 20 0 20 0M8 69q8-5 16 0t16 0 16 0 16 0 16 0 16 0"),
  cyclone: line("M60 40m-9 0a9 9 0 1 1 18 0 17 17 0 0 1-34 0 25 25 0 0 1 25-25q14 0 26-9M69 40a9 9 0 0 1-18 0 17 17 0 0 1 34 0 25 25 0 0 1-25 25q-14 0-26 9", "thick") + disc(60, 40, 4, "y"),
  snow: around(6, line("M60 40V12M60 22l-7-7M60 22l7-7M60 30l-5-5M60 30l5-5")) + disc(60, 40, 4, "y"),
  storm: cloud() + shape("M62 42l-14 18h10l-4 14 17-20H60l6-12z", "y"),
  heat: around(12, line("M60 11V5", "thick yl")) + disc(60, 40, 23, "y") + box(54, 22, 12, 30, "p", 6) + disc(60, 53, 9) + box(58, 32, 4, 20, "d", 2) + disc(60, 53, 5, "d"),
  ballot: shape("M46 8h28v32H46z") + line("M53 21l5 6 10-12", "dl thick") + shape("M28 36h64v36H28z", "y") + box(40, 40, 40, 5, "d", 2),
  scales: line("M60 12v54M44 68h32M32 22h56M32 22L20 46M32 22l12 24M88 22L76 46M88 22l12 24") + shape("M17 46h30a15 12 0 0 1-30 0zM73 46h30a15 12 0 0 1-30 0z", "y") + disc(60, 13, 5),
  capitol: shape("M42 32a18 18 0 0 1 36 0z", "y") + line("M60 14V6") + box(24, 32, 72, 7) + [29, 43, 57, 71, 85].map((x) => box(x, 42, 6, 20)).join("") + box(20, 65, 80, 7),
  talks: shape("M18 14h48a6 6 0 0 1 6 6v20a6 6 0 0 1-6 6H40L28 58V46H18a6 6 0 0 1-6-6V20a6 6 0 0 1 6-6z") + shape("M80 28h22a6 6 0 0 1 6 6v18a6 6 0 0 1-6 6h-6v12L82 58H62a6 6 0 0 1-6-6v-1h13a8 8 0 0 0 8-8V28z", "y") + line("M24 25h34M24 34h22", "dl"),
  coin: disc(72, 46, 24, "d") + disc(56, 38, 27, "y") + line("M46 50l20-24", "dl thick") + disc(47, 30, 5, "d") + disc(65, 46, 5, "d"),
  ship: box(34, 26, 16, 12, "y") + box(52, 26, 16, 12) + box(70, 26, 16, 12, "y") + box(43, 12, 16, 12) + box(61, 12, 16, 12, "y") + shape("M16 42h88l-10 22H28z") + line("M8 70q8-5 16 0t16 0 16 0 16 0 16 0 16 0 16 0"),
  oil: shape("M36 14h48v54H36z", "y") + box(33, 11, 54, 6, "p", 3) + box(33, 37, 54, 5, "p", 2) + box(33, 65, 54, 6, "p", 3) + shape("M60 20c2 5 6 7 6 11a6 6 0 0 1-12 0c0-4 4-6 6-11z", "d"),
  turbine: shape("M58 34h4l2 40h-8z") + ["", "rotate(120 60 32)", "rotate(240 60 32)"].map((t) => `<path class="y" transform="${t}" d="M58 30C52 20 56 6 60 2c3 8 4 18 2 28z"/>`).join("") + disc(60, 32, 4) + line("M20 74h80"),
  chart: [[22, 48, 22], [40, 40, 30], [58, 50, 20], [76, 42, 28]].map(([x = 0, y = 0, h = 0]) => box(x, y, 12, h, "d", 2)).join("") + line("M16 34l17-14 16 14 17-20 17 18 20-12", "thick yl") + disc(103, 20, 5) + line("M14 73h92"),
  house: shape("M34 38l26-22 26 22v32H34z") + shape("M26 40l34-29 34 29-5 6-29-25-29 25z", "y") + box(53, 48, 14, 22, "d") + box(76, 14, 7, 14),
  case: line("M48 24v-8h24v8", "thick") + box(26, 24, 68, 44, "y", 5) + box(26, 40, 68, 5, "d") + box(54, 37, 12, 11, "p", 2),
  bag: line("M48 32V22a12 12 0 0 1 24 0v10", "thick") + shape("M36 28h48l5 44H31z", "y") + disc(48, 36, 3, "d") + disc(72, 36, 3, "d"),
  chip: [44, 54, 66, 76].map((x) => line(`M${x} 8v64`)).join("") + [24, 34, 46, 56].map((y) => line(`M28 ${y}h64`)).join("") + box(38, 18, 44, 44, "p", 4) + box(48, 28, 24, 24, "y", 2),
  lock: line("M46 36V26a14 14 0 0 1 28 0v10", "thick") + box(36, 34, 48, 38, "y", 5) + disc(60, 49, 5, "d") + box(58, 50, 4, 12, "d", 2),
  phone: box(41, 6, 38, 68, "p", 6) + box(45, 13, 30, 50, "d", 2) + disc(60, 68, 2.5, "d") + box(50, 22, 20, 11, "y", 3) + box(50, 38, 14, 4, "p", 2) + box(50, 46, 20, 4, "p", 2),
  rocket: turned(35, shape("M50 58h20l-10 18z", "y") + shape("M48 42L36 58h12zM72 42l12 16H72z", "y") + shape("M60 4c12 10 14 28 12 54H48C46 32 48 14 60 4z") + disc(60, 30, 6, "d")) + disc(20, 20, 1.5) + disc(98, 58, 1.5) + disc(28, 62, 1.5) + disc(100, 30, 1),
  planet: disc(60, 40, 20, "y") + `<ellipse class="l" cx="60" cy="40" rx="40" ry="10" transform="rotate(-18 60 40)"/>` + shape("M40.9 46.2A20 20 0 1 1 79 33.8z", "y") + disc(24, 18, 1.5) + disc(98, 62, 2) + disc(94, 14, 1.5) + disc(30, 66, 1),
  flask: shape("M51 8h18v5h-3v18l20 34a6 6 0 0 1-5 9H39a6 6 0 0 1-5-9l20-34V13h-3z") + shape("M46 50h28l9 16a4 4 0 0 1-3 5H40a4 4 0 0 1-3-5z", "y") + disc(55, 60, 3, "d") + disc(66, 64, 2, "d") + disc(62, 42, 2, "y"),
  virus: around(10, line("M60 20V11") + disc(60, 9, 3.5)) + disc(60, 40, 21, "y") + disc(53, 34, 4, "d") + disc(68, 40, 5, "d") + disc(56, 50, 3, "d"),
  pill: turned(-35, `<path class="y" d="M60 26H38a14 14 0 0 0 0 28h22z"/>` + shape("M60 26h22a14 14 0 0 1 0 28H60z")) + disc(92, 60, 9) + line("M86 60h12", "dl") + disc(26, 20, 6),
  heart: shape("M60 72C32 54 24 42 24 28a18 18 0 0 1 36-6 18 18 0 0 1 36 6c0 14-8 26-36 44z", "y") + line("M14 40h28l6-12 9 26 8-20 5 6h36", "dl thick"),
  paw: `<ellipse class="y" cx="38" cy="36" rx="7" ry="10" transform="rotate(-20 38 36)"/><ellipse class="y" cx="52" cy="22" rx="7" ry="11"/><ellipse class="y" cx="69" cy="22" rx="7" ry="11"/><ellipse class="y" cx="83" cy="36" rx="7" ry="10" transform="rotate(20 83 36)"/>` + shape("M60 38c12 0 22 13 22 23s-12 9-22 7c-10 2-21 3-21-7s9-23 21-23z"),
  gridiron: turned(-28, `<path class="y" d="M24 40q36-42 72 0-36 42-72 0z"/>` + line("M48 40h24M52 35v10M60 35v10M68 35v10", "thick") + line("M36 29q5 11 0 22M84 29q-5 11 0 22")),
  hoop: disc(60, 40, 29, "y") + line("M60 11v58M31 40h58M41 18q14 22 0 44M79 18q-14 22 0 44", "dl"),
  cricket: turned(38, box(56, 2, 8, 22, "y", 3) + box(52, 22, 16, 54, "p", 4)) + disc(88, 58, 9, "y") + line("M82 53q6 5 4 13", "dl"),
  racket: turned(40, `<ellipse class="l thick" cx="60" cy="24" rx="17" ry="21"/>` + line("M50 9v30M60 4v40M70 9v30M44 18h32M44 30h32", "thin") + box(57, 45, 6, 30, "p", 3)) + disc(88, 62, 8, "y"),
  baseball: disc(60, 40, 29) + line("M39 20q14 20 0 40M81 20q-14 20 0 40", "yl") + line("M42 29l6-3M45 37l6-1M45 44l6 1M42 52l6 3M78 29l-6-3M75 37l-6-1M75 44l-6 1M78 52l-6 3", "yl"),
  race: line("M30 8v66", "thick") + shape("M33 10q18-8 34 0t33 0v36q-17 8-33 0t-34 0z") + [[33, 9, 0], [55, 7, 1], [77, 12, 0], [44, 18, 1], [66, 20, 0], [88, 20, 1], [33, 28, 0], [55, 26, 1], [77, 32, 0], [44, 36, 1], [66, 38, 0], [88, 37, 1]].map(([x = 0, y = 0]) => box(x, y, 11, 9, "d")).join(""),
  football: disc(60, 40, 29) + shape("M60 28l12 9-5 13H53l-5-13z", "d") + line("M60 28V12M72 37l15-6M67 50l9 13M53 50l-9 13M48 37l-15-6", "dl") + shape("M52 12.5h16l-8 6zM88 32l1 15-7-5zM32 32l-1 15 7-5zM70 67l11-8-3-1zM50 67l-11-8 3-1z", "d"),
  medal: shape("M42 4h14l10 26H54zM78 4H64L54 30h12z") + disc(60, 50, 21, "y") + shape("M60 37l4 9 10 1-7 7 2 10-9-5-9 5 2-10-7-7 10-1z", "d"),
  film: box(28, 32, 64, 38, "p", 3) + turned(0, shape("M28 28l62-14 2 10-62 14z", "y") + shape("M38 26l8-2 5 9-8 2zM56 22l8-2 5 9-8 2zM74 18l8-2 5 9-8 2z", "d")) + shape("M54 42l16 9-16 9z", "d"),
  music: line("M46 60V18l34-8v42", "thick") + shape("M46 18l34-8v9l-34 8z") + `<ellipse class="y" cx="38" cy="61" rx="11" ry="8" transform="rotate(-18 38 61)"/><ellipse class="y" cx="72" cy="53" rx="11" ry="8" transform="rotate(-18 72 53)"/>`,
  crown: shape("M26 24l16 16 18-28 18 28 16-16-7 36H33z", "y") + box(33, 63, 54, 8, "p", 2) + disc(26, 21, 4) + disc(60, 10, 4) + disc(94, 21, 4),
  book: shape("M60 22C48 12 32 12 18 15v48c14-3 30-3 42 7z") + shape("M60 22c12-10 28-10 42-7v48c-14-3-30-3-42 7z", "y") + line("M28 27q12-1 22 5M28 38q12-1 22 5M28 49q12-1 22 5", "dl thin"),
  cap: shape("M60 14L14 34l46 20 46-20z", "y") + shape("M36 47v14q24 14 48 0V47L60 58z") + line("M98 38v22") + disc(98, 63, 4),
  bowl: line("M46 26q-6-6 0-12M60 24q-6-7 0-14M74 26q-6-6 0-12") + shape("M22 38h76a38 32 0 0 1-26 30H48a38 32 0 0 1-26-30z", "y") + box(18, 34, 84, 6, "p", 3) + box(46, 68, 28, 5, "p", 2),
  plane: turned(42, shape("M60 4c5 6 6 14 6 22l34 20v7L66 44l-2 18 10 8v5l-14-4-14 4v-5l10-8-2-18-34 9v-7l34-20c0-8 1-16 6-22z")) + line("M12 66h22M8 56h14", "yl"),
  train: box(36, 8, 48, 52, "p", 10) + box(42, 18, 36, 18, "d", 3) + disc(47, 48, 4, "y") + disc(73, 48, 4, "y") + line("M46 62l-10 12M74 62l10 12M40 69h40"),
  car: shape("M34 36l9-17h34l9 17z") + shape("M39 34l7-11h12v11zM62 23h12l7 11H62z", "d") + box(20, 34, 80, 22, "y", 7) + disc(38, 57, 10, "d") + disc(82, 57, 10, "d") + disc(38, 57, 5) + disc(82, 57, 5),
} as const;

export type Drawing = keyof typeof DRAWINGS;
