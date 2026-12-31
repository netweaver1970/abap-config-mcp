# abap-config — SAP ABAP & customizing for Claude

Three ways to deploy the same server (`abap-config-mcp`, 13 grouped tools) and skill (`sap-abap`).
Built by `npm run package` in the abap-config-mcp repo; everything lands in `release/`.

| You use | Install | SAP login goes in |
|---|---|---|
| **Claude Code** | `claude plugin install abap-config --marketplace netweaver1970/abap-config-mcp` | `/abap-config:systems` (host + instance + client; password in the OS keychain) |
| **Claude Desktop** (chat) | `abap-config-mcp-<version>.mcpb` from the GitHub release (double-click) | the extension's Configure form |
| Claude Desktop / claude.ai, guidance only | `sap-abap-skill-<version>.zip` under Settings → Capabilities → Skills | — (pair it with the .mcpb) |

No daemon, port or shared secret: Claude starts the server itself over stdio. Needs
Node.js 18+ for the Claude Code plugin (Claude Desktop brings its own).

## Claude Code (terminal and the Desktop app's Code tab)

One command, in a terminal:

```
claude plugin install abap-config --marketplace netweaver1970/abap-config-mcp
```

or, inside Claude Code, `/plugin marketplace add netweaver1970/abap-config-mcp` and then
`/plugin install abap-config@abap-config`. In the Desktop app: **+** next to the prompt box →
**Plugins** → **Add plugins**, add the marketplace `netweaver1970/abap-config-mcp`, install **abap-config**.

Then add your SAP systems. Ask Claude ("add our QAS system", or `/abap-config:systems`) and give it
the **application server host, instance number, client and SAP user**. Claude runs
`abap-config systems add QAS --host sapqas01 --instance 00 --client 200 --user DEVELOPER`, which finds
HTTPS (443NN) or HTTP (80NN) by itself, asks for the password in a **system dialog** (it never goes
through the chat), tests the logon and saves. A second, third … system is the same. For a system behind
a web dispatcher or proxy on another box, give its URL instead of host and instance. Then
`/reload-plugins`, and **`/abap-config:setup`** checks the logon and the engine in SAP.

The systems are kept in `~/.abap-mcp/connections.json` without passwords; the passwords are in the macOS
Keychain, the Windows Credential Manager or the Linux Secret Service. The same commands work in any
terminal: `npx -y abap-config-mcp systems list | add | password | test | default | remove | migrate`.
Mode and max risk tier are plugin settings: `/plugin configure abap-config@abap-config`.

**From an older setup** (a `connections.json` with plain-text passwords, the HTTP server on port 4847 with
a launchd agent): ask Claude to migrate (`/abap-config:systems migrate`). It shows the plan first:
URLs on standard ports become host + instance, passwords move to the OS store, old files are backed up.
With `--retire-http` it also removes the old `abap` entry from `~/.claude.json` and stops the launchd
agent; other clients still pointing at the HTTP server are listed for you to change.

A short check runs at the start of every session. It says nothing when all is well, and names the
one thing to do when Node.js 18+ is missing, no system is set up, or passwords are still in plain text.

Updates: new releases are published to the `claude-plugin` branch by the release workflow. Switch on
auto-update for the marketplace in `/plugin` → Marketplaces, or run `claude plugin update abap-config@abap-config`.

### For a team: nothing to install by hand

Put this in the organization's managed settings (claude.ai → Organization settings → Claude Code →
Managed settings, MDM, or `managed-settings.json`). The plugin is installed at each user's next
session, and each user only adds their own systems and password:

```json
{
  "extraKnownMarketplaces": {
    "abap-config": { "source": { "source": "github", "repo": "netweaver1970/abap-config-mcp" }, "autoUpdate": true }
  },
  "enabledPlugins": { "abap-config@abap-config": true }
}
```

The same two keys in a project's `.claude/settings.json` offer the plugin to everyone who opens that
project and trusts the folder.

Scripted: `abap-config-mcp systems add … --password-stdin` reads the password from stdin (from a
secrets manager, not typed on the command line).

## Mode and the engine in SAP

The server starts in **governed** mode: no ADT calls, everything through a small engine
inside SAP, as the signed-in SAP user. Install the engine once per system with abapGit
(online repository https://github.com/netweaver1970/abap-config-mcp, or the engine zip
from the release) or by transport, and activate its SICF service `/sap/bc/zmcp_cust`.
Its documentation is in SAP as well, at the top of class `ZCL_MCP_CUST_ENGINE`.
For a sandbox or your own development system, `ABAP_MCP_MODE=legacy-adt` works over ADT
as well (writing and testing code) and can install the engine itself.

Release: bump the version, tag and publish a GitHub release. The `plugin.yml` workflow builds
everything, publishes the plugin to the `claude-plugin` branch and attaches the `.mcpb` to the release.

## Claude Desktop

Double-click the `.mcpb` (or Settings → Extensions → Install extension…), then fill in
URL / client / user / password — the password is stored in the OS keychain — or select a
`connections.json` for several systems. **Mode** is `governed` (default) or `legacy-adt`.
Set **Max risk tier** to `0` for Production.

## Safety

Every call runs as the configured SAP user; SAP authorizations are the real control.
Intended for DEV → UAT; on Production use a read-only user and tier `0`.
