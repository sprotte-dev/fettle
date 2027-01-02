// Face-on art in the window's own coordinates (1200 x 760), taken from the screenshots.
export const n = (v: number) => String(Math.round(v * 100) / 100);
const esc = (s: string) => s.replace(/&/g, "&amp;");
export const T = (x: number, y: number, s: string, c = "", a = "") =>
  `<text x="${n(x)}" y="${n(y + 4.5)}"${c ? ` class="${c}"` : ""}${a ? ` text-anchor="${a}"` : ""}>${esc(s)}</text>`;
/** A text with a lighter or heavier one right behind it. */
const TT = (x: number, y: number, s: string, c: string, s2: string, c2 = "") =>
  `<text x="${n(x)}" y="${n(y + 4.5)}"${c ? ` class="${c}"` : ""}>${esc(s)}<tspan dx="6"${c2 ? ` class="${c2}"` : ' class="r"'}>${esc(s2)}</tspan></text>`;
export const L = (d: string, c = "h") => `<path class="${c}" d="${d}"/>`;
export const rect = (x: number, y: number, w: number, h: number, r: number, c: string) =>
  `<rect class="${c}" x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}"${r ? ` rx="${r}"` : ""}/>`;
const icon = (cx: number, cy: number, d: string, extra = "") =>
  `<g transform="translate(${n(cx - 8)} ${n(cy - 8)})"><path class="i" d="${d}"/>${extra}</g>`;
const I = {
  sidebar: (x: number, y: number) =>
    icon(x, y, "M6 3v10", `<rect class="i" x="1.7" y="2.7" width="12.6" height="10.6" rx="2"/>`),
  search: (x: number, y: number) =>
    icon(x, y, "m10.2 10.2 3.3 3.3", `<circle class="i" cx="7" cy="7" r="4.3"/>`),
  filter: (x: number, y: number) => icon(x, y, "M2.5 4.5h11M4.7 8h6.6M6.7 11.5h2.6"),
  sort: (x: number, y: number) =>
    icon(x, y, "M5 3v10m-2.3-2.3L5 13l2.3-2.3M11 13V3M8.7 5.3 11 3l2.3 2.3"),
  dashboard: (x: number, y: number) =>
    icon(
      x,
      y,
      "",
      [
        [2.5, 2.5, 6.4],
        [8.9, 2.5, 3.4],
        [2.5, 10.7, 2.8],
        [8.9, 7.7, 5.8],
      ]
        .map(([x, y, h]) => rect(x, y, 4.6, h, 1, "i"))
        .join(""),
    ),
  plus: (x: number, y: number) => icon(x, y, "M8 3.5v9M3.5 8h9"),
  subtask: (x: number, y: number) =>
    icon(x, y, "M3.5 3v6a2 2 0 0 0 2 2h1.7M12 8.5v5M9.5 11h5M6.5 4.5h6"),
  settings: (x: number, y: number) =>
    icon(
      x,
      y,
      "M2.5 5h5.6m3.4 0h2M2.5 11h2m3.4 0h5.6",
      `<circle class="i" cx="9.8" cy="5" r="1.7"/><circle class="i" cx="6.2" cy="11" r="1.7"/>`,
    ),
  close: (x: number, y: number) => icon(x, y, "m4.2 4.2 7.6 7.6m0-7.6-7.6 7.6"),
  link: (x: number, y: number) =>
    icon(
      x,
      y,
      "M7 9a2.6 2.6 0 0 0 3.7 0l2.2-2.2a2.6 2.6 0 0 0-3.7-3.7l-.9.9M9 7a2.6 2.6 0 0 0-3.7 0L3.1 9.2a2.6 2.6 0 0 0 3.7 3.7l.9-.9",
    ),
  external: (x: number, y: number) =>
    icon(
      x,
      y,
      "M9.5 3h3.5v3.5M13 3 7.5 8.5M11.5 9.5V12A1.5 1.5 0 0 1 10 13.5H4A1.5 1.5 0 0 1 2.5 12V6A1.5 1.5 0 0 1 4 4.5h2.5",
    ),
  edit: (x: number, y: number) => icon(x, y, "m3 13 .7-2.8 7-7a1.5 1.5 0 0 1 2.1 2.1l-7 7Z"),
  file: (x: number, y: number) => icon(x, y, "M4 2.5h5l3 3v8H4ZM9 2.5v3h3"),
};
type Status = "todo" | "progress" | "done";
const status = (kind: Status, cx: number, cy: number) =>
  kind === "done"
    ? `<circle class="k" cx="${cx}" cy="${cy}" r="6.5"/><path class="check" d="m${n(cx - 2.8)} ${n(cy + 0.2)} 2 2 3.6-4.2"/>`
    : `<circle class="s" cx="${cx}" cy="${cy}" r="5.75"/>` +
      (kind === "progress" ? `<path class="k" d="M${cx} ${n(cy - 3.5)}a3.5 3.5 0 0 1 0 7Z"/>` : "");

const PROJECTS = [
  ["Online shop", "Shop sprint", "Releases"],
  ["Smart kettle", "Kettle repairs", "Releases"],
  ["Tea room", "Releases"],
];
/** `isNew` is how it looks before anyone has made a dashboard or saved a filter. */
export function sidebar({ w = 200, h = 732, isNew = false } = {}) {
  let o = [22, 42, 62].map((x) => `<circle class="s" cx="${x}" cy="20" r="6"/>`).join("");
  // Back and forward.
  o += L(`m${w - 45.5} 15-5 5 5 5m21-10 5 5-5 5`, "i");
  o +=
    rect(8, 70, w - 17, 26, 4, "mark") +
    T(16, 57, "Inbox") +
    T(16, 83, "My issues", "m") +
    T(16, 109, "Current sprint") +
    T(16, 135, "Recently opened");
  if (!isNew)
    o += rect(w - 36, 49, 19, 16, 8, "k") + T(w - 26.5, 56.5, "7", "b sm unread", "middle");
  o += T(16, 172.5, "Dashboards", "sm") + I.plus(w - 23, 172);
  if (!isNew) {
    o +=
      T(16, 197, "Morning round") +
      T(16, 232, "Saved filters", "sm") +
      T(16, 256, "Bugs in the kettle");
    o += T(16, 291.5, "Jira filters", "sm") + T(16, 314, "Most urgent");
  }
  const setup = h - 73.5;
  let y = isNew ? 209 : 352;
  for (const [project, ...pages] of PROJECTS) {
    if (y + pages.length * 26 > (isNew ? h : setup - 16)) break;
    o += T(16, y, project, "b");
    pages.forEach((page, i) => (o += T(26, y + (i + 1) * 26, page)));
    y += 38 + pages.length * 26;
  }
  if (isNew) return o;
  return (
    o +
    I.plus(23, setup) +
    T(36, setup, "Choose projects") +
    I.plus(23, setup + 26) +
    T(36, setup + 26, "Choose Jira filters") +
    I.settings(23, setup + 52) +
    T(36, setup + 52, "Settings")
  );
}

/** A group with its size, or an issue: key, title and time. */
export type Row = [Status, string, number] | [Status, string, string, string];
export const ROWS: Row[] = [
  ["progress", "In progress", 3],
  ["progress", "SHOP-142", "Checkout forgets the gift note after a failed ...", "15:40"],
  ["progress", "SHOP-158", "Keep the note when the basket is restored", "15:28"],
  ["progress", "KTL-58", "Kettle does not whistle when the lid is open", "14:52"],
  ["progress", "In review", 2],
  ["progress", "SHOP-151", "Show brewing time and temperature on every tea", "13:58"],
  ["progress", "SHOP-147", "Sort the tea list by caffeine", "11:04"],
  ["todo", "To do", 6],
  ["todo", "KTL-61", "Keep warm switches off after 29 minutes in ...", "13:04"],
  ["todo", "SHOP-139", "Send the refill reminder only once", "09:34"],
  ["todo", "ROOM-24", "Print the winter menu", "07:04"],
  ["todo", "SHOP-133", "Write down how a tea sampler is priced", "27 Dec"],
  ["todo", "KTL-49", "Ask for the altitude before the first boil", "27 Dec"],
  ["todo", "SHOP-128", "Remember the last grind size for matcha", "26 Dec"],
  ["done", "Done", 5],
  ["done", "SHOP-157", "Reproduce the failed payment with a test card", "14:58"],
  ["done", "SHOP-150", "Gift wrap is missing from the order email", "09:04"],
  ["done", "KTL-55", "Boil to 80 degrees for green tea", "27 Dec"],
  ["done", "SHOP-137", "Compress the photos of the tea tins", "26 Dec"],
  ["done", "ROOM-19", "Descale the big kettle", "25 Dec"],
];
export function list({ x = 200, w = 520, rows = ROWS, narrow = false } = {}) {
  const r = x + w;
  let o =
    `<g data-sub="4">` +
    rect(r - 165, 6, 60, 28, 5, "zone") +
    I.filter(r - 149, 20) +
    I.sort(r - 117, 20) +
    "</g>" +
    I.dashboard(r - 85, 20);
  o +=
    I.sidebar(x + 21, 20) +
    T(x + 40, 20, "My issues", "b lg") +
    I.plus(r - 53, 20) +
    I.search(r - 21, 20) +
    L(`M${x} 40H${r}`, "e");
  let marks = rect(x + 11, 44, 24, 32 * rows.length - 8, 5, "zone");
  rows.forEach((row, i) => {
    const [kind, a] = row;
    const y = 40 + i * 32,
      c = y + 16;
    if (row.length === 3) {
      o += L(`M${x} ${y}H${r}M${x} ${y + 32}H${r}`) + TT(x + 36, c, a, "b", String(row[2]));
    } else {
      if (i === 1) o += rect(x, y, w, 32, 0, "mark");
      o +=
        T(x + 40, c, a) +
        T(x + (narrow ? 104 : 118), c, row[2], "m") +
        T(r - 16, c, row[3], "", "end");
    }
    marks += status(kind, x + 23, c);
  });
  return o + `<g data-sub="3">${marks}</g>`;
}

const person = (cx: number, cy: number, initials: string) =>
  `<circle class="s" cx="${n(cx)}" cy="${n(cy)}" r="9"/><text class="b initials" x="${n(cx)}" y="${n(cy + 2.9)}" text-anchor="middle">${initials}</text>`;

export function issue({
  x = 720,
  w = 480,
  title = ["Checkout forgets the gift note after a failed", "payment"],
  full = true,
} = {}) {
  const r = x + w,
    l = x + 25,
    v = x + 100;
  let o =
    T(l, 20, "SHOP-142") +
    I.subtask(r - 117, 20) +
    I.link(r - 85, 20) +
    I.external(r - 53, 20) +
    I.close(r - 21, 20) +
    L(`M${x} 40H${r}`, "e");
  title.forEach((t, i) => (o += `<text class="b xl" x="${l}" y="${n(78 + i * 23)}">${t}</text>`));
  /** Some values are drawn below. */
  const allFields: [name: string, value?: string, initials?: string][] = [
    ["Status"],
    ["Priority", "Highest"],
    ["Assignee", "Robin Steep", "RS"],
    ["Labels"],
    ["Due date", "Tue 29 Dec 2026"],
    ["Parent"],
    ["Type", "Bug"],
    ["Project", "Online shop"],
    ["Reporter", "Sam Potter", "SP"],
    ["Created", "25 Dec 2026, 17:40"],
    ["Updated", "28 Dec 2026, 15:40"],
  ];
  const fields = allFields.slice(0, full ? 11 : 7);
  let f = rect(l - 9, 121, w - 32, fields.length * 28 + 3, 5, "zone");
  fields.forEach(([k, val, initials], i) => {
    const y = 136.5 + i * 28;
    f +=
      T(l, y, k) +
      (initials ? person(v + 9, y, initials) : "") +
      (val ? T(initials ? v + 24 : v, y, val, "m") : "");
  });
  f +=
    status("progress", v + 7, 136.5) +
    T(v + 20, 136.5, "In progress", "m") +
    rect(v, 210.5, 66, 20, 4, "h") +
    T(v + 7, 220.5, "checkout", "m");
  f +=
    TT(v, 276.5, "SHOP-96", "", "A checkout that forgives mistakes", "m") +
    I.edit(Math.min(v + 260, r - 22), 276.5);
  o += `<g data-sub="6">${f}</g>`;
  if (!full)
    return (
      o +
      `<g data-sub="7">` +
      rect(l - 9, 324, w - 32, 97, 5, "zone") +
      files(l, r + 26, 340.5) +
      "</g>"
    );
  const text: [number, string][] = [
    [464.5, "Someone writes a note for a gift, the card is declined, and the"],
    [486.5, "second try sends the tea without the note."],
    [521.5, "The basket is restored from the last draft, which has no field for"],
    [543.5, "the note. The gift wrap is kept, so people only notice when the"],
    [565.5, "parcel arrives."],
  ];
  text.forEach(([y, t]) => (o += T(l, y, t, "m md")));
  o += `<g data-sub="7">` + rect(l - 9, 596, w - 32, 97, 5, "zone") + files(l, r, 612.5) + "</g>";
  o += TT(l, 717, "Subtasks", "b md", "1 of 2 done");
  return o;
}
const files = (l: number, r: number, y: number) =>
  TT(l, y, "Attachments", "b md", "2") +
  rect(l, y + 15, 28, 28, 4, "h") +
  I.file(l + 14, y + 29) +
  T(l + 36, y + 29, "payment-log.txt", "m") +
  T(r - 58, y + 29, "3 kB, Sam Potter, 11:04", "", "end") +
  rect(l, y + 47, 28, 28, 4, "h") +
  L(`M${l} ${y + 61}h28M${l + 14} ${y + 47}v28`) +
  `<circle class="k" cx="${l + 14}" cy="${y + 61}" r="2.6"/>` +
  T(l + 36, y + 61, "gift-note.png", "m") +
  T(r - 58, y + 61, "84 kB, Ida Leaf, 27 Dec", "", "end");

export function calendar({ x = 812.5, y = 265 } = {}) {
  const w = 247;
  let o =
    T(x + 12.5, y + 17.5, "in 2 weeks", "m") +
    L(`M${x + 72} ${y + 9}v17`, "i") +
    L(`M${x} ${y + 34}h${w}`, "e");
  o += T(x + 12.5, y + 50.5, "Mon 11 Jan 2027") + T(x + 12.5, y + 78.5, "January 2027", "b");
  o += L(`m${x + 207} ${y + 75}-3 3.5 3 3.5M${x + 225} ${y + 75}l3 3.5-3 3.5`, "i");
  const cx = (i: number) => x + 24.5 + i * 32.9;
  "Mo Tu We Th Fr Sa Su".split(" ").forEach((d, i) => (o += T(cx(i), y + 106, d, "sm", "middle")));
  o += rect(cx(0) - 16.5, y + 174, 33, 28, 4, "mark");
  let day = 28;
  for (let k = 0; k < 42; k++) {
    if (k === 4) day = 1;
    if (k === 35) day = 1;
    const out = k < 4 || k > 34;
    o += T(
      cx(k % 7),
      y + 131.5 + Math.floor(k / 7) * 28,
      String(day++),
      out ? "dim" : "m",
      "middle",
    );
  }
  return o + L(`M${x} ${y + 294}h${w}`, "e") + T(x + 12.5, y + 311.5, "Remove due date");
}

export function search({ x = 280, y = 72, w = 640, h = 401, narrow = false } = {}) {
  const r = x + w,
    l = x + 17;
  let o =
    `<text class="m xl" x="${l}" y="${y + 29}">kettle</text>` +
    L(`M${l + 48} ${y + 13}v20`, "i") +
    L(`M${x} ${y + 45}h${w}`, "e");
  o += rect(x, y + 49, w, 32, 0, "mark");
  ["Go to Smart kettle", "Go to Kettle repairs", "Go to Bugs in the kettle"].forEach(
    (t, i) => (o += T(l, y + 65 + i * 32, t, "m")),
  );
  const found: [Status, string, string, string, string][] = [
    ["progress", "KTL-58", "Kettle does not whistle when the lid is open", "High", "14:52"],
    ["done", "ROOM-19", "Descale the big kettle", "Medium", "25 Dec"],
    ["progress", "KTL-62", "App says boiling while the kettle is empty", "Highest", "14:10"],
    ["todo", "KTL-52", "Pair two phones with one kettle", "Low", "26 Dec"],
  ];
  found.forEach(([k, key, t, p, d], i) => {
    const c = y + 165 + i * 32;
    if (c > y + h - 44) return;
    o +=
      status(k, l + 7, c) +
      T(l + 24, c, key) +
      T(l + (narrow ? 84 : 105), c, t, "m") +
      (narrow ? "" : T(r - 111, c, p, "", "end")) +
      T(r - 17, c, d, "", "end");
  });
  return o + L(`M${x} ${y + h - 29}h${w}`, "e") + T(l, y + h - 14.5, "Nothing more in all of Jira");
}

export function footer({ w = 1200, y = 732, keys = 6 } = {}) {
  const c = y + 14;
  const shortcuts: [string, string, number][] = [
    ["S", "Change status", 16],
    ["A", "Assign", 114],
    ["C", "Comment", 175],
    ["Esc", "Close", 249],
    ["⌘K", "Search", 316],
    ["?", "Keyboard shortcuts", 392],
  ];
  let o =
    `<g data-sub="10">` +
    rect(6, y + 3, keys === 6 ? 512 : 236, 22, 4, "zone") +
    shortcuts
      .slice(0, keys)
      .map(([k, t, x]) => TT(x, c, k, "b sm", t).replace('dx="6"', 'dx="4"'))
      .join("") +
    "</g>";
  return (
    o +
    `<g data-sub="11">` +
    rect(w - 96, y + 3, 90, 22, 4, "zone") +
    T(w - 16, c, "Synced 16:04", "sm", "end") +
    "</g>"
  );
}

export function login({ w = 380 } = {}) {
  const field = (y: number, label: string, value?: string) =>
    T(20, y, label, "sm") +
    rect(20, y + 12, w - 40, 30, 6, "e") +
    (value ? T(29, y + 27, value, "m") : "");
  return (
    T(20, 30, "Log in to Jira", "b lg") +
    T(20, 51, "Fettle works with Jira Cloud and keeps your login") +
    T(20, 70, "in the Keychain of this Mac.") +
    field(98, "Jira site", "my-team.atlassian.net") +
    field(156, "Email") +
    field(214, "API token") +
    [...Array(18)]
      .map((_, i) => `<circle class="k" cx="${33 + i * 9}" cy="241" r="2.4"/>`)
      .join("") +
    rect(w - 78, 274, 58, 28, 5, "mark") +
    T(w - 49, 288, "Log in", "m", "middle")
  );
}
export function projects({ w = 330 } = {}) {
  let o =
    L("M17 13v20", "i") +
    T(17, 23, "Choose projects", "lg") +
    L(`M0 45H${w}`, "e") +
    rect(0, 49, w, 32, 0, "mark");
  [
    ["Online shop", "SHOP"],
    ["Smart kettle", "KTL"],
    ["Tea room", "ROOM"],
  ].forEach(([a, b], i) => {
    const y = 65 + i * 32;
    o += TT(17, y, a, "m", b) + L(`m${w - 27} ${y} 3 3.5 5-7`, "i");
  });
  return o;
}
