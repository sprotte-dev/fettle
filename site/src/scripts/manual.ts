// Joins the numbers in the drawing with the list of parts. Without this file, a number is a link to its entry.
const drawing = document.getElementById("drawing")!;
const items = [...document.querySelectorAll<HTMLElement>(".part-list li")];
const flag = document.createElement("div");
flag.className = "flag";
flag.hidden = true;
drawing.append(flag);

/** The bar above the pages covers this much of the screen. */
const BAR = 56;
/** The number that was clicked or has the focus. */
let pinned: SVGElement | null = null;

const piecesOf = (id: number) =>
  drawing.querySelectorAll(`[data-part="${id}"], [data-sub="${id}"], [data-num="${id}"]`);

/** Marks a part everywhere. With a number, its description appears next to that number. */
function show(id?: number, number?: SVGElement) {
  for (const marked of document.querySelectorAll(".parts .on")) marked.classList.remove("on");
  flag.hidden = true;
  if (!id) return;
  const item = items[id - 1];
  item.classList.add("on");
  for (const piece of piecesOf(id)) piece.classList.add("on");
  if (number) describe(item, number);
}

/** Puts the description next to the number, on the side that its line does not come from. */
function describe(item: HTMLElement, number: SVGElement) {
  flag.replaceChildren(...[...item.childNodes].map((node) => node.cloneNode(true)));
  flag.hidden = false;
  const frame = drawing.getBoundingClientRect();
  const middle = (element: Element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2, r: width / 2 + 9 };
  };
  const { x, y, r } = middle(number.querySelector(".num")!);
  const dot = middle(
    number.closest("svg")!.querySelector(`.dot[data-lead="${number.dataset.num}"]`)!,
  );
  const { offsetWidth: w, offsetHeight: h } = flag;

  const within = (value: number, min: number, max: number) => Math.max(min, Math.min(value, max));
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

const numberOf = (event: Event) => (event.target as Element).closest<SVGElement>("[data-num]");
const showNumber = (number: SVGElement) => show(Number(number.dataset.num), number);
const back = () => (pinned ? showNumber(pinned) : show());

drawing.addEventListener("pointerover", (event) => {
  const number = numberOf(event);
  if (number && event.pointerType === "mouse") showNumber(number);
});
drawing.addEventListener("pointerout", (event) => {
  if (numberOf(event) && event.pointerType === "mouse") back();
});
drawing.addEventListener("focusin", (event) => {
  const number = numberOf(event);
  if (number?.matches(":focus-visible")) showNumber((pinned = number));
});
drawing.addEventListener("focusout", () => {
  pinned = null;
  show();
});
drawing.addEventListener("click", (event) => {
  const number = numberOf(event);
  if (number) event.preventDefault();
  pinned = number === pinned ? null : number;
  back();
});
// The numbers are somewhere else now, see `apart.ts`.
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
const links = [...document.querySelectorAll<HTMLAnchorElement>(".bar li a")];
const observer = new IntersectionObserver(
  (entries) => {
    for (const { target, isIntersecting } of entries) {
      const link = links.find(({ hash }) => hash === `#${target.id}`)!;
      if (isIntersecting) link.setAttribute("aria-current", "true");
      else link.removeAttribute("aria-current");
    }
  },
  { rootMargin: "-40% 0px -60% 0px" },
);
for (const section of document.querySelectorAll("main > section")) observer.observe(section);

// The page is written for the Mac. The app decides in the same way which keys it shows.
if (navigator.userAgent.includes("Windows")) {
  for (const key of document.querySelectorAll("kbd")) {
    key.textContent = key.textContent.replace("Cmd", "Ctrl");
  }
}
