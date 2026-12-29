// Draws the figures and puts them into the page: bun site/ideas/manual/drawing/build.mjs
import { readFileSync, writeFileSync } from "node:fs";
import * as A from "./art.mjs";
const { n, L } = A;
const KX = 0.955, KY = -0.17;            // how the window's x axis lies on the paper (uphill)
const DX = 0.955, DY = 0.225;            // the way out of the window, towards the reader

function projector(s, ox, oy) {
  const at = (d = 0, up = 0) => ({ e: ox + d * DX, f: oy + d * DY - up });
  const pt = (o, x, y) => [o.e + s * KX * x, o.f + s * (KY * x + y)];
  const m = (o) => `matrix(${+(s * KX).toFixed(5)} ${+(s * KY).toFixed(5)} 0 ${s} ${n(o.e)} ${n(o.f)})`;
  return { at, pt, m, s };
}
/** Outline of a rounded plate, as points on the paper. */
function outline(P, o, [x, y, w, h], radii) {
  const [tl, tr, br, bl] = radii, pts = [];
  const arc = (cx, cy, r, from) => {
    for (let i = 0; i <= 8; i++) {
      const a = ((from + (i * 90) / 8) * Math.PI) / 180;
      pts.push(P.pt(o, cx + r * Math.cos(a), cy + r * Math.sin(a)));
    }
  };
  arc(x + w - tr, y + tr, tr, -90); arc(x + w - br, y + h - br, br, 0);
  arc(x + bl, y + h - bl, bl, 90); arc(x + tl, y + tl, tl, 180);
  return pts;
}
function hull(points) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const half = (list) => list.reduce((acc, q) => {
    while (acc.length > 1 && cross(acc.at(-2), acc.at(-1), q) <= 0) acc.pop();
    return acc.push(q), acc;
  }, []);
  return [...half(p).slice(0, -1), ...half(p.reverse()).slice(0, -1)];
}
const path = (pts) => "M" + pts.map((p) => p.map((v) => n(v)).join(" ")).join("L") + "Z";

/** A plate with a thickness: side, face, and the art on it. */
function plate(P, id, o, box, radii, t, art, extra = "") {
  const front = outline(P, o, box, radii);
  const back = front.map(([x, y]) => [x - t * DX, y - t * DY]);
  return `<g${id ? ` data-part="${id}"` : ""}><path class="side" d="${path(hull([...front, ...back]))}"/><path class="face" d="${path(front)}"/>` +
    (art ? `<g transform="${P.m(o)}">${art}</g>` : "") + extra + "</g>";
}
const seg = ([a, b], [c, d]) => `M${n(a)} ${n(b)}L${n(c)} ${n(d)}`;
const dash = (d) => `<path class="dash" d="${d}"/>`;

/** The store: a drum. Its axis is upright. */
function store(id, cx, top, rx, h, shift = 0) {
  const ry = rx * 0.3, b = top + h;
  const ring = (y) => `M${n(cx - rx)} ${n(y)}A${rx} ${n(ry)} 0 0 0 ${n(cx + rx)} ${n(y)}`;
  let g = `<g data-part="${id}"><path class="side drum" d="M${cx - rx} ${top}V${b}A${rx} ${n(ry)} 0 0 0 ${cx + rx} ${b}V${top}Z"/>`;
  g += `<ellipse class="face" cx="${cx}" cy="${top}" rx="${rx}" ry="${n(ry)}"/><ellipse class="e" cx="${cx}" cy="${top}" rx="${rx - 9}" ry="${n(ry - 5)}"/>`;
  g += `<path class="e" d="M${cx - 15} ${n(top - 3)}v-9a15 5 0 0 1 30 0v9a15 5 0 0 1-30 0Z" style="fill:var(--face)"/><path class="e" d="M${cx - 15} ${n(top - 12)}a15 5 0 0 0 30 0"/>`;
  g += `<path class="e" d="${ring(top + h * 0.24)}${ring(top + h * 0.8)}"/>`;
  return g + `<text class="b drumtext" x="${n(cx + shift)}" y="${n(top + h * 0.55 + ry)}" text-anchor="middle">fettle.db</text></g>`;
}
/** Cable, plug and wall socket. The plug is pulled straight out of the socket. */
function cord(id, d, [sx, sy], out, ps = 1) {
  const P = projector(ps, sx, sy), o = P.at(0);
  let g = `<g data-part="${id}">` + plate(P, "", o, [0, 0, 92, 78], [7, 7, 7, 7], 9, A.T(46, 14, "Jira Cloud", "b", "middle") + `<circle class="e" cx="46" cy="47" r="20"/><circle class="k" cx="39" cy="47" r="2.8"/><circle class="k" cx="53" cy="47" r="2.8"/>`);
  const [hx, hy] = P.pt(o, 46, 47);
  g += dash(`M${n(hx + 7)} ${n(hy)}l${n(DX * (out - 8))} ${n(DY * (out - 8))}`);
  g += `<path class="cord-out" d="${d}"/><path class="cord-in" d="${d}"/>`;
  const q = (a, b) => `${n(hx + DX * (out + a) * 1 + 0.2 * -b)} ${n(hy + DY * (out + a) + b * 0.98)}`;
  g += `<path class="pin" d="M${q(0, -6)}L${q(18, -6)}M${q(0, 5)}L${q(18, 5)}"/>`;
  g += `<path class="face" d="M${q(17, -14)}L${q(38, -14)}L${q(48, -7)}L${q(48, 7)}L${q(38, 14)}L${q(17, 14)}Z"/><path class="e" d="M${q(38, -14)}L${q(38, 14)}M${q(22, -7)}L${q(33, -7)}M${q(22, 0)}L${q(33, 0)}M${q(22, 7)}L${q(33, 7)}"/>`;
  return g + "</g>";
}
const NAMES = { 1: "Sidebar", 2: "Issue list", 3: "Status marks", 4: "Filter and sort", 5: "Issue page", 6: "Fields", 7: "Attachments", 8: "Search", 9: "Calendar", 10: "Key line", 11: "Sync display", 12: "Housing", 13: "Store", 14: "Cord" };
/** A leader line and its number. The line ends in a dot on the part. */
function numbers(list, r) {
  let lines = "", nums = "";
  for (const [id, [x, y], [cx, cy]] of [...list].sort((a, b) => a[0] - b[0])) {
    const len = Math.hypot(x - cx, y - cy);
    lines += `<path class="lead" data-lead="${id}" d="M${n(x)} ${n(y)}L${n(cx + ((x - cx) * r) / len)} ${n(cy + ((y - cy) * r) / len)}"/><circle class="dot" data-lead="${id}" cx="${n(x)}" cy="${n(y)}" r="2.6"/>`;
    nums += `<a href="#part-${id}" data-num="${id}" aria-label="${id}, ${NAMES[id]}"><circle class="hit" cx="${n(cx)}" cy="${n(cy)}" r="${r + 7}"/><circle class="num" cx="${n(cx)}" cy="${n(cy)}" r="${r}"/><text x="${n(cx)}" y="${n(cy + 5.2)}" text-anchor="middle">${id}</text></a>`;
  }
  return `<g aria-hidden="true">${lines}</g><g>${nums}</g>`;
}

const FOOT = [0, 732, 1200, 28], SIDE = [0, 0, 200, 732], LIST = [200, 0, 520, 732], ISSUE = [720, 0, 480, 732];
const CAL = [812.5, 265, 247, 329], PAL = [280, 72, 640, 401];

function exploded() {
  const W = 1360, H = 962, P = projector(0.655, 204, 334);
  const oH = P.at(0), oS = P.at(84), oL = P.at(186), oI = P.at(288), oC = P.at(496), oF = P.at(288, -46), oP = P.at(0);
  [oP.e, oP.f] = [252, 57];
  const drum = [98, 262, 82, 214];
  let g = cord(14, "M96 486C96 570 150 600 210 640S340 760 300 824S226 886 158 870", [18, 816], 52);
  g += store(13, ...drum);
  const pins = [[14, 14], [186, 14], [14, 718], [186, 718], [214, 14], [706, 14], [214, 718], [706, 718], [734, 14], [1186, 14], [734, 718], [1186, 718]];
  let tray = A.rect(8, 8, 1184, 744, 6, "e") + L("M200 8V724M720 8V724M8 724H1192", "e") + L("M204 8V724M724 8V724M8 728H1192");
  tray += pins.map(([x, y]) => `<circle class="e" cx="${x}" cy="${y}" r="4"/>`).join("");
  g += plate(P, 12, oH, [0, 0, 1200, 760], [12, 12, 12, 12], 26, tray);
  const link = (o, list, from = oH) => list.map(([x, y]) => seg(P.pt(from, x, y), P.pt(o, x, y))).join("");
  g += dash(link(oS, pins.slice(0, 4)) + link(oL, pins.slice(4, 8)) + link(oI, pins.slice(8, 12)) + link(oF, [[6, 746], [1194, 746]]));
  g += plate(P, 1, oS, SIDE, [10, 3, 3, 3], 10, A.sidebar());
  g += plate(P, 2, oL, LIST, [3, 3, 3, 3], 10, A.list());
  g += plate(P, 5, oI, ISSUE, [3, 10, 3, 3], 10, A.issue());
  g += plate(P, "", oF, FOOT, [3, 3, 10, 10], 10, A.footer());
  g += dash(seg(P.pt(P.at(312), 1057, 267), P.pt(oC, 1057, 267)));
  g += plate(P, 9, oC, CAL, [6, 6, 6, 6], 10, A.calendar());
  g += plate(P, 8, oP, PAL, [6, 6, 6, 6], 10, A.search());
  g += numbers([
    [13, [60, 380], [34, 214]], [14, [232, 873], [300, 916]],
    [12, P.pt(oH, 1140, -10), [952, 116]],
    [8, P.pt(oP, 905, 366), [872, 70]],
    [1, P.pt(oS, 60, 500), [246, 590]],
    [2, P.pt(oL, 640, 280), [874, 478]],
    [3, P.pt(oL, 211, 408), [462, 640]],
    [4, P.pt(oL, 647, 14), [866, 262]],
    [5, P.pt(oI, 940, 20), [1090, 166]],
    [6, P.pt(oI, 1100, 190), [1276, 258]],
    [7, P.pt(oI, 737, 645), [874, 768]],
    [9, P.pt(oC, 1020, 577), [1276, 796]],
    [10, P.pt(oF, 440, 760), [772, 930]],
    [11, P.pt(oF, 1106, 746), [1120, 868]],
  ], 14);
  return `<svg class="wide" viewBox="0 0 ${W} ${H}" role="group" aria-label="Line drawing of the window of Fettle, taken apart into 14 numbered parts">${g}</svg>`;
}

/** The same parts for a narrow screen: a narrower window, taken apart from top to bottom. */
function tall() {
  const W = 390, H = 1740, P = projector(0.76, 0, 0);
  const put = (e, f) => ({ e, f });
  const oH = put(102, 104), oS = put(176, 172), oP = put(46, 612), oL = put(46, 862), oI = put(46, 1144), oC = put(194, 1392), oF = put(46, 1688);
  let g = cord(14, "M46 262C46 330 20 346 20 392S66 455 116 468S158 540 122 538", [6, 480], 40, 0.88);
  g += store(13, 52, 124, 46, 136, -4);
  let tray = A.rect(8, 8, 354, 444, 6, "e") + L("M200 8V424M8 424H362", "e") + L("M204 8V424M8 428H362");
  tray += [[14, 14], [186, 14], [14, 414], [186, 414], [214, 14], [356, 14], [214, 414], [356, 414]].map(([x, y]) => `<circle class="e" cx="${x}" cy="${y}" r="4"/>`).join("");
  g += plate(P, 12, oH, [0, 0, 370, 460], [12, 12, 12, 12], 18, tray);
  const line = (a, b, pairs) => dash(pairs.map(([p, q]) => seg(P.pt(a, ...p), P.pt(b, ...q))).join(""));
  g += line(oH, oS, [[14, 14], [186, 14], [14, 414]].map((p) => [p, p]));
  g += line(oH, oP, [[[8, 459], [8, 0]], [[362, 459], [392, 0]]]);
  g += plate(P, 1, oS, [0, 0, 200, 500], [10, 3, 3, 3], 8, A.sidebar({ h: 500 }));
  const down = (a, h, b) => line(a, b, [8, 392].map((x) => [[x, h - 1], [x, 0]]));
  g += down(oP, 270, oL) + plate(P, 8, oP, [0, 0, 400, 270], [6, 6, 6, 6], 8, A.search({ x: 0, y: 0, w: 400, h: 270, narrow: true }));
  const short = { "SHOP-142": "Checkout forgets the gift note after ...", "KTL-61": "Keep warm switches off after 29 ...", "SHOP-157": "Reproduce the failed payment with ..." };
  const rows = [...A.ROW_LIST.slice(0, 3), ...A.ROW_LIST.slice(7, 10), ...A.ROW_LIST.slice(14, 16)].map((r) => (short[r[1]] ? [r[0], r[1], short[r[1]], r[3]] : r));
  g += down(oL, 314, oI) + plate(P, 2, oL, [0, 0, 400, 314], [3, 3, 3, 3], 8, A.list({ x: 0, w: 400, rows, narrow: true }));
  g += down(oI, 440, oF) + plate(P, 5, oI, [0, 0, 400, 440], [3, 3, 3, 3], 8, A.issue({ x: 0, w: 400, title: ["Checkout forgets the gift note", "after a failed payment"], full: false }));
  g += plate(P, "", oF, [0, 0, 400, 28], [3, 3, 10, 10], 8, A.footer({ w: 400, y: 0, keys: 3 }));
  g += plate(P, 9, oC, [0, 0, 247, 329], [6, 6, 6, 6], 8, A.calendar({ x: 0, y: 0 }));
  g += numbers([
    [13, [28, 178], [22, 66]], [14, [103, 541], [22, 580]],
    [12, P.pt(oH, 250, -8), [336, 22]],
    [1, P.pt(oS, 172, 330), [356, 520]],
    [8, P.pt(oP, 330, 112), [368, 690]],
    [4, P.pt(oL, 267, 6), [366, 792]],
    [2, P.pt(oL, 300, 152), [368, 930]],
    [3, P.pt(oL, 11, 216), [18, 1048]],
    [5, P.pt(oI, 10, 66), [18, 1166]],
    [6, P.pt(oI, 16, 220), [18, 1290]],
    [7, P.pt(oI, 16, 370), [18, 1446]],
    [9, P.pt(oC, 226, 311), [368, 1674]],
    [10, P.pt(oF, 160, 25), [140, 1722]],
    [11, P.pt(oF, 344, 25), [262, 1722]],
  ], 15);
  return `<svg class="tall" viewBox="0 0 ${W} ${H}" role="group" aria-label="Line drawing of a narrow window of Fettle, taken apart into 14 numbered parts">${g}</svg>`;
}

function closed() {
  const P = projector(0.8, 60, 214), o = P.at(0);
  let g = `<path class="cord-out" d="M66 590C4 596 20 756 -70 772S-330 736 -480 764S-900 800 -1100 760"/><path class="cord-in" d="M66 590C4 596 20 756 -70 772S-330 736 -480 764S-900 800 -1100 760"/>`;
  g += plate(P, "", o, [0, 0, 1200, 760], [12, 12, 12, 12], 40, L("M200 0V732M720 0V732M0 732H1200", "e") + A.sidebar() + A.list() + A.issue() + A.footer());
  return `<svg class="cover-art" viewBox="0 0 1000 840" role="img" aria-label="Line drawing of the window of Fettle: a sidebar, a list of issues and an open issue">${g}</svg>`;
}
const small = (name, label, inner, w = 360, h = 330) => `<svg class="${name}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${label}">${inner}</svg>`;
function steps() {
  const P = projector(0.8, 0, 0), at = (e, f) => ({ e, f });
  const a = plate(P, "", at(15, 68), [0, 0, 380, 318], [8, 8, 8, 8], 14, A.login());
  const s = at(12, 36), p = at(92, 176);
  const b = plate(P, "", s, [0, 0, 200, 364], [10, 3, 3, 3], 10, A.sidebar({ h: 430, bottom: false }).replace(/<text[^>]*>Tea room<\/text>/, "")) +
    dash([263.5, 327.5].map((y, i) => seg(P.pt(s, 120, y), P.pt(p, 40, 0))).slice(0, 0).join("")) +
    plate(P, "", p, [0, 0, 330, 150], [8, 8, 8, 8], 10, A.projects());
  // the plug sits in the socket
  const Q = projector(1, 236, 206), o = Q.at(0), d = "M79 262C79 300 118 316 170 316S356 322 352 288S332 259 306 252";
  const [hx, hy] = Q.pt(o, 46, 47), q = (m, k) => `${n(hx + DX * m - 0.2 * k)} ${n(hy + DY * m + 0.98 * k)}`;
  let c = plate(Q, "", o, [0, 0, 92, 78], [7, 7, 7, 7], 9, A.T(46, 14, "Jira Cloud", "b", "middle") + `<circle class="e" cx="46" cy="47" r="20"/>`);
  c += `<path class="cord-out" d="${d}"/><path class="cord-in" d="${d}"/>`;
  c += `<path class="face" d="M${q(-2, -14)}L${q(20, -14)}L${q(30, -7)}L${q(30, 7)}L${q(20, 14)}L${q(-2, 14)}Z"/><path class="e" d="M${q(20, -14)}L${q(20, 14)}M${q(4, -7)}L${q(15, -7)}M${q(4, 0)}L${q(15, 0)}M${q(4, 7)}L${q(15, 7)}"/>`;
  c = c + store(0, 79, 40, 78, 206).replace(' data-part="0"', "");
  return { step1: small("step", "The login form of Fettle: Jira site, email and API token", a), step2: small("step", "The list of projects in front of the sidebar", b), step3: small("step", "The store of Fettle, connected to Jira Cloud", c) };
}
const bare = (svg) => svg.replace(/ data-sub="\d+"/g, "").replace(/<rect class="zone"[^>]*>/g, "");
const { step1, step2, step3 } = steps();
/** The drawings in the order of the page, by their class. */
const drawings = { "cover-art": [bare(closed())], wide: [exploded()], tall: [tall()], step: [step1, step2, step3] };

const page = new URL("../index.html", import.meta.url);
let html = readFileSync(page, "utf8");
for (const [name, svgs] of Object.entries(drawings)) {
  html = html.replace(new RegExp(`<svg class="${name}".*?</svg>`, "gs"), () => {
    if (svgs.length === 0) throw new Error(`The page has too many drawings of the class ${name}.`);
    return svgs.shift();
  });
  if (svgs.length > 0) throw new Error(`The page has too few drawings of the class ${name}.`);
}
writeFileSync(page, html);
