import { defineConfig } from "astro/config";

export default defineConfig({
  site: "https://fettle.sprotte.dev",
  // The addresses end in .html, as in `/imprint.html`.
  build: { format: "file" },
  devToolbar: { enabled: false },
});
