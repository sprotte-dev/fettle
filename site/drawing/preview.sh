#!/bin/bash
# Takes the picture that Slack and others show next to a link: the cover, with only what stays readable when small.
# Needs agent-browser and `bun site/serve.ts`.
set -euo pipefail
file="$(cd "$(dirname "$0")/../public" && pwd)/preview.png"
browser() { agent-browser --session fettle-preview "$@" >/dev/null; }
trap 'browser close' EXIT
browser set viewport 1200 630 1
browser open "${1:-http://localhost:4600}/"
browser eval 'document.head.insertAdjacentHTML("beforeend", `<style>
  .lead, .action, .note, .contents { display: none; }
  .cover { display: block; height: 630px; min-height: 0; padding: 52px 56px; }
  .cover-text h1 { display: flex; flex-direction: column; justify-content: space-between; height: 526px; }
  .name { font-size: 190px; }
  .what { max-width: 7.3em; margin: 0; font-size: 46px; line-height: 1.1; text-wrap: wrap; }
  .cover-art { position: absolute; top: 160px; left: 500px; width: 860px; }
</style>`);
const what = document.querySelector(".what");
what.textContent = what.textContent.replace("Jira Cloud", "Jira\u00a0Cloud");'
browser wait 700
browser screenshot "$file"
