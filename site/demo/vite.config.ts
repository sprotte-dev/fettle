// Builds the real interface of the app for the browser, with made-up data instead of Rust, into the
// page. That one has to be built first.
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const folder = (path: string) => fileURLToPath(new URL(path, import.meta.url));

const cargo = readFileSync(folder("../../Cargo.toml"), "utf8");
const version = /^version = "(.+)"/m.exec(cargo)?.[1];
if (!version) throw new Error("Cargo.toml has the version in another way now.");

/** Nobody in the demo has a picture, so everyone keeps their initials. */
const initials: Plugin = {
  name: "initials",
  enforce: "pre",
  transform(code, id) {
    if (!id.endsWith("/src/backend.ts")) return;
    const picture = "fileUrl({ account, person: personId })";
    if (!code.includes(picture))
      this.error("The app asks for the pictures of people in another way now.");
    return code.replace(picture, "`data:,${personId}`");
  },
};

export default defineConfig({
  root: folder("."),
  base: "/demo/",
  define: { VERSION: JSON.stringify(version) },
  plugins: [initials, react()],
  build: {
    // Otherwise `light-dark()` is rewritten and only follows the system, not `?theme=`.
    target: "esnext",
    outDir: folder("../dist/demo"),
    emptyOutDir: true,
  },
});
