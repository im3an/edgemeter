# Guide

Everything EdgeMeter can do, and how to switch it off again. For the download and the first start on your Mac see the [README](../README.md#install).

- [First start](#first-start)
- [Use it](#use-it)
  - [Insights and history](#insights-and-history)
  - [Subscriptions](#subscriptions)
  - [Floating rings](#floating-rings)
  - [What your sessions are doing](#what-your-sessions-are-doing)
  - [Answer permission requests](#answer-permission-requests)
  - [Quick prompt](#quick-prompt)
  - [Higgsfield](#higgsfield)
  - [Projects](#projects)
  - [MCP servers](#mcp-servers)
  - [When a session needs you](#when-a-session-needs-you)
  - [Limit forecast](#limit-forecast)
- [Providers](#providers)
  - [Custom feed](#custom-feed)
  - [Claude Code plan limits](#claude-code-plan-limits)
- [Updates](#updates)
- [Remove it](#remove-it)

## First start

EdgeMeter lists the command-line tools it found and asks how you pay for each of them:

- **Flat plan**: the ring shows how much of your plan's limit is used. Codex reports its limits by itself. Claude Code
  needs [one click](#claude-code-plan-limits).
- **Pay per use**: the ring shows how much of a budget per 30 days is used. The suggested budget is what you used in the last
  30 days at API prices, rounded up.

`Not now` puts the question off. Until it is answered, EdgeMeter shows amounts without a budget and sends no notifications.

## Use it

| Do this | To |
|---|---|
| Click a ring | open that tool: its Mac app, else your terminal, else its web page. *Opens* in the settings of a provider changes it. *Click on a ring* can pin the card instead |
| Right-click a ring | open the tool, a terminal or the usage page, see insights, copy a recap, pin, hide |
| Right-click the empty rail | period, refresh, settings, quit |
| Click the menu bar ring | open or close the sidebar. Right-click or ctrl-click it for the menu |
| Swipe with two fingers | away from the edge opens the rail, towards it closes; up and down steps through the rings |
| On a card | swipe away from the edge for the next period, pinch out for insights |

The menu bar ring shows the share of all budgets, or your fullest plan limit, in the colour of the tool closest to its limit.

<img src="images/notch.jpg" width="540" alt="EdgeMeter opened from the notch">

**In the notch.** *Position* in the settings moves EdgeMeter from the right or left edge into the notch. On a display without
a notch, a small black tab hangs from the top edge. macOS does not tell EdgeMeter how wide the notch is; it is worked out from
the resolution. If it looks wrong, set *Notch width*.

**Colours.** Settings > Colours has seven themes, from *Original* to *Mono*. A theme changes the accent, Allow and Deny, coloured
commands, and the stock colours of the tools. A colour you mixed yourself stays. You can also pick your own accent, or switch
coloured commands off. The black body and the amber and red of warnings are the same in every theme.

### Insights and history

<img src="images/insights.jpg" width="330" alt="A heatmap of a year of usage">

Insights show heatmaps, models and a recap for a week, a month or a year. The tools delete their logs after a while (Claude Code
after about 30 days), so EdgeMeter keeps its own totals: token counts per quarter of an hour and model, and billed amounts per
day. No prompts, paths or ids. The history starts with what the logs still have on the first start. Days before that are
shown as unknown, not as zero. *Recap and history* in the settings deletes it, and can send a recap every morning or every Monday.

### Subscriptions

If you pay a flat price, choose *Flat plan* and enter the price. EdgeMeter then shows what your tokens would have cost at API prices
and how many times your plan that is. That amount is a comparison. It is not money you spent, so it never counts against a budget.

### Floating rings

<img src="images/floating.jpg" width="330" alt="A ring that floats on the desktop">

Pull a ring out of the sidebar and it floats above your other apps, on every space. Drag it back, double-click it or choose
*Put back* from its menu to return it. In the sidebar, the menu of a ring has *Float this ring*.

### What your sessions are doing

<img src="images/sessions.jpg" width="330" alt="A card with three sessions">

The rings of Claude Code, Codex and Gemini CLI show whether a session is working, waits for you, is done or has stopped with an
error. EdgeMeter reads this from the tools' own files on your Mac and shows nothing when they cannot tell. Switch it off with
*Show what your sessions are doing* in the settings; the files are then no longer read for this.

### Answer permission requests

<img src="images/permission.jpg" width="330" alt="A request to change a file, with Deny and Allow">

Off until you switch it on per tool, under *Permissions* in the settings. When Claude Code or Codex asks whether it may run something,
the request opens at the edge of the screen with **Deny** and **Allow**.

- EdgeMeter never decides. Your answer counts for the one request on screen.
- For harmless commands of Claude Code, such as running tests, linting or building, there is also **Always allow … in …**. After a second press EdgeMeter
  writes that command, without a wildcard, into the project's own `.claude/settings.local.json`, and Claude Code stops asking. Everything else, from deleting
  to deploying, has to be answered each time. All rules are listed under *Permissions*, each with *Remove*. Codex and Gemini CLI have no rule that is as exact.
- If EdgeMeter is not running, is hidden, the screen is locked, or anything goes wrong, the tool asks in the terminal as usual.
- Claude Code asks in the terminal at the same time; whichever you answer first counts. Codex waits up to 60 seconds for EdgeMeter
  before it asks in the terminal, and needs one more step: open Codex, type `/hooks` and trust the hook.
- Gemini CLI takes answers only in the terminal. EdgeMeter tells you that it is waiting.

The switch adds one hook to `~/.claude/settings.json`, `~/.codex/hooks.json` or `~/.gemini/settings.json`, after saving a copy in
`~/.edgemeter`. Switching it off takes the hook out again. The hook's whole script stands in
that entry, so nothing outside it can be swapped; it talks to the app through a socket that only you can open. Requests are never stored, logged or sent anywhere.

### Quick prompt

<img src="images/prompt.jpg" width="330" alt="The quick prompt">

`⌥⌘K` opens a small text field. Type, choose the project and the tool, press Enter: your terminal opens in that folder with Claude Code, Codex or
Gemini CLI and your text as the first prompt. While the tool runs, the prompt can be seen in the Mac's list of processes; the tools take it no other way.

### Higgsfield

Switch on *Higgsfield* under *Providers* and press *Connect*: your browser opens for the sign-in. The ring then shows the credits left. While an image or a video
is being made, the ring fills by how long similar ones took (Higgsfield reports no progress), and the finished picture comes out of the edge. Drag it into Finder
or another app. EdgeMeter can call only three functions of Higgsfield, all of them reading: credits, list of results, state of a job. It cannot spend credits.

### Projects

<img src="images/project.jpg" width="330" alt="The card of a project">

Off until you switch on *Projects* in the settings. EdgeMeter then groups usage by folder; worktrees and subfolders count for their repository.

- **The orb**: every project has a small ball of light in its colour. It flows while a session works, breathes in amber when one needs you, is evenly green when it has finished, and
  sinks down in red after an error. At rest it stands still. If you prefer an icon, choose one in the project card.
- **Project card**: your newest sessions of Claude Code, Codex and Gemini CLI in that folder. One click continues that very session in your terminal. A session that
  is still open is not started a second time. Also here: cost today and this month, *New prompt here*, and opening the folder in Finder, your editor or the terminal.
- **Budget per project**: per month, with one notification near the limit and one when it is used up. With a subscription the amounts are what the usage would cost at API prices.
- **Project board**: every project once, sorted into *Waiting for you*, *Working*, *Finished* and *Quiet*. It is in the menu and can have its own shortcut.

### MCP servers

<img src="images/mcp.jpg" width="330" alt="The list of MCP servers">

*MCP servers* in the menu shows which servers each coding tool uses, what does not work, and a switch where the tool has one. It never shows arguments,
keys or headers. **Let Claude ask EdgeMeter** adds EdgeMeter itself as a server, so that Claude Code, Codex or Gemini CLI can ask how much of your limits
and budgets is left, what was used per model, and which models cost less. Sessions that are already running notice changes only after a restart.

### When a session needs you

As soon as a session of Claude Code, Codex or Gemini CLI begins to wait for an answer, macOS shows a notification and the bump opens for a few seconds and
says which tool and project it is. Both name neither your prompt nor the question. *Notifications* in the settings switches them off. If you answer
[permission requests](#answer-permission-requests) in EdgeMeter, their panel opens instead.

### Limit forecast

If a plan limit would run out before its reset, the card says when: "At this pace used up at 3:40pm". One notification comes when less than an hour is left.
Without enough readings EdgeMeter says nothing rather than guess.

## Providers

| Provider | On at first | Source |
|---|---|---|
| Codex | yes | `~/.codex/sessions`, `~/.codex/archived_sessions` |
| Claude Code | yes | `~/.claude/projects`, `~/.config/claude/projects` |
| Gemini CLI | yes | `~/.gemini/tmp/*/chats` |
| Anthropic API | no | `api.anthropic.com`, needs an admin key |
| OpenAI API | no | `api.openai.com`, needs an admin key |
| OpenRouter | no | `openrouter.ai`, needs a key |
| Higgsfield | no | `mcp.higgsfield.ai`, sign-in in your browser |
| Custom feed | no | a URL or a file of your choice |

`CLAUDE_CONFIG_DIR` and `CODEX_HOME` are followed, also when only your shell profile sets them: EdgeMeter starts your login shell
once to read these two. `GEMINI_CLI_HOME` is followed if EdgeMeter is started with it set.

The three local providers record tokens, not money. EdgeMeter multiplies them by the public API prices and marks the
result as an estimate. With a subscription you do not pay that amount. The API providers show what was billed.

### Custom feed

Point a feed at an `https://` address, `http://localhost`, or an absolute file path (max 1 MB). `{period}` in it is
replaced by `today`, `7d`, `30d` or `month`.

```json
{ "spent": 12.5, "currency": "USD", "tokens": 1200000, "budget": 50, "title": "My gateway",
  "period": "today", "history": [{ "t": "2026-12-26T09:00:00Z", "spent": 1.2 }] }
```

Only `spent` is required. `currency` defaults to the one you display. `tokens` may also be
`{ "input", "output", "cacheRead", "cacheWrite" }`. `budget` covers the same period and counts only if you set none in
EdgeMeter. `period`, if present, must match the period shown.

### Claude Code plan limits

Claude Code hands the limits of a Pro, Max or Ultra plan only to its
[status line](https://code.claude.com/docs/en/statusline) command. **Show my plan limits** on the first start, or **Connect**
in the settings of Claude Code, connects EdgeMeter to it. Only that click does. It changes this and nothing else:

- In `~/.claude/settings.json`, the `command` of `statusLine` becomes `sh ~/.edgemeter/statusline.sh`. If there was no
  `statusLine`, it is added. Everything else in the file stays as it is, to the letter.
- A copy of the file as it was goes to `~/.edgemeter/claude-settings.backup-<time>.json`.
- `~/.edgemeter/statusline.sh` saves what Claude Code reports to `~/.edgemeter/claude-limits.json`. Then it runs the
  status line command you had before, with the same input. Your status line looks and behaves as it did.

If the file is write-protected or not valid JSON, EdgeMeter leaves it alone and says why. With `CLAUDE_CONFIG_DIR` set, the
`settings.json` in that folder is used, and the settings of EdgeMeter name it.

The limits appear after the next answer of Claude Code in a terminal. They do not appear

- without a Claude subscription,
- in projects whose own settings define another status line,
- in folders you have not trusted yet, or if `disableAllHooks` or your organisation switches status lines off.

If you had no status line, Claude Code stops showing some hints in its footer, such as `? for shortcuts`.

**To undo it**, click **Disconnect** in the settings of Claude Code. Your former status line comes back, or the entry is removed. If you
changed the status line since, EdgeMeter leaves your version alone.

**Before you delete the app**, disconnect. If you forgot, nothing breaks: the script works without the app. To undo it by
hand, take `statusLine` out of `~/.claude/settings.json`, or copy the one from the backup back in, and then delete
`~/.edgemeter`. In that order, because without the script a status line you had before would stay empty.

## Updates

EdgeMeter looks at the [releases](https://github.com/im3an/edgemeter/releases) on GitHub once a day. When there is a new version, you get a notification, and the menu
and the settings show **Update**. Nothing is downloaded or installed before you click it. Your settings stay.

<img src="images/update.jpg" width="440" alt="The settings with a line that says that a new version is ready, and an Update button">

A click downloads the zip for your Mac and compares it with the checksum that GitHub states for it. EdgeMeter then checks that it contains this app, this version and a
whole signature, closes, replaces itself and opens again. If something goes wrong, the version you have stays, and you get a link to the download instead.

macOS may ask two things after an update, because EdgeMeter has no paid Apple certificate:

- whether EdgeMeter may change apps (*System Settings > Privacy & Security > App Management*). Without it, install the download with `install.command`.
- once for your login password, before the app can read your stored API keys again.

*Look for updates once a day* in the settings switches it off. Betas are only offered to those who use a beta.

## Remove it

1. If you connected the Claude Code plan limits or [permission requests](#answer-permission-requests), disconnect them first.
2. Turn off launch at login, quit EdgeMeter from the menu bar and delete the app.
3. Settings, keys, history and caches are in `~/Library/Application Support/EdgeMeter`, the plan limits and scripts in
   `~/.edgemeter`.
