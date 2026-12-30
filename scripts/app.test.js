import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "fettle scripts "));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function executable(path, command) {
  writeFileSync(path, `#!/bin/bash\n${command}\n`, { mode: 0o755 });
}

function run(cwd, command, args, env = {}) {
  return execFileSync(command, args, {
    cwd,
    env: { ...process.env, PATH: `${root}:${process.env.PATH}`, ...env },
    encoding: "utf8",
  }).trim();
}

test("worktree IDs distinguish identical and punctuation-equivalent folder names", () => {
  executable(join(root, "lsof"), "exit 1");
  executable(join(root, "bunx"), 'echo "$FETTLE_APP_ID"');
  function id(name, linked = true, args = []) {
    const cwd = join(root, name);
    mkdirSync(join(cwd, "scripts"), { recursive: true });
    if (linked) writeFileSync(join(cwd, ".git"), "");
    copyFileSync("scripts/run-app.sh", join(cwd, "scripts/run-app.sh"));
    return run(cwd, "bash", ["scripts/run-app.sh", ...args], { HOME: root })
      .split("\n")
      .at(-1);
  }
  expect(id("main", false)).toBe("dev.sprotte.fettle.dev");
  expect(id("a/bar")).toBe(id("a/bar"));
  expect(id("a/bar")).not.toBe(id("b/bar"));
  expect(id("b c")).not.toBe(id("b-c"));
  const old = "dev.sprotte.fettle.dev.b-c";
  const folder = join(root, "Library/Application Support", old);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "fettle.db"), "");
  expect(id("b c")).not.toBe(old);
  expect(id("b c", true, ["--recover-worktree"])).toBe(old);
});

test("measure runs the executable in Tauri's custom Cargo target directory", () => {
  mkdirSync(join(root, "scripts"));
  copyFileSync("scripts/release-dir.sh", join(root, "scripts/release-dir.sh"));
  copyFileSync("package.json", join(root, "package.json"));
  writeFileSync(join(root, "Cargo.toml"), "[workspace]\n");
  const release = join(root, "src-tauri", "custom target", "release");
  mkdirSync(release, { recursive: true });
  executable(join(root, "tauri"), 'test "$VITE_MEASURE" = 1');
  executable(join(release, "fettle"), "echo measured");
  expect(run(root, "bun", ["run", "measure"], { CARGO_TARGET_DIR: "custom target" })).toBe(
    "measured",
  );
});

test("the notes of a release are those of its version", () => {
  mkdirSync(join(root, "scripts"));
  copyFileSync("scripts/release-notes.sh", join(root, "scripts/release-notes.sh"));
  writeFileSync(
    join(root, "CHANGELOG.md"),
    "# News\n\n## 0.2.10\n\nTen\n\n## 0.2.1\n\nOne\n\n- More\n",
  );
  const notes = (version) => run(root, "bash", ["scripts/release-notes.sh", version]);
  expect(notes("0.2.1")).toBe("One\n\n- More");
  expect(notes("0.2.10")).toBe("Ten");
  expect(() => notes("0.2")).toThrow("says nothing about 0.2");
});
