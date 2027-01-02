// Builds the page with the demo and shows both in a browser, as Railway would: bun site/serve.ts [port]
const dist = `${import.meta.dir}/dist`;
const port = Number(Bun.argv[2] ?? 4600);

await Bun.$`bun run build:site`.cwd(`${import.meta.dir}/..`).quiet();

Bun.serve({
  port,
  hostname: "localhost",
  async fetch({ url }) {
    let { pathname } = new URL(url);
    pathname = decodeURIComponent(pathname);
    if (pathname.endsWith("/")) pathname += "index.html";
    const file = Bun.file(dist + pathname);
    if (await file.exists())
      return new Response(file, { headers: { "cache-control": "no-store" } });
    return new Response("Not found", { status: 404 });
  },
});
console.log(`http://localhost:${port}/`);
