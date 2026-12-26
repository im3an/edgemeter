# Architecture

Electron 45, plain ES modules, no framework, no build step for the app and no runtime npm packages. The preload scripts are CommonJS (`.cjs`). The target is macOS on arm64 and x64; development
and tests also run on Linux.

```
src/
  main/          main process: windows, menu bar, shortcuts, secrets, settings file, wiring
  data/          reads usage, applies prices and rates, builds the snapshot, history and insights
    providers/   one file per source
  sessions/      what the coding sessions are doing right now
  permissions/   hooks and socket for permission requests, permission rules
  projects/      usage and sessions grouped by folder
  mcp/           overview of MCP servers, and EdgeMeter as one
  higgsfield/    sign-in, credits, jobs and finished files
  shared/        settings and themes, used by both sides; no Node imports
  renderer/      the interface
    surfaces/    what is on screen: sidebar, notch, floating ring, and the host that switches between them
    panels/      what opens inside a surface: settings, insights, requests, projects, ...
    parts/       pieces they share: icons, the orb, activity marks, pictures, gestures
    motion/      outlines and physics: springs, the silhouette, tearing a ring off
    mock/        a stand-in for Electron with sample data, for the preview, the website and tests
preview/         the interface as one web page
site/            the website
scripts/         packaging, icon, prices, screenshots
test/            one folder per area; test/shell/e2e.test.mjs drives the real app
```

## How data flows

1. `src/data/engine.js` asks each provider for usage, applies prices (`prices.js`) and exchange rates (`fx.js`) and returns one **snapshot**: a list of items with amounts, limits, history
   and status, already in the currency of the user.
2. `src/main/main.js` sends the snapshot to the page through `window.edge`, the only bridge between the two sides (`src/main/preload.cjs`). Everything that comes back
   from the page is checked in `src/main/validate.js`.
3. `src/renderer/surfaces/host.js` hands it to the sidebar or the notch. Each of them draws one continuous outline (`motion/shape.js`, `motion/notch-shape.js`) that springs move.

Adding a provider means one file in `src/data/providers/`, a preset in `src/shared/defaults.js` and an icon in `src/renderer/parts/icons.js`.

## Rules the code keeps

- **No invented numbers.** Unknown is shown as unknown. Amounts from tokens are marked as estimates.
- **Permission requests:** EdgeMeter never answers by itself. If anything fails or is unclear, the tool asks in the terminal as if EdgeMeter were not there. The complete request is on screen, and
  characters that could mislead are made visible. A rule for "Always allow" holds one exact, harmless command, never a wildcard.
- **Files of other programs** are changed only after a click, with a copy saved first, and only in the one entry that is needed.
- **The page is a sandbox:** `edge://app/`, a strict content security policy, no Node, no remote content. Text from outside is set as text, never as markup.
- **Prompts and paths** are not logged, not kept in the history and not sent anywhere.
- **Calm by default:** animations stop when nothing moves, and *Reduce motion* is respected.

## The orb

`parts/orb.js` runs it, `parts/orb-look.js` is the shader. One WebGL surface draws all orbs, and only while their state moves and they can be seen. Without WebGL it is a plain shaded ball.

```js
createOrb({ size, color, key, seed, state }) // -> canvas; state: loading, working, waiting, done, error, idle
```

## Packaging

`scripts/package.mjs` takes the official Electron build, checks its SHA-256 against two sources, adds `src/`, and signs the app ad hoc. `scripts/package-verify.mjs` then recomputes every hash
of the signature and checks that every import is in the app.
