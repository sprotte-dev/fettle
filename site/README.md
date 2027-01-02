# Marketing page

The page is at https://fettle.sprotte.dev, and a demo of the app is at https://fettle.sprotte.dev/demo/. Railway builds the page with [Astro](https://docs.astro.build) and the demo with Vite, and publishes both after every merge into `main` that changes this folder or the interface of the app. The result is static: no server, no start command and no adapter, because Railway bills a container but not a static site.

Railway builds from the root of the repository, because the demo needs `src`. `railpack.json` there has the commands. Without it, Railway would find `Cargo.toml` and build the Rust code. `Staticfile` tells Railway to answer unknown addresses with an error, not with the home page. Everything else is in the settings of the service: the root folder `/`, and the paths whose changes publish the website.

The page is kept apart from the app. Astro has its own `package.json` and `bun.lock` in this folder. `bun run lint` and `bun run format` in the root of the repository cover both. For `.astro` files, `oxfmt` needs `@astrojs/compiler-rs`, which is why that package is in the root.

```sh
bun install                                     # once, in the root and in site
bun run --cwd site dev                          # the page, updated while you edit
bun run --cwd site check                        # types, also in .astro files
bun site/serve.ts                               # http://localhost:4600/, as published, with the demo at /demo/
```

`serve.ts` builds the page and the demo once when it starts. Start it again after a change.

Between a word and a tag, a line break is not a space, as in React. Write `{" "}` where the line ends. `oxfmt` does that by itself when it breaks a line.

| Path | Purpose |
|---|---|
| `src/` | The page: `pages`, their `layouts` and `components`, the styles, and in `scripts` what runs in the browser. |
| `src/drawing/` | Draws the window of the app. The components with "Drawing" in their name put it into the page. |
| `drawing/preview.sh` | Takes the picture that shows up next to a shared link. Run it after a change to the cover, while `serve.ts` is running. |
| `public/` | Files that are published as they are: fonts, pictures and icons. |
| `demo/` | The real interface of the app for the browser, with made-up data instead of Rust. It imports `src` of the app and changes nothing there. Visitors can try it, and the screenshots come from it. |

The privacy policy in `src/pages/privacy.astro` describes hosting on Railway, without Cloudflare's proxy in front of it and without cookies or analytics. It also describes what the app saves on the computer, its daily request to GitHub on the Mac, and the Microsoft Store. Change it together with any of that. As soon as Fettle has a certificate from Apple, the main button of the page should download it.

## The demo

- It keeps everything in memory. Nothing is saved in the browser or sent, and a policy in `index.html` blocks every request to another server. The privacy policy relies on that. The only way out is the button "Open GitHub" for reporting a problem, which opens a new tab.
- It has no login, and nobody must be able to enter a real one there. The commands for it fail in `backend.ts`.
- Every command of the app needs an answer in `backend.ts`. A test in `src/commands.test.ts` says which one is missing. What a browser cannot do says so in one sentence.
- Visitors see the keys of their own system. Browsers keep a few keys for themselves, see `keys.ts`.
- With `?screenshot` in the address, it looks like the app on a Mac, whatever system the browser runs on.

The pictures in the README of the repository come from the demo as well. They are in `docs/screenshots`.

After a change to the app or the demo:

```sh
bunx tsc -p site/demo                                # says what the demo has to answer differently now
bun site/serve.ts                                    # builds it
bash site/demo/shots.sh                              # takes new screenshots, while serve.ts is running
```

The page shows only a part of `offline.png` and `conflict.png`. Look at Figs. 8 and 9 in a wide and a narrow window afterwards, and adjust `.crop-offline` and `.crop-conflict` in `src/style.css` if a text has moved.
