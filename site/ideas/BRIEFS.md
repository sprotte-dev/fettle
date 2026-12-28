# Four ideas for the Fettle page

Each idea starts from a different sentence about Fettle and has its own structure, type and tone. If two of them could swap a section without anyone noticing, one of them is wrong.

| | Keys | Manual | Fifty | Tunnel |
|---|---|---|---|---|
| Starts from | You only believe speed in your own hands | Good tools come with a good manual | 50 ms is a promise that can be measured | Work goes on without a connection |
| The page is | a lesson at the real app | an instruction booklet | a ruler from 0 to 50 ms | a train ride |
| You move by | pressing keys | turning to a spread | scrolling through time | scrolling through a landscape |
| Shows the app as | a live window, always in view | line drawings with part numbers, then the real thing | cropped details at their place on the ruler | a window in a carriage, which goes offline |
| Tone | a patient teacher, few words | dry, exact, a little funny | an engineer with evidence | a short story, second person |
| Color | the app's own neutrals, light and dark | one flat enamel green, white, black ink, a red for warnings | raw copper that turns to patina down the page | dusk, then black, then morning |
| Type | one friendly grotesque, very large keys | a mid-century grotesque in small sizes, set in columns | a condensed face for enormous numbers | a text serif with real italics |

## Keys

The first screen has the live app, big, and one short instruction next to it: press J. When you do, the app moves and the lesson goes on: open an issue, change its status, find something with Cmd+K, move a card on a board, take the connection away. Around seven steps, each a real task that shows one reason for Fettle. No scrolling is needed to get through the lesson. Below it comes only what a lesson cannot show: what it does with your data, what works today, who made it, how to get it.

- The one bold thing: the keycap that asks to be pressed, large and physical, next to an app that really reacts.
- The lesson notices what happened in the app, whether by key or mouse, instead of only listening for a key. It can be skipped, repeated and left at any point.
- On a phone there is no keyboard: the same steps become taps on large on-screen keys.
- Light and dark, following the system.
- Not: a hero with a headline and two buttons above a screenshot.

## Manual

Fettle comes with a manual like a well-made kettle of 1965. The page is that booklet: a cover, the parts, before first use, daily use, care, faults and remedies, technical data. Every heading is one a kettle manual has, and every sentence under it is true about the app.

- The one bold thing: a large line drawing of the app's window taken apart, with numbered parts and a list that names them. The numbers mean something, and pointing at one shows the other. The drawing is SVG made by hand, with one line weight system.
- "Faults and remedies" is a real table: no connection, someone else changed the same field, Jira refuses a change, the answer got lost.
- "Technical data" has the measured times and what it is built with, set like the table on the last page of a manual.
- Printed look without fake paper, wrinkles, stains or noise. Flat color, exact registration, a strict grid. Light only.
- Not: warm cream with a serif, and not a newspaper. The enamel green is the paper of the cover.

## Fifty

The page is a ruler. Its left edge counts from 0 to 50 ms while you scroll, and everything Fettle does stands where it was measured: 11 ms the selection moves, 14 a board opens, 31 a status changes, 41 the search opens. At 50 the ruler ends, and so does the promise. After it comes, on a normal page, how that works: the UI reads the Mac and never waits for Jira.

- The one bold thing: scale. A millisecond is about as tall as a hand, the numbers fill the screen, and the ground turns from raw copper into patina as time passes.
- Several actions share 14 ms. That crowd is honest and part of the design: show it as a crowd.
- The empty stretches are part of it too. They say how much room is left. Keep each one worth scrolling through, and shorten the scale if it gets boring.
- Say how it was measured: optimized app, 10,000 made-up issues, 30 times each, Apple M5 Pro, 144 Hz screen, one frame every 14 ms or less, the time of a real key press not included. Medians from README.md, the slowest value where it matters.
- No comparison with Jira or anything else. Nobody measured that.
- Not: a stats row, a bar chart in a card, a dark page with a bright green.

## Tunnel

You sit on a train with a sprint to finish. The page is the window of the carriage. You change a status at the platform, then comes the tunnel. The page goes dark, the connection is gone, and Fettle goes on working. You move a card, write a comment, and the corner of the app counts what is waiting. Then light: the changes go out, one of them meets a change by a colleague, and Fettle shows both instead of choosing.

- The one bold thing: the ride. A landscape in flat layers passes behind the app while you scroll, and the tunnel swallows the whole page, text included.
- The app is the live demo and really goes offline: `setOffline`, `setStatus`, `addConflict`.
- After the arrival, a calm end: what else works today, how it is built, what it does not do yet.
- With reduced motion, or without JavaScript, it is an illustrated story that reads well from top to bottom.
- The colors change with the ride, so there is no separate dark mode.
- Not: a slide deck of pinned sections with one sentence each. It is a story with paragraphs.

## For all

**Audience:** people who use Jira every day and type fast, developers, and people who might hire Tony. **Job:** make them want to use it, and show that it is well made.

**Main button: "Try it in your browser"**, which opens the real interface with made-up data (`../../app/`). It is the only thing that visitors can do today, so nothing else is offered: no download, waiting list, price, email or link to the code. Say plainly once that Fettle cannot be downloaded yet. Tony decides about this button.

**True and complete:** only what is in the README on `main`. Rich text editing with mentions is not finished: leave it out. No comparison with Jira's speed. No testimonials, users, logos or invented numbers. "Fettle is an independent project and is not affiliated with Atlassian. Jira is a trademark of Atlassian." has to be on the page. Do not use logos of Atlassian or Jira, or the icon in `src-tauri/icons`, which is only Tauri's default. The name is set in type.
