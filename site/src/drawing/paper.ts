// How the parts lie on the paper: plates, the store, the cord and the numbers.
import { n, T } from "./art";

const KX = 0.955,
  KY = -0.17; // how the window's x axis lies on the paper (uphill)
/** The way out of the window and of the socket, towards the reader. */
export const DX = 0.955;
export const DY = 0.225;
/** How long the pins of the plug are. */
export const PIN = 18;

/** A place on the paper. */
export type Point = [x: number, y: number];
/** Where a plate has its top left corner. */
export type Place = { e: number; f: number };
export type Box = [x: number, y: number, w: number, h: number];
type Radii = [tl: number, tr: number, br: number, bl: number];
type Projector = ReturnType<typeof projector>;

export function projector(s: number, ox: number, oy: number) {
  const at = (d = 0, up = 0): Place => ({ e: ox + d * DX, f: oy + d * DY - up });
  const pt = (o: Place, x: number, y: number): Point => [o.e + s * KX * x, o.f + s * (KY * x + y)];
  const m = (o: Place) =>
    `matrix(${+(s * KX).toFixed(5)} ${+(s * KY).toFixed(5)} 0 ${s} ${n(o.e)} ${n(o.f)})`;
  return { at, pt, m };
}
/** Outline of a rounded plate, as points on the paper. */
function outline(P: Projector, o: Place, [x, y, w, h]: Box, [tl, tr, br, bl]: Radii) {
  const pts: Point[] = [];
  const arc = (cx: number, cy: number, r: number, from: number) => {
    for (let i = 0; i <= 8; i++) {
      const a = ((from + (i * 90) / 8) * Math.PI) / 180;
      pts.push(P.pt(o, cx + r * Math.cos(a), cy + r * Math.sin(a)));
    }
  };
  arc(x + w - tr, y + tr, tr, -90);
  arc(x + w - br, y + h - br, br, 0);
  arc(x + bl, y + h - bl, bl, 90);
  arc(x + tl, y + tl, tl, 180);
  return pts;
}
function hull(points: Point[]) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o: Point, a: Point, b: Point) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list: Point[]) =>
    list.reduce<Point[]>((acc, q) => {
      while (acc.length > 1 && cross(acc.at(-2)!, acc.at(-1)!, q) <= 0) acc.pop();
      return (acc.push(q), acc);
    }, []);
  return [...half(p).slice(0, -1), ...half(p.reverse()).slice(0, -1)];
}
const path = (pts: Point[]) => "M" + pts.map((p) => p.map((v) => n(v)).join(" ")).join("L") + "Z";

/** A plate with a thickness: side, face, and the art on it. */
export function plate(
  P: Projector,
  id: number | "",
  o: Place,
  box: Box,
  radii: Radii,
  t: number,
  art: string,
) {
  const front = outline(P, o, box, radii);
  const back = front.map(([x, y]): Point => [x - t * DX, y - t * DY]);
  return (
    `<g${id ? ` data-part="${id}"` : ""}><path class="side" d="${path(hull([...front, ...back]))}"/><path class="face" d="${path(front)}"/>` +
    (art ? `<g transform="${P.m(o)}">${art}</g>` : "") +
    "</g>"
  );
}
/** What `apart.ts` moves. */
export type Part =
  | "plug"
  | "issue"
  | "list"
  | "sidebar"
  | "footer"
  | "store"
  | "search"
  | "calendar";
/** A part that `apart.ts` moves: it starts `from` there, and this is where it ends. */
export const moving = (id: Part, [x, y]: Point, art: string) =>
  `<g data-move="${id}" data-from="${n(x)} ${n(y)}">${art}</g>`;
/** How far it is from one place to another. */
export const between = (from: Place, to: Place): Point => [to.e - from.e, to.f - from.f];
export const seg = ([a, b]: Point, [c, d]: Point) => `M${n(a)} ${n(b)}L${n(c)} ${n(d)}`;
/** The end of each line stays with the part `id`. */
export const dash = (d: string, id: Part) => `<path class="dash" data-follows="${id}" d="${d}"/>`;

/** The store: a drum. Its axis is upright. */
export function store(id: number | "", cx: number, top: number, rx: number, h: number, shift = 0) {
  const ry = rx * 0.3,
    b = top + h;
  const ring = (y: number) => `M${n(cx - rx)} ${n(y)}A${rx} ${n(ry)} 0 0 0 ${n(cx + rx)} ${n(y)}`;
  let g = `<g${id ? ` data-part="${id}"` : ""}><path class="side drum" d="M${cx - rx} ${top}V${b}A${rx} ${n(ry)} 0 0 0 ${cx + rx} ${b}V${top}Z"/>`;
  g += `<ellipse class="face" cx="${cx}" cy="${top}" rx="${rx}" ry="${n(ry)}"/><ellipse class="e" cx="${cx}" cy="${top}" rx="${rx - 9}" ry="${n(ry - 5)}"/>`;
  g += `<path class="e" d="M${cx - 15} ${n(top - 3)}v-9a15 5 0 0 1 30 0v9a15 5 0 0 1-30 0Z" style="fill:var(--face)"/><path class="e" d="M${cx - 15} ${n(top - 12)}a15 5 0 0 0 30 0"/>`;
  g += `<path class="e" d="${ring(top + h * 0.24)}${ring(top + h * 0.8)}"/>`;
  return (
    g +
    `<text class="b drumtext" x="${n(cx + shift)}" y="${n(top + h * 0.55 + ry)}" text-anchor="middle">fettle.db</text></g>`
  );
}
/** Cable, plug and wall socket. The plug is pulled straight out of the socket. */
export function cord(id: number, d: string, [sx, sy]: Point, out: number, ps = 1) {
  const P = projector(ps, sx, sy),
    o = P.at(0);
  let g =
    `<g data-part="${id}">` +
    plate(
      P,
      "",
      o,
      [0, 0, 92, 78],
      [7, 7, 7, 7],
      9,
      T(46, 14, "Jira Cloud", "b", "middle") +
        `<circle class="e" cx="46" cy="47" r="20"/><circle class="k" cx="39" cy="47" r="2.8"/><circle class="k" cx="53" cy="47" r="2.8"/>`,
    );
  const [hx, hy] = P.pt(o, 46, 47);
  g += dash(
    `M${n(hx + 7)} ${n(hy)}L${n(hx + 7 + DX * (out - 8))} ${n(hy + DY * (out - 8))}`,
    "plug",
  );
  g += `<path class="cord-out" data-cord d="${d}"/><path class="cord-in" data-cord d="${d}"/>`;
  const q = (a: number, b: number) =>
    `${n(hx + DX * (out + a) * 1 + 0.2 * -b)} ${n(hy + DY * (out + a) + b * 0.98)}`;
  let plug = `<path class="pin" d="M${q(0, -6)}L${q(PIN, -6)}M${q(0, 5)}L${q(PIN, 5)}"/>`;
  plug += `<path class="face" d="M${q(17, -14)}L${q(38, -14)}L${q(48, -7)}L${q(48, 7)}L${q(38, 14)}L${q(17, 14)}Z"/><path class="e" d="M${q(38, -14)}L${q(38, 14)}M${q(22, -7)}L${q(33, -7)}M${q(22, 0)}L${q(33, 0)}M${q(22, 7)}L${q(33, 7)}"/>`;
  // At first, the plug is in the socket up to its body.
  const inside = out + PIN + 1;
  return g + moving("plug", [-DX * inside, -DY * inside], plug) + "</g>";
}
/** The numbered parts, for the drawing and for the list below it. */
export const NAMES: Record<number, string> = {
  1: "Sidebar",
  2: "Issue list",
  3: "Status marks",
  4: "Filter and sort",
  5: "Issue page",
  6: "Fields",
  7: "Attachments",
  8: "Search",
  9: "Calendar",
  10: "Key line",
  11: "Sync display",
  12: "Housing",
  13: "Store",
  14: "Cord",
};
/** A leader line and its number. The line ends in a dot on the part. */
export function numbers(list: [id: number, on: Point, at: Point][], r: number) {
  let lines = "",
    nums = "";
  for (const [id, [x, y], [cx, cy]] of [...list].sort((a, b) => a[0] - b[0])) {
    const len = Math.hypot(x - cx, y - cy);
    lines += `<path class="lead" data-lead="${id}" d="M${n(x)} ${n(y)}L${n(cx + ((x - cx) * r) / len)} ${n(cy + ((y - cy) * r) / len)}"/><circle class="dot" data-lead="${id}" cx="${n(x)}" cy="${n(y)}" r="2.6"/>`;
    nums += `<a href="#part-${id}" data-num="${id}" aria-label="${id}, ${NAMES[id]}"><circle class="hit" cx="${n(cx)}" cy="${n(cy)}" r="${r + 7}"/><circle class="num" cx="${n(cx)}" cy="${n(cy)}" r="${r}"/><text x="${n(cx)}" y="${n(cy + 5.2)}" text-anchor="middle">${id}</text></a>`;
  }
  return `<g aria-hidden="true">${lines}</g><g>${nums}</g>`;
}
