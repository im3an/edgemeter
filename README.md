<div align="center">

<img src="assets/icon.svg" width="104" alt="">

# EdgeMeter

### See what is left of your Claude Code, Codex and Gemini CLI budget, on the edge of your Mac's screen

**[Download for Mac](https://im3an.github.io/edgemeter/#download)** · [Try it in your browser](https://im3an.github.io/edgemeter/) · [How to install](#install) · [Guide](docs/guide.md)

[![Tests](https://github.com/im3an/edgemeter/actions/workflows/test.yml/badge.svg)](https://github.com/im3an/edgemeter/actions/workflows/test.yml)
[![Downloads](https://img.shields.io/github/downloads/im3an/edgemeter/total?color=4ff0b7&label=downloads)](https://github.com/im3an/edgemeter/releases)
[![Version](https://img.shields.io/github/v/release/im3an/edgemeter?include_prereleases&color=8ab4ff&label=version)](CHANGELOG.md)
[![macOS 13 or later](https://img.shields.io/badge/macOS-13%20or%20later-lightgrey)](#install)
[![MIT licence](https://img.shields.io/badge/licence-MIT-lightgrey)](LICENSE)

<a href="https://im3an.github.io/edgemeter/">
<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/images/hero.jpg">
  <img src="docs/images/tour.webp" width="860" alt="A tour of EdgeMeter: rings at the right edge of the screen, a permission request, the project board, a heatmap and the colour themes.">
</picture>
</a>

</div>

You find out that a plan limit is used up when the session stops. You find out that Claude Code has been waiting for a yes when you come back from another window.

EdgeMeter shows both at the edge of your screen. Most of the time it is a small black bump. Move the pointer to it and a rail flows out, with one ring for each of your AI tools.

- **What is left:** money, tokens or plan limits, and a forecast when a limit would run out early
- **Who needs you:** a notification when a session waits, and permission requests you can answer right there
- **What each project is doing:** working, waiting or finished, and what it cost
- **Private:** it reads the logs your tools already write on your Mac. No account, no telemetry.

Free and open source.

> **This is a beta.** Automated tests check every version, but it has not run on many different Macs yet. [Tell us](https://github.com/im3an/edgemeter/issues) what you find.
> If EdgeMeter is useful to you, a star helps others find it.

## What it does

| | | |
|---|---|---|
| <img src="docs/images/sessions.jpg" alt="Rings and a card with sessions"> | <img src="docs/images/permission.jpg" alt="A permission request with Deny and Allow"> | <img src="docs/images/board.jpg" alt="The project board"> |
| **Budgets and sessions.** Money, tokens or plan limits, with a forecast when a limit would run out early. | **Permissions.** Answer Claude Code and Codex from the edge, with the whole request in view. Off until you switch it on. | **Projects.** An orb shows what each one is doing. Continue a session with one click. |
| <img src="docs/images/insights.jpg" alt="Heatmaps"> | <img src="docs/images/floating.jpg" alt="A floating ring"> | <img src="docs/images/settings.jpg" alt="Settings with colour themes"> |
| **Insights.** Heatmaps, models and a recap per week, month or year. | **Floating rings.** Pull a ring out and it stays above your other apps. | **Your colours.** Seven themes, left edge, right edge or notch. |

There is more in the [guide](docs/guide.md): a quick prompt on `⌥⌘K`, a list of your MCP servers, EdgeMeter as an MCP server for your coding tools, Higgsfield credits, and custom feeds.

<img src="docs/images/notch.jpg" width="620" alt="EdgeMeter opened from the notch">

## Works with

| Tool | Where the numbers come from |
|---|---|
| Claude Code, Codex, Gemini CLI | their logs on your Mac, estimated at public API prices |
| Anthropic API, OpenAI API, OpenRouter | the costs they bill, with your own key |
| Higgsfield | credits, after you sign in |
| Anything else | a [JSON feed](docs/guide.md#custom-feed) of your own |

## Install

Needs macOS 13 or later.

1. Get the zip for your Mac from the [releases](https://github.com/im3an/edgemeter/releases): `arm64` for Apple silicon (M1 and later), `x64` for Intel. Unpack it in Finder.
2. Double-click `install.command`. macOS blocks it, because EdgeMeter is [not notarised](#limitations). Click **Done**.
3. Open **System Settings > Privacy & Security**, scroll to **Security**, click **Open Anyway** next to `install.command` and confirm. The button is there
   for about an hour after step 2.

Or, instead of steps 2 and 3, in Terminal:

```sh
bash ~/Downloads/EdgeMeter/install.command
```

The [script](install.command) copies the app to `/Applications` (or `~/Applications` if you cannot write there), removes the quarantine mark from that copy only, and
opens it. It does not use `sudo`. You need this once: from then on EdgeMeter [updates itself](docs/guide.md#updates) with one click. The guide says how to [remove](docs/guide.md#remove-it) EdgeMeter again.

## Privacy

Your conversations are neither stored nor sent anywhere. EdgeMeter changes the settings of another program only when you switch something on that needs it, and saves a copy first.
API keys are encrypted with a key from the macOS Keychain. [All details, with every host it contacts](docs/privacy.md).

## Limitations

- **Not notarised.** That takes a paid Apple Developer ID. macOS therefore blocks the first launch, as described under [Install](#install).
- The signature changes with every version. After an update macOS may ask once for your login password before the app can
  read saved API keys. If you refuse, the keys are kept and the settings say that they cannot be read.
- Usage on other computers, on the web or in desktop apps is not in the local logs and is not counted.
- Estimates follow list prices. Discounts, credits and taxes are not known.
- In the notch, EdgeMeter also stays visible over full-screen apps.

## Development

Needs Node 22 or later.

```sh
npm install
npm start              # run it
npm test
npm run preview        # dist/preview/index.html: the interface in a browser, with sample data
npm run site           # dist/site: the website
npm run package        # dist/EdgeMeter-<version>-{arm64,x64}.zip, on macOS or Linux
```

[CONTRIBUTING.md](CONTRIBUTING.md) says how to help, and [docs/architecture.md](docs/architecture.md) how the parts fit together.

## Licence

[MIT](LICENSE), © EdgeMeter contributors. Electron and Chromium come with their own licences, included in the app under `Contents/Resources/licenses`.

The names and logos of Anthropic, OpenAI, Google, OpenRouter, Perplexity and others belong to their owners. EdgeMeter is not affiliated with or endorsed by them.
