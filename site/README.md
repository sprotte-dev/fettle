# Marketing page

The page is at https://fettle.sprotte.dev. Railway publishes `public/` after every merge into `main` that changes it.

Kept apart from the app: nothing here is part of its build, tests or dependencies. Only `bun run lint` and `bun run format` cover both. The drawings in `public/index.html` are generated, so a comment in front of each keeps `oxfmt` away from them.

```sh
bun install              # once
bun site/serve.ts        # http://localhost:4600/
```

| Path | Purpose |
|---|---|
| `public/` | The page, in plain HTML, CSS and JavaScript. Only this folder gets published. |
| `drawing/` | Draws the window of the app and puts the drawings into the page: `bun site/drawing/build.mjs`. After a change to the cover, `bash site/drawing/preview.sh` takes the picture that shows up next to a shared link. |
| `demo/` | The real interface of the app for the browser, with made-up data instead of Rust. It imports `src` and changes nothing there. The screenshots come from it, at `/app/`. |
| `app/` | The built demo, not in Git. `serve.ts` builds it when it is missing. |

The privacy policy in `public/privacy.html` describes hosting on Railway, without Cloudflare's proxy in front of it and without cookies or analytics, and the app's daily request to GitHub. Change it together with any of that. As soon as Fettle has a certificate from Apple, the main button of the page should download it.

The pictures in the README of the repository come from the demo as well. They are in `docs/screenshots`.

After a change to the app or the demo:

```sh
bunx tsc -p site/demo                                # says what the demo has to answer differently now
bunx vite build --config site/demo/vite.config.ts
bash site/demo/shots.sh                              # while serve.ts is running
```

The page shows only a part of `offline.png` and `conflict.png`. Look at Figs. 8 and 9 in a wide and a narrow window afterwards, and adjust `.crop-offline` and `.crop-conflict` in `style.css` if a text has moved.
