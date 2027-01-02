// Packs a built Fettle for the Microsoft Store, which signs the package itself. Only on Windows:
//
//   bun scripts/pack-msix.js <fettle.exe> <Fettle.msix> [--dev]
//
// `--dev` makes a package that stays apart from the Fettle of the Store.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// From Partner Center: Product management, Product identity. The Store refuses anything else.
const STORE = {
  name: "SprotteDevelopment.Fettle",
  publisher: "CN=1645EB16-4D81-4222-AF3C-19AE6B5BCAB2",
  publisherName: "Sprotte Development",
};

const [program, output, mode] = process.argv.slice(2);
const isDev = mode === "--dev";
const repo = join(import.meta.dirname, "..");
const icons = join(repo, "src-tauri/icons");
const root = mkdtempSync(join(tmpdir(), "fettle-msix-"));
const folder = join(root, "package");
const assets = join(folder, "Assets");
mkdirSync(assets, { recursive: true });

copyFileSync(program, join(folder, "fettle.exe"));
for (const name of ["StoreLogo", "Square44x44Logo", "Square150x150Logo"]) {
  copyFileSync(join(icons, `${name}.png`), join(assets, `${name}.png`));
}
for (const { size, png } of iconSizes(readFileSync(join(icons, "icon.ico")))) {
  // Without "unplated", Windows puts the icon on a square of its own, in the light theme too.
  for (const form of ["", "_altform-unplated", "_altform-lightunplated"]) {
    writeFileSync(join(assets, `Square44x44Logo.targetsize-${size}${form}.png`), png);
  }
}

const values = {
  ...STORE,
  name: isDev ? `${STORE.name}.Dev` : STORE.name,
  title: isDev ? "Fettle Dev" : "Fettle",
  version: packageVersion(readFileSync(join(repo, "Cargo.toml"), "utf8")),
};
const manifest = readFileSync(join(repo, "src-tauri/msix/AppxManifest.xml"), "utf8");
writeFileSync(
  join(folder, "AppxManifest.xml"),
  manifest.replace(/\{(\w+)\}/g, (_, name) => values[name]),
);

// The index that leads from "Square44x44Logo.png" to the files for each size.
const config = join(root, "priconfig.xml");
sdk("makepri", "createconfig", "/cf", config, "/dq", "en-US");
sdk("makepri", "new", "/pr", folder, "/cf", config, "/of", join(folder, "resources.pri"));
sdk("makeappx", "pack", "/o", "/d", folder, "/p", output);
rmSync(root, { recursive: true });

/** The images in an .ico file. All of ours are PNG files. */
function iconSizes(ico) {
  return Array.from({ length: ico.readUInt16LE(4) }, (_, index) => {
    const entry = 6 + 16 * index;
    const start = ico.readUInt32LE(entry + 12);
    return {
      // One byte is not enough for 256.
      size: ico[entry] || 256,
      png: ico.subarray(start, start + ico.readUInt32LE(entry + 8)),
    };
  });
}

/** The Store accepts no version that starts with 0 and keeps the fourth number for itself. */
function packageVersion(cargo) {
  const [, major, rest] = /^version = "(\d+)\.(\d+\.\d+)"$/m.exec(cargo);
  return `${Number(major) + 1}.${rest}.0`;
}

/** Runs a program of the newest Windows SDK. */
function sdk(name, ...args) {
  const kits = join(process.env["ProgramFiles(x86)"], "Windows Kits/10/bin");
  const versions = readdirSync(kits).filter((version) => version.startsWith("10."));
  const newest = versions.toSorted((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1);
  execFileSync(join(kits, newest, "x64", `${name}.exe`), args, { stdio: "inherit" });
}
