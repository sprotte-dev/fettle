// The drawings of the page, each without its <svg>.
import * as A from "./art";
import {
  between,
  type Box,
  cord,
  dash,
  DX,
  DY,
  moving,
  numbers,
  type Part,
  type Place,
  plate,
  type Point,
  projector,
  seg,
  store,
} from "./paper";
const { n } = A;

const FOOT: Box = [0, 732, 1200, 28];
const SIDE: Box = [0, 0, 200, 732];
const LIST: Box = [200, 0, 520, 732];
const ISSUE: Box = [720, 0, 480, 732];
const CAL: Box = [812.5, 265, 247, 329];
const PAL: Box = [280, 72, 640, 401];

/** The window, taken apart. */
export function wide() {
  const P = projector(0.655, 204, 334);
  const oH = P.at(0),
    oS = P.at(84),
    oL = P.at(186),
    oI = P.at(288),
    oC = P.at(496),
    oF = P.at(288, -46),
    oP = P.at(0);
  [oP.e, oP.f] = [252, 57];
  let g = cord(14, "M96 486C96 570 150 600 210 640S340 760 300 824S226 886 158 870", [18, 816], 52);
  // At first, the store is behind the window.
  g += moving("store", [302, 70], store(13, 98, 262, 82, 214));
  const pins: Point[] = [
    [14, 14],
    [186, 14],
    [14, 718],
    [186, 718],
    [214, 14],
    [706, 14],
    [214, 718],
    [706, 718],
    [734, 14],
    [1186, 14],
    [734, 718],
    [1186, 718],
  ];
  let tray =
    A.rect(8, 8, 1184, 744, 6, "e") +
    A.L("M200 8V724M720 8V724M8 724H1192", "e") +
    A.L("M204 8V724M724 8V724M8 728H1192");
  tray += pins.map(([x, y]) => `<circle class="e" cx="${x}" cy="${y}" r="4"/>`).join("");
  g += plate(P, 12, oH, [0, 0, 1200, 760], [12, 12, 12, 12], 26, tray);
  const link = (id: Part, o: Place, list: Point[]) =>
    dash(list.map(([x, y]) => seg(P.pt(oH, x, y), P.pt(o, x, y))).join(""), id);
  g +=
    link("sidebar", oS, pins.slice(0, 4)) +
    link("list", oL, pins.slice(4, 8)) +
    link("issue", oI, pins.slice(8, 12)) +
    link("footer", oF, [
      [6, 746],
      [1194, 746],
    ]);
  // The search comes out from behind the other plates, so they have to cover it.
  g += moving("search", between(oP, oH), plate(P, 8, oP, PAL, [6, 6, 6, 6], 10, A.search()));
  // While they are together, each plate hides the edge of the next one.
  g += moving("footer", between(oF, oH), plate(P, "", oF, FOOT, [3, 3, 10, 10], 10, A.footer()));
  g += moving("issue", between(oI, oH), plate(P, 5, oI, ISSUE, [3, 10, 3, 3], 10, A.issue()));
  g += moving("list", between(oL, oH), plate(P, 2, oL, LIST, [3, 3, 3, 3], 10, A.list()));
  g += moving("sidebar", between(oS, oH), plate(P, 1, oS, SIDE, [10, 3, 3, 3], 10, A.sidebar()));
  // The calendar opens on the issue, as it does in the app.
  g += dash(seg(P.pt(P.at(312), 1057, 267), P.pt(oC, 1057, 267)), "calendar");
  g += moving(
    "calendar",
    between(oC, P.at(298)),
    plate(P, 9, oC, CAL, [6, 6, 6, 6], 10, A.calendar()),
  );
  g += numbers(
    [
      [13, [48, 440], [26, 536]],
      [14, [232, 873], [300, 916]],
      [12, P.pt(oH, 1140, -10), [952, 116]],
      [8, P.pt(oP, 905, 366), [872, 70]],
      [1, P.pt(oS, 60, 590), [246, 649]],
      [2, P.pt(oL, 640, 280), [874, 478]],
      [3, P.pt(oL, 211, 408), [462, 640]],
      [4, P.pt(oL, 615, 14), [866, 262]],
      [5, P.pt(oI, 940, 20), [1090, 166]],
      [6, P.pt(oI, 1100, 190), [1276, 258]],
      [7, P.pt(oI, 737, 645), [874, 768]],
      [9, P.pt(oC, 1020, 577), [1276, 796]],
      [10, P.pt(oF, 440, 760), [772, 930]],
      [11, P.pt(oF, 1106, 746), [1120, 868]],
    ],
    14,
  );
  return `<g data-camera>${g}</g>`;
}

/** The same parts for a narrow screen: a narrower window, taken apart from top to bottom. */
export function tall() {
  const P = projector(0.76, 0, 0);
  const put = (e: number, f: number): Place => ({ e, f });
  const oH = put(102, 104),
    oS = put(176, 172),
    oP = put(46, 612),
    oL = put(46, 862),
    oI = put(46, 1144),
    oC = put(194, 1392),
    oF = put(46, 1688);
  let g = cord(
    14,
    "M46 262C46 330 20 346 20 392S66 455 116 468S158 540 122 538",
    [6, 480],
    40,
    0.88,
  );
  g += store(13, 52, 124, 46, 136, -4);
  let tray =
    A.rect(8, 8, 354, 444, 6, "e") + A.L("M200 8V424M8 424H362", "e") + A.L("M204 8V424M8 428H362");
  tray += [
    [14, 14],
    [186, 14],
    [14, 414],
    [186, 414],
    [214, 14],
    [356, 14],
    [214, 414],
    [356, 414],
  ]
    .map(([x, y]) => `<circle class="e" cx="${x}" cy="${y}" r="4"/>`)
    .join("");
  g += plate(P, 12, oH, [0, 0, 370, 460], [12, 12, 12, 12], 18, tray);
  const line = (id: Part, a: Place, b: Place, pairs: [Point, Point][]) =>
    dash(pairs.map(([p, q]) => seg(P.pt(a, ...p), P.pt(b, ...q))).join(""), id);
  g += line(
    "sidebar",
    oH,
    oS,
    (
      [
        [14, 14],
        [186, 14],
        [14, 414],
      ] satisfies Point[]
    ).map((p): [Point, Point] => [p, p]),
  );
  g += line("search", oH, oP, [
    [
      [8, 459],
      [8, 0],
    ],
    [
      [362, 459],
      [392, 0],
    ],
  ]);
  g += moving(
    "sidebar",
    between(oS, oH),
    plate(P, 1, oS, [0, 0, 200, 500], [10, 3, 3, 3], 8, A.sidebar({ h: 500 })),
  );
  // Below the first one, each part starts on the one above it.
  const down = (id: Part, a: Place, h: number, b: Place) =>
    line(
      id,
      a,
      b,
      [8, 392].map((x): [Point, Point] => [
        [x, h - 1],
        [x, 0],
      ]),
    );
  g +=
    down("list", oP, 270, oL) +
    moving(
      "search",
      [0, -200],
      plate(
        P,
        8,
        oP,
        [0, 0, 400, 270],
        [6, 6, 6, 6],
        8,
        A.search({ x: 0, y: 0, w: 400, h: 270, narrow: true }),
      ),
    );
  const short: Record<string, string> = {
    "SHOP-142": "Checkout forgets the gift note after ...",
    "KTL-61": "Keep warm switches off after 29 ...",
    "SHOP-157": "Reproduce the failed payment with ...",
  };
  const rows = [...A.ROWS.slice(0, 3), ...A.ROWS.slice(7, 10), ...A.ROWS.slice(14, 16)].map(
    (row): A.Row => {
      if (row.length === 3) return row;
      const [status, key, title, time] = row;
      return [status, key, short[key] ?? title, time];
    },
  );
  g +=
    down("issue", oL, 314, oI) +
    moving(
      "list",
      [0, -200],
      plate(
        P,
        2,
        oL,
        [0, 0, 400, 314],
        [3, 3, 3, 3],
        8,
        A.list({ x: 0, w: 400, rows, narrow: true }),
      ),
    );
  g +=
    down("footer", oI, 440, oF) +
    moving(
      "issue",
      [0, -200],
      plate(
        P,
        5,
        oI,
        [0, 0, 400, 440],
        [3, 3, 3, 3],
        8,
        A.issue({
          x: 0,
          w: 400,
          title: ["Checkout forgets the gift note", "after a failed payment"],
          full: false,
        }),
      ),
    );
  g += moving(
    "footer",
    [0, -200],
    plate(P, "", oF, [0, 0, 400, 28], [3, 3, 10, 10], 8, A.footer({ w: 400, y: 0, keys: 3 })),
  );
  g += moving(
    "calendar",
    [-90, -110],
    plate(P, 9, oC, [0, 0, 247, 329], [6, 6, 6, 6], 8, A.calendar({ x: 0, y: 0 })),
  );
  g += numbers(
    [
      [13, [28, 178], [22, 66]],
      [14, [103, 541], [22, 580]],
      [12, P.pt(oH, 250, -8), [336, 22]],
      [1, P.pt(oS, 172, 330), [356, 520]],
      [8, P.pt(oP, 330, 112), [368, 690]],
      [4, P.pt(oL, 265, 6), [366, 792]],
      [2, P.pt(oL, 300, 152), [368, 930]],
      [3, P.pt(oL, 11, 216), [18, 1048]],
      [5, P.pt(oI, 10, 66), [18, 1166]],
      [6, P.pt(oI, 16, 220), [18, 1290]],
      [7, P.pt(oI, 16, 370), [18, 1446]],
      [9, P.pt(oC, 226, 311), [368, 1674]],
      [10, P.pt(oF, 160, 25), [140, 1722]],
      [11, P.pt(oF, 344, 25), [262, 1722]],
    ],
    15,
  );
  return g;
}

/** The window as the app shows it, for the cover. */
export function cover() {
  const P = projector(0.8, 60, 214),
    o = P.at(0);
  let g = `<path class="cord-out" d="M66 590C4 596 20 756 -70 772S-330 736 -480 764S-900 800 -1100 760"/><path class="cord-in" d="M66 590C4 596 20 756 -70 772S-330 736 -480 764S-900 800 -1100 760"/>`;
  g += plate(
    P,
    "",
    o,
    [0, 0, 1200, 760],
    [12, 12, 12, 12],
    40,
    A.L("M200 0V732M720 0V732M0 732H1200", "e") + A.sidebar() + A.list() + A.issue() + A.footer(),
  );
  // Nothing can be pointed at here.
  return g.replace(/ data-sub="\d+"/g, "").replace(/<rect class="zone"[^>]*>/g, "");
}

const steps = projector(0.8, 0, 0);

/** Step 1: the login. */
export const login = () =>
  plate(steps, "", { e: 15, f: 68 }, [0, 0, 380, 318], [8, 8, 8, 8], 14, A.login());

/** Step 2: the choice of projects in front of the sidebar. */
export const projects = () =>
  plate(
    steps,
    "",
    { e: 12, f: 36 },
    [0, 0, 200, 364],
    [10, 3, 3, 3],
    10,
    A.sidebar({ h: 364, isNew: true }),
  ) + plate(steps, "", { e: 92, f: 176 }, [0, 0, 330, 150], [8, 8, 8, 8], 10, A.projects());

/** Step 3: the store, with the plug in the socket. */
export function filling() {
  const Q = projector(1, 236, 206),
    o = Q.at(0),
    d = "M79 262C79 300 118 316 170 316S356 322 352 288S332 259 306 252";
  const [hx, hy] = Q.pt(o, 46, 47),
    q = (m: number, k: number) => `${n(hx + DX * m - 0.2 * k)} ${n(hy + DY * m + 0.98 * k)}`;
  let c = plate(
    Q,
    "",
    o,
    [0, 0, 92, 78],
    [7, 7, 7, 7],
    9,
    A.T(46, 14, "Jira Cloud", "b", "middle") + `<circle class="e" cx="46" cy="47" r="20"/>`,
  );
  c += `<path class="cord-out" d="${d}"/><path class="cord-in" d="${d}"/>`;
  c += `<path class="face" d="M${q(-2, -14)}L${q(20, -14)}L${q(30, -7)}L${q(30, 7)}L${q(20, 14)}L${q(-2, 14)}Z"/><path class="e" d="M${q(20, -14)}L${q(20, 14)}M${q(4, -7)}L${q(15, -7)}M${q(4, 0)}L${q(15, 0)}M${q(4, 7)}L${q(15, 7)}"/>`;
  return c + store("", 79, 40, 78, 206);
}
