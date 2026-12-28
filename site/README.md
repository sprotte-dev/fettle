# Marketing page

Kept apart from the app: nothing here is part of its build, tests or dependencies.

```sh
bun install              # once
bun site/serve.ts        # http://localhost:4600/
```

| Path | Purpose |
|---|---|
| `ideas/` | One folder per idea, each a complete page. [BRIEFS.md](ideas/BRIEFS.md) says what they are about. |
| `demo/` | The real interface of the app for the browser, with made-up data instead of Rust. It imports `src` and changes nothing there. |
| `app/` | The built demo, not in Git. `serve.ts` builds it when it is missing. |
| `shots/` | Screenshots of the demo in light and dark. `demo/shots.sh` takes them again. |

After a change to the app or the demo: `bunx vite build --config site/demo/vite.config.ts`
