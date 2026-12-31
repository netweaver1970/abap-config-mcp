# Setting up the SAP connection

The server reads its SAP systems from a JSON file. Passwords live only there (or in the
Claude Desktop install form) — never in the chat.

## Claude Code plugin

Systems are managed with the plugin's `abap-config systems …` command (see its `systems` skill,
`/abap-config:systems`): `add <ID> --host H --instance NN --client CCC --user U` (or `--url` for a web
dispatcher), `list`, `test`, `password`, `default`, `remove`, and `migrate` for an older
`connections.json` with plain-text passwords. Passwords are asked in a system dialog and kept in the OS
credential store; never ask for one in the chat. After a change: `/reload-plugins`, then `/abap-config:setup`.

- In a terminal the same commands are `npx -y abap-config-mcp systems …`.
- Requires Node.js 18+ on the `PATH` (`node --version`). The session-start check says so when it is missing.

## Claude Desktop extension (.mcpb)

Settings → Extensions → SAP ABAP & Customizing → Configure. Either fill in one system
(URL, client, user, password) or point **connections.json** at `~/.abap-mcp/connections.json`
(several systems, made with `npx -y abap-config-mcp systems add …`; their passwords come from the OS
keychain). The file wins when both are set. **Mode** is `governed` (default) or
`legacy-adt`. Lower **Max risk tier** to `0` for a read-only setup.

## SAP side

- SAP NetWeaver 7.40+ or S/4HANA.
- **Governed mode (default):** the in-system engine must be installed, with abapGit
  (online repository https://github.com/netweaver1970/abap-config-mcp, folder
  `/abapgit/src/`, or the engine zip from a release) or by transport, and its SICF
  service `/sap/bc/zmcp_cust` active. The engine's own documentation is the comment
  block at the top of class `ZCL_MCP_CUST_ENGINE` (SE24 or ADT). Code changes go
  through SAP's ADT MCP server or ADT in Eclipse.
- **legacy-adt mode:** ADT active in SICF (`/sap/bc/adt`).
- The SAP user's authorizations are the real limit: `S_DEVELOP` for code, `S_TABU_DIS`
  for table maintenance, `S_TRANSPRT` for transports, debug activities for debugging.
  A read-only user makes every write tool fail, which is right for Production.
- `admin(action: "engine_ping")` tells whether the engine is installed and current. In
  legacy-adt mode `admin(action: "engine_install")` installs it into `$TMP` or a package;
  ask the user first.

## Checking it works

Ask Claude to "list the connected SAP systems" — it calls `connected_systems`. A login
failure names the reason (wrong client, locked user, TLS); fix the file and reconnect.
