// Shows the page in a browser: bun site/serve.ts [port]
// The demo, from which the screenshots come, is at /app/.
const root = import.meta.dir;
const port = Number(Bun.argv[2] ?? 4600);

if (!(await Bun.file(`${root}/app/index.html`).exists())) {
  await Bun.$`bunx vite build --config ${root}/demo/vite.config.ts`.cwd(`${root}/..`);
}

Bun.serve({
  port,
  hostname: "localhost",
  async fetch({ url }) {
    let { pathname } = new URL(url);
    pathname = decodeURIComponent(pathname);
    if (pathname.endsWith("/")) pathname += "index.html";
    const file = Bun.file(root + (pathname.startsWith("/app/") ? pathname : `/public${pathname}`));
    if (await file.exists())
      return new Response(file, { headers: { "cache-control": "no-store" } });
    return new Response("Not found", { status: 404 });
  },
});
console.log(`http://localhost:${port}/`);
