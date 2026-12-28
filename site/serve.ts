// Shows the pages in a browser: bun site/serve.ts [port]
const root = import.meta.dir;
const port = Number(Bun.argv[2] ?? 4600);

if (!(await Bun.file(`${root}/app/index.html`).exists())) {
  await Bun.$`bunx vite build --config ${root}/demo/vite.config.ts`.cwd(`${root}/..`);
}

Bun.serve({
  port,
  hostname: "localhost",
  async fetch(request) {
    let { pathname } = new URL(request.url);
    pathname = decodeURIComponent(pathname);
    if (pathname.endsWith("/")) pathname += "index.html";
    const file = Bun.file(root + pathname);
    if (await file.exists()) return new Response(file, { headers: { "cache-control": "no-store" } });
    // A folder needs the slash, or its relative addresses are wrong.
    if (await Bun.file(`${root}${pathname}/index.html`).exists()) {
      return Response.redirect(`${pathname}/`, 302);
    }
    return new Response("Not found", { status: 404 });
  },
});
console.log(`http://localhost:${port}/`);
