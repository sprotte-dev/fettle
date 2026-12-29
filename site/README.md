# Marketing page

Kept apart from the app: nothing here is part of its build, tests or dependencies.

```sh
bun install              # once
bun site/serve.ts        # http://localhost:4600/
```

| Path | Purpose |
|---|---|
| `ideas/` | One folder per idea, each a complete page. [BRIEFS.md](ideas/BRIEFS.md) says what they are about. |
| `demo/` | The real interface of the app for the browser, with made-up data instead of Rust. It imports `src` and changes nothing there. `?now=2026-12-28T16:04` sets its clock. |
| `app/` | The built demo, not in Git. `serve.ts` builds it when it is missing. |
| `shots/` | Screenshots of the demo in light and dark. `demo/shots.sh` takes them again. |

The manual sends the waitlist form to `/waitlist` with the field `email`. `serve.ts` only pretends to accept it and saves nothing, so the page needs a real waitlist before it is published.

After a change to the app or the demo:

```sh
bunx tsc -p site/demo                                # says what the demo has to answer differently now
bunx vite build --config site/demo/vite.config.ts
bash site/demo/shots.sh                              # while serve.ts is running
```
