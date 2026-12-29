// Joins the numbers in the drawing with the list of parts. Without this file, a number is a link to its entry.
const drawing = document.getElementById("drawing");
const items = [...document.querySelectorAll(".part-list li")];
const flag = document.createElement("div");
flag.className = "flag";
flag.hidden = true;
drawing.append(flag);

/** The bar above the pages covers this much of the screen. */
const BAR = 56;
/** The number that was clicked or has the focus. */
let pinned = null;

const piecesOf = (id) =>
  drawing.querySelectorAll(`[data-part="${id}"], [data-sub="${id}"], [data-num="${id}"]`);

/** Marks a part everywhere. With a number, its description appears next to that number. */
function show(id, number) {
  for (const marked of document.querySelectorAll(".parts .on")) marked.classList.remove("on");
  flag.hidden = true;
  if (!id) return;
  const item = items[id - 1];
  item.classList.add("on");
  for (const piece of piecesOf(id)) piece.classList.add("on");
  if (number) describe(item, number);
}

/** Puts the description next to the number, on the side that its line does not come from. */
function describe(item, number) {
  flag.replaceChildren(...[...item.childNodes].map((node) => node.cloneNode(true)));
  flag.hidden = false;
  const frame = drawing.getBoundingClientRect();
  const middle = (element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2, r: width / 2 + 9 };
  };
  const { x, y, r } = middle(number.querySelector(".num"));
  const dot = middle(number.closest("svg").querySelector(`.dot[data-lead="${number.dataset.num}"]`));
  const { offsetWidth: w, offsetHeight: h } = flag;

  const within = (value, min, max) => Math.max(min, Math.min(value, max));
  // It moves along the number to stay on the screen, but never away from it.
  const onScreen = within(y - h / 2, BAR, innerHeight - h - 8);
  const beside = { top: within(onScreen, y + r - h, y - r) };
  const middleX = within(x - w / 2, frame.left, frame.right - w);
  const right = { ...beside, left: x + r };
  const left = { ...beside, left: x - r - w };
  const above = { left: middleX, top: y - r - h };
  const below = { left: middleX, top: y + r };
  const sides = x < dot.x ? [left, right] : [right, left];
  const ends = y < dot.y ? [above, below] : [below, above];
  const isWide = Math.abs(x - dot.x) > Math.abs(y - dot.y);
  const places = isWide ? [sides[0], ...ends, sides[1]] : [ends[0], ...sides, ends[1]];
  const place =
    places.find(
      ({ left, top }) =>
        left >= frame.left && left + w <= frame.right && top >= BAR && top + h <= innerHeight,
    ) ?? ends[0];
  flag.style.left = `${place.left - frame.left}px`;
  flag.style.top = `${place.top - frame.top}px`;
}

const numberOf = (event) => event.target.closest?.("[data-num]");
const back = () => show(pinned?.dataset.num, pinned);

drawing.addEventListener("pointerover", (event) => {
  const number = numberOf(event);
  if (number && event.pointerType === "mouse") show(number.dataset.num, number);
});
drawing.addEventListener("pointerout", (event) => {
  if (numberOf(event) && event.pointerType === "mouse") back();
});
drawing.addEventListener("focusin", (event) => {
  const number = numberOf(event);
  if (number?.matches(":focus-visible")) show(number.dataset.num, (pinned = number));
});
drawing.addEventListener("focusout", () => {
  pinned = null;
  show();
});
drawing.addEventListener("click", (event) => {
  const number = numberOf(event);
  if (number) event.preventDefault();
  pinned = number === pinned ? null : (number ?? null);
  back();
});
// The numbers are somewhere else now, see `apart.js`.
drawing.addEventListener("settled", back);
addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  pinned = null;
  show();
});

items.forEach((item, index) => {
  item.addEventListener("pointerenter", () => show(index + 1));
  item.addEventListener("pointerleave", back);
});

// The bar names the section that is on the screen.
const links = [...document.querySelectorAll(".bar li a")];
const observer = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting } of entries) {
      const link = links.find(({ hash }) => hash === `#${target.id}`);
      if (isIntersecting) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
  },
  { rootMargin: "-40% 0px -60% 0px" },
);
for (const section of document.querySelectorAll("main > section")) observer.observe(section);

// The waitlist answers on the page. Without this file, the form opens the answer of the server.
const forms = [...document.querySelectorAll(".waitlist")];

function tell(form, message, isFailed = false) {
  const note = form.querySelector(".note");
  note.textContent = message;
  note.classList.toggle("failed", isFailed);
}

async function join(form) {
  const button = form.querySelector("button");
  const body = new URLSearchParams(new FormData(form));
  button.disabled = true;
  try {
    const { ok } = await fetch(form.action, { method: "POST", body });
    if (!ok) throw new Error("The waitlist did not accept the address.");
  } catch {
    button.disabled = false;
    tell(form, "That did not work, and you are not on the waitlist yet. Please try again in a moment.", true);
    return;
  }
  // The other form on the page is done as well.
  for (const done of forms) {
    for (const field of done.querySelectorAll("input, button")) field.disabled = true;
    done.querySelector("input").value = body.get("email");
    done.querySelector("button").textContent = "On the waitlist";
    tell(done, "Thank you. You will get an email when Fettle is ready to download.");
  }
}

for (const form of forms) {
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void join(form);
  });
}
