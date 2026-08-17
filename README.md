# dsh-mcp-manager

[![GitHub topics: dsh-plugin](https://img.shields.io/badge/topic-dsh--plugin-7c3aed)](https://github.com/topics/dsh-plugin)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

Formal (composition-mounted) DeepSeek Harness plugin: a **MCP 管理** tab in the
Web Plugins settings section that manages MCP server connections.

## What it manages

MCP servers in DSH are composition rows of the shipped
`@deepseek-ai/dsh-mcp-client` bridge: one row connects one MCP server (stdio
child process or Streamable HTTP endpoint) and registers its tools as
`mcp__<serverName>__<toolName>`. This plugin edits those rows in the active
profile's `cordis.patch.yml`:

- **List** every MCP row with its transport, enablement, live Loader phase
  (pending/loading/active/failed), and the currently registered `mcp__*`
  tools per server.
- **Add / edit** rows with a form: transport, serverName, command/args/env/cwd
  (stdio) or url/headers (streamable-http), tool-call timeout, startup-error
  policy, and reconnect policy. Env/header values shaped like
  `process.env.X` are emitted as `!!js` loader expressions.
- **Enable / disable / remove** rows by line surgery; every write leaves a
  `cordis.patch.yml.bak` backup next to the file.
- Validation mirrors `@deepseek-ai/dsh-mcp-client`'s schema: serverName
  `[A-Za-z0-9_-]{1,32}` and unique, transport enum, required command/url,
  numeric ranges.

## Architecture

- `lib/index.js` — Host half (plain ESM): injects `webServer`, `fs`, `loader`,
  `tools`; serves a same-origin JSON API under `/mcp-manager/*` via
  `webServer.register` (wrapped in `ctx.effect`, so teardown removes the
  routes). It parses and splices the patch file with a small YAML-subset
  parser and never rewrites rows it does not own.
- `lib/client.js` — Client half: a hand-written web plugin bundle in the
  `window.__ModuleLoader__.load({id, factory})` format; registers
  `settings.plugins.tab` (id `mcp`) and calls the host API with `fetch`.
  Only module dependency: `react`.

## Locating the patch file

The host half scans `$DSH_HOME/profiles/*/cordis.patch.yml` and edits the
profile that mounts this plugin (contains a row with `id: mcp-manager`). A
single-profile deployment is unambiguous. Overrides:

- `DSH_MCP_MANAGER_PATCH` — edit a specific `cordis.patch.yml` path directly.
- `DSH_PROFILE` — disambiguate when several profiles mount the plugin.

## Effect timing

The Web profile ships with the `hmr` row disabled, so edits take effect on
the next `dsh web` restart. With HMR enabled (deployment choice), the Loader
hot-applies patch edits, and the mcp-client rows disconnect/reconnect without
a restart.

## Installation (web profile)

```sh
dsh plugin --profile web add <this-directory>
```

and add one row to the profile's `cordis.patch.yml`:

```yaml
- insert:
    - id: mcp-manager
      name: 'dsh-mcp-manager'
```

Then restart `dsh web`. The row is both a host row and (via the `dsh.client`
field in package.json) a browser roster row.

If you edit this package's source later, re-run the add command (or re-copy
the directory into `<profile>/node_modules/`) and restart.

## Trust

The `/mcp-manager` routes perform the same mutations a user could make by
editing `cordis.patch.yml` by hand, and are served on the same host/port as
the Web UI with no additional auth. Keep this plugin on loopback hosts.
