// The keyboard that shows what every key does. Shift and Command change it, as on the real one.

const KEYS = [
  ["esc", "1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "-", "=", "delete*2"],
  ["tab*1.5", "Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P", "[", "]", "\\*1.5"],
  ["caps*1.75", "A", "S", "D", "F", "G", "H", "J", "K", "L", ";", "'", "return*2.25"],
  ["shift*2.25", "Z", "X", "C", "V", "B", "N", "M", ",", ".", "/", "gap*.75", "↑", "gap"],
  ["control*1.25", "option*1.25", "command*1.5", "space*6.5", "command*1.5", "←", "↓", "→"],
];

const LAYERS = {
  "": {
    esc: "Close", return: "Open", space: "Preview", "↑": "Up", "↓": "Down", "←": "Column", "→": "Column",
    J: "Down", K: "Up", F: "Filter", V: "Sort", N: "New issue", S: "Status", A: "Assign", P: "Priority",
    L: "Labels", D: "Due date", U: "Open parent", E: "Summary", C: "Comment", Y: "Copy key", O: "Open in Jira",
  },
  shift: {
    "←": "Move card", "→": "Move card", N: "Subtask", P: "Parent", E: "Describe", A: "Attach files",
    L: "Link issue", Y: "Copy link",
  },
  command: {
    1: "My issues", 2: "Sprint", 3: "Recent", P: "Projects", B: "Sidebar", K: "Find", S: "Save filter",
    ",": "Settings", return: "Send",
  },
  "shift command": { P: "Jira filters" },
};

const board = document.querySelector(".keyboard");
const list = document.querySelector(".list");
const held = { shift: false, command: false };
const clicked = { shift: false, command: false };

const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent);
const NAMES = isMac ? {} : { command: "ctrl", return: "enter", control: "fn", option: "alt" };

const keys = KEYS.flatMap((row) => {
  const line = document.createElement("div");
  line.className = "keys-row";
  board.append(line);
  return row.map((entry) => {
    const [name, width = 1] = entry.length > 1 ? entry.split("*") : [entry];
    const isModifier = name in held;
    const key = document.createElement(isModifier ? "button" : "span");
    key.className = name === "gap" ? "key gap" : "key";
    // Four columns are as wide as one letter.
    key.style.gridColumn = `span ${width * 4}`;
    if (name !== "gap") {
      const legend = document.createElement("b");
      legend.textContent = NAMES[name] ?? name;
      key.append(legend, document.createElement("i"));
    }
    if (isModifier) {
      key.addEventListener("click", () => {
        clicked[name] = !clicked[name];
        draw();
      });
    }
    line.append(key);
    return { name, key, isModifier };
  });
});

function draw() {
  const isOn = (name) => held[name] !== clicked[name];
  const layer = LAYERS[Object.keys(held).filter(isOn).join(" ")];
  for (const { name, key, isModifier } of keys) {
    if (key.classList.contains("gap")) continue;
    const does = layer[name] ?? "";
    key.lastChild.textContent = does;
    key.classList.toggle("used", does !== "");
    if (isModifier) {
      key.classList.toggle("held", isOn(name));
      key.setAttribute("aria-pressed", isOn(name));
    } else {
      // Only what a key does is worth reading aloud.
      key.toggleAttribute("aria-hidden", does === "");
      if (does === "") key.setAttribute("aria-hidden", "true");
    }
  }
}

function hold(event, value) {
  const name = { Shift: "shift", [isMac ? "Meta" : "Control"]: "command" }[event.key];
  if (!name || held[name] === value) return;
  held[name] = value;
  draw();
}

addEventListener("keydown", (event) => hold(event, true));
addEventListener("keyup", (event) => hold(event, false));
addEventListener("blur", () => {
  held.shift = held.command = false;
  draw();
});
draw();
// The keyboard shows the same, except where it does not fit.
if (matchMedia("(min-width: 1000px)").matches) list.open = false;
