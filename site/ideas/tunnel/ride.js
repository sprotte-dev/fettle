// Moves the landscape while the page scrolls, and tells the app in the window what happens in the story.
// Without this file, or with reduced motion, the page is an illustrated story.
const root = document.documentElement;

if (root.classList.contains("moving")) {
  const all = (selector) => [...document.querySelectorAll(selector)];
  const one = (selector) => document.querySelector(selector);
  const clamp = (value) => Math.min(Math.max(value, 0), 1);
  const sleep = (time) => new Promise((resolve) => setTimeout(resolve, time));

  const ride = one(".ride");
  const bar = one(".bar");
  const glass = one(".before .glass");
  const laptop = one(".laptop");
  const screen = one(".screen");
  const hint = one(".hint");
  const bay = one(".before .light.morning");
  const frames = one(".frames");
  const glare = one(".glare");
  const train = one(".train");
  const sweeps = { in: one(".sweep.in"), out: one(".sweep.out") };
  const parts = all("[data-move]").map((element) => ({
    element,
    move: element.dataset.move,
    isMorning: element.closest(".morning") !== null,
  }));
  /** Before the last one, the line goes through the tunnel. */
  const stops = ["to-do", "in-progress", "in-review", "done"];
  const isLive = matchMedia("(min-width: 760px)");

  /* Where things are. Only changes with the size of the window. */

  let place;

  function getSize() {
    const { bottom } = glass.getBoundingClientRect();
    const box = one(".wide.line").getBoundingClientRect();
    return { lift: bottom - box.bottom, land: box.height };
  }

  function measure() {
    const top = (element) => element.getBoundingClientRect().top + scrollY;
    const height = innerHeight;
    const entry = top(one("#gate-in"));
    const exit = top(one("#gate-out"));
    const { lift, land } = getSize();
    /** How much of the window is sky. The text comes out of the landscape below it. */
    const sky = 1 - (lift + land) / height;
    // The peak stands beside the headline, never in front of it.
    const range = one(".big").clientWidth;
    const besideTitle = (one("h1").getBoundingClientRect().right + 0.08 * range - innerWidth) / range + 0.406;
    // On a phone, the mountain reaches the text at once.
    const early = isLive.matches ? 0.3 : 0.12;
    place = {
      height,
      lift,
      peak: innerWidth > height ? Math.max(besideTitle, 0.19) : 0.19,
      width: glass.clientWidth,
      // The mountain begins to pass, and has covered everything.
      in: [entry - (sky + early) * height, entry - (sky + early - 0.62) * height],
      out: [exit - 0.35 * height, exit + 0.2 * height],
      end: top(ride) + ride.offsetHeight - height,
      stops: stops.map((id) => top(document.getElementById(id)) - 0.4 * height),
      steps: all("[data-step]").map((element) => ({
        at: top(element) - sky * height,
        step: Number(element.dataset.step),
      })),
      sweeps: { in: sweeps.in.firstElementChild.clientWidth, out: sweeps.out.firstElementChild.clientWidth },
      parts: parts.map(({ element }) => element.getBoundingClientRect().width),
    };
    frames.style.setProperty("--scale", frames.clientWidth / 1010);
  }

  /* The ride */

  const moves = {
    set: (way) => `translateY(${way * 0.34 * place.height}px)`,
    rise: (way) => `translateY(${(1 - way) * 0.24 * place.height}px)`,
    clouds: (way, width) => `translateX(${-way * 0.1 * width}px)`,
    far: (way, width) => `translateX(${(place.peak - way * (place.peak - 0.02)) * width}px)`,
    mid: (way, width) => `translateX(${-way * (width - place.width)}px)`,
    near: (way, width) => `translateX(${-way * (width - place.width)}px)`,
    wall: (_, __, at) => `translateX(${-((at * 1.6) % 520)}px)`,
  };

  function draw(at) {
    const { in: entry, out: exit, end } = place;
    const goneIn = clamp((at - entry[0]) / (entry[1] - entry[0]));
    const goneOut = clamp((at - exit[0]) / (exit[1] - exit[0]));
    const light = goneIn < 1 ? "evening" : goneOut < 1 ? "tunnel" : "morning";
    ride.dataset.light = light;

    const evening = clamp(at / entry[1]);
    const morning = clamp((at - exit[1]) / (end - 0.42 * place.height - exit[1]));
    parts.forEach(({ element, move, isMorning }, index) => {
      element.style.transform = moves[move](isMorning ? morning : evening, place.parts[index], at);
    });

    for (const [name, gone] of [["in", goneIn], ["out", goneOut]]) {
      const isPassing = gone > 0 && gone < 1;
      sweeps[name].style.visibility = isPassing ? "visible" : "hidden";
      sweeps[name].style.transform = `translateX(${-gone * (place.width + place.sweeps[name])}px)`;
    }
    glare.style.opacity = light === "morning" ? 1 - clamp((at - exit[1]) / (0.4 * place.height)) : 0;

    // The frame of the window gets dark with the edge of the tunnel.
    const dark = clamp(goneIn * 2.4 - 1.2) * (1 - clamp(goneOut * 2));
    root.style.setProperty("--dark", dark.toFixed(3));

    // At the end the train stands still, and the laptop closes.
    const lid = clamp((at - end) / (0.36 * place.height) + 1);
    screen.style.transform = lid ? `scaleY(${(1 - lid * lid).toFixed(4)})` : "";
    screen.style.visibility = lid < 1 ? "" : "hidden";
    // Without the laptop, the landscape does not have to look over it any more.
    bay.style.transform = `translateY(${lid * place.lift}px)`;
    hint.style.opacity = 1 - clamp(lid * 3);
    bar.classList.toggle("away", at > 0.55 * place.height);

    const next = place.stops.findIndex((stop) => at < stop);
    const from = next < 0 ? stops.length - 1 : Math.max(next - 1, 0);
    const start = place.stops[from];
    const part = next <= 0 ? 0 : (at - start) / (place.stops[next] - start);
    train.style.transform = `translateX(${((from + part) / (stops.length - 1)) * 100}%)`;

    tell(at, goneIn > 0.62 && goneOut < 0.42);
  }

  let shown = scrollY;
  let last = 0;
  let isMoving = false;

  /** A train is heavy: it follows the page a moment later. */
  function roll(now) {
    const left = scrollY - shown;
    shown = Math.abs(left) < 0.5 ? scrollY : shown + left * (1 - Math.exp(-Math.min(now - last, 50) / 70));
    last = now;
    draw(shown);
    if (shown === scrollY) isMoving = false;
    else requestAnimationFrame(roll);
  }

  function start() {
    if (isMoving) return;
    isMoving = true;
    last = performance.now();
    requestAnimationFrame(roll);
  }

  /* The app in the window */

  const CONNECTED_AGAIN = 7;
  let app;
  let done = -1;
  let wanted = 0;
  let isDark = false;
  let isBusy = false;

  const fettle = () => app.contentWindow.fettle;
  const page = () => app.contentDocument;
  const button = (text) => [...page().querySelectorAll("button")].find((item) => item.textContent.trim() === text);

  async function isSent() {
    // The bottom line needs a moment before it counts the last change.
    await sleep(120);
    while (page().querySelector(".sync").textContent.includes("waiting")) await sleep(50);
  }

  async function comment(text) {
    if (!page().querySelector(".issue-panel")) await fettle().open("SHOP-142");
    let field;
    while (!(field = page().querySelector("textarea[aria-label='Add a comment']")) || field.readOnly) await sleep(20);
    const { set } = Object.getOwnPropertyDescriptor(app.contentWindow.HTMLTextAreaElement.prototype, "value");
    set.call(field, text);
    field.dispatchEvent(new app.contentWindow.Event("input", { bubbles: true }));
    await sleep(30);
    field.form.querySelector("button").click();
    await sleep(80);
    const issue = field.closest(".issue");
    if (issue) issue.scrollTop = issue.scrollHeight;
  }

  function closeIssue() {
    if (page().querySelector(".issue-panel")) fettle().press("Escape");
  }

  /** What happens in the story, in this order. The numbers are those in the text. */
  const events = [
    () => {},
    () => fettle().setStatus("SHOP-139", "progress"),
    () => fettle().open("SHOP-142"),
    async () => {
      await isSent();
      fettle().setOffline(true);
    },
    () => comment("The draft has a field for the note now. Tested with a declined card."),
    () => {
      closeIssue();
      fettle().setStatus("SHOP-158", "done");
    },
    () => fettle().setStatus("SHOP-142", "done"),
    async () => {
      fettle().setOffline(false);
      await isSent();
    },
    () => fettle().addConflict("SHOP-142"),
    () => button("Dismiss")?.click(),
  ];

  /** A fresh app that has already lived through the story up to `step`. It appears when it is ready. */
  async function restart(step) {
    const theme = isDark ? "dark" : "light";
    app = document.createElement("iframe");
    app.title = "Fettle with made-up data";
    app.inert = true;
    app.src = `../../app/?theme=${theme}&list=Shop%20sprint`;
    const loaded = new Promise((resolve) => (app.onload = resolve));
    frames.append(app);
    await loaded;
    await fettle().ready;
    fettle().press("b", { metaKey: true });
    for (let next = 1; next <= step; next++) {
      // After the tunnel it does not matter any more that the changes had to wait.
      if (step >= CONNECTED_AGAIN && next === 3) continue;
      await events[next]();
    }
    await sleep(60);
    paint();
    app.classList.add("shown");
    leave();
    for (const frame of [...frames.children]) if (frame !== app) frame.remove();
    done = step;
  }

  function paint() {
    laptop.dataset.app = isDark ? "dark" : "light";
    if (page()?.documentElement) page().documentElement.style.colorScheme = isDark ? "dark" : "light";
  }

  /** Follows the story, one event after the other. Going back means starting again. */
  async function follow() {
    if (isBusy || !isLive.matches) return;
    isBusy = true;
    while (done !== wanted) {
      const step = wanted > done && done >= 0 ? done + 1 : wanted;
      const isNew = done < 0 || wanted < done;
      const work = isNew ? restart(step) : Promise.resolve().then(() => events[step]());
      // Whoever uses the app may have changed it so much that an event is not possible.
      const result = await Promise.race([work.then(() => "ok", () => "failed"), sleep(6000).then(() => "late")]);
      if (result === "ok") done = step;
      else if (isNew) break;
      else done = Infinity;
    }
    isBusy = false;
  }

  function tell(at, dark) {
    if (!isLive.matches) return;
    let step = 0;
    for (const item of place.steps) if (at >= item.at) step = item.step;
    // The tunnel itself takes the connection away and gives it back.
    if (at < place.out[0] + 0.42 * (place.out[1] - place.out[0])) step = Math.min(step, CONNECTED_AGAIN - 1);
    else step = Math.max(step, CONNECTED_AGAIN);
    if (dark) step = Math.max(step, 3);
    else if (step < CONNECTED_AGAIN) step = Math.min(step, 2);
    if (dark !== isDark) {
      isDark = dark;
      if (app) paint();
      else laptop.dataset.app = dark ? "dark" : "light";
    }
    wanted = step;
    void follow();
  }

  /* Until somebody clicks it, the app lets the page scroll and keyboards pass. */

  const use = one(".use");

  use.addEventListener("click", (event) => {
    if (!app?.classList.contains("shown")) return;
    app.inert = false;
    laptop.classList.add("used");
    app.contentWindow.focus();
    if (event.detail === 0) return;
    // The click was meant for what is below.
    const box = app.getBoundingClientRect();
    const scale = box.width / 1010;
    const x = (event.clientX - box.left) / scale;
    const y = (event.clientY - box.top) / scale;
    page().elementFromPoint(x, y)?.click();
  });

  function leave() {
    laptop.classList.remove("used");
    if (app) app.inert = true;
  }

  laptop.addEventListener("pointerleave", (event) => {
    if (event.pointerType === "mouse") leave();
  });
  addEventListener("focus", leave);

  function resize() {
    measure();
    shown = scrollY;
    draw(shown);
  }

  addEventListener("scroll", start, { passive: true });
  addEventListener("resize", resize);
  document.fonts.ready.then(resize);
  resize();
}
