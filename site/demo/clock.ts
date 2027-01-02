// ?now=2026-12-28T16:04 starts the clock at that time, so that new screenshots only differ where the
// app does. This has to run before anything reads the time.
const start = new URLSearchParams(location.search).get("now");

if (start) {
  const Real = Date;
  const shift = new Real(start).getTime() - Real.now();
  window.Date = new Proxy(Real, {
    construct: (_, values: []) =>
      values.length > 0 ? new Real(...values) : new Real(Real.now() + shift),
    get: (_, name) => (name === "now" ? () => Real.now() + shift : Reflect.get(Real, name)),
  });
}
