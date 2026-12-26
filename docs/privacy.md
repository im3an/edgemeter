# Privacy

- From the log files EdgeMeter uses only model names, times, token counts, ids and plan limits. The files also contain
  your conversations; those are neither stored nor sent anywhere.
- To show what a session is doing, EdgeMeter also uses the name of its folder and checks whether the tool is still running. Both
  stay in memory.
- EdgeMeter writes to the settings of another program only if you [connect the plan limits](guide.md#claude-code-plan-limits) or
  switch on [permission requests](guide.md#answer-permission-requests), allow a command always, or switch something in *MCP servers*. A copy is saved in
  `~/.edgemeter` first; it can contain what your settings contain, and only you can read it.
  What Claude Code tells its status line also contains the folder and the name of the session. It stays in `~/.edgemeter`,
  readable only by you.
- With *Projects* switched on, EdgeMeter keeps the folders, token numbers per day, numbers that mark which answers are already counted, and the name, colour, icon and budget you gave a project in `projects.json`
  in its data folder, readable only by you. Titles of sessions are read from the tools' logs when they are shown and are not kept. *Delete project data* in the settings removes the file.
- API keys are encrypted with a key from the macOS Keychain. They are sent only to the provider they belong to.

## Network

EdgeMeter contacts these hosts and no others:

| Host | What for | When |
|---|---|---|
| `raw.githubusercontent.com` | price table of the [LiteLLM](https://github.com/BerriAI/litellm) project | about once a day |
| `www.ecb.europa.eu` | exchange rates of the European Central Bank | about once a day |
| `api.github.com`, `github.com` and `release-assets.githubusercontent.com` | [a new version of EdgeMeter](guide.md#updates) | once a day; the file only when you click *Update*. Can be switched off |
| `api.anthropic.com`, `api.openai.com`, `openrouter.ai` | your costs | only if you enable that provider |
| `mcp.higgsfield.ai`, `higgsfield.ai` and the servers its finished files lie on | credits, jobs, results | only after you sign in there |
| the host of your custom feed | your feed | only if you add one |

The first three are plain downloads that contain nothing about you. Without a network, the prices and rates that come with
the app are used.
