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
    // Only for trying out the form: nothing is saved or sent. The published page needs a real one.
    if (pathname === "/waitlist" && request.method === "POST") {
      const email = String((await request.formData()).get("email") ?? "");
      return email.includes("@")
        ? new Response("Thank you. You get an email when Fettle can be downloaded.")
        : new Response("This is not an email address.", { status: 400 });
    }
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
