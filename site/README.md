# Marketing page

Kept apart from the app: nothing here is part of its build, tests or dependencies.

```sh
bun install              # once
bun site/serve.ts        # http://localhost:4600/
```

| Path | Purpose |
|---|---|
| `public/` | The page, in plain HTML, CSS and JavaScript. Only this folder gets published. |
| `drawing/` | Draws the window of the app and puts the drawings into the page: `bun site/drawing/build.mjs` |
| `demo/` | The real interface of the app for the browser, with made-up data instead of Rust. It imports `src` and changes nothing there. The screenshots come from it, at `/app/`. |
| `app/` | The built demo, not in Git. `serve.ts` builds it when it is missing. |

The form for the waitlist goes to `/waitlist` with the field `email`. `serve.ts` only pretends to accept it and saves nothing, so the page needs a real waitlist before it is published. It also needs an imprint and a privacy policy.

After a change to the app or the demo:

```sh
bunx tsc -p site/demo                                # says what the demo has to answer differently now
bunx vite build --config site/demo/vite.config.ts
bash site/demo/shots.sh                              # while serve.ts is running
```
