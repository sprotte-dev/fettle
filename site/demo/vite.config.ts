// Builds the real interface of the app for the browser, with made-up data instead of Rust.
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const folder = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root: folder("."),
  // Works in any folder of any server.
  base: "./",
  plugins: [react()],
  build: {
    // Otherwise `light-dark()` is rewritten and only follows the system, not `?theme=`.
    target: "esnext",
    outDir: folder("../app"),
    emptyOutDir: true,
  },
});
