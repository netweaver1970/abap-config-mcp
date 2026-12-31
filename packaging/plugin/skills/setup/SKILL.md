---
name: setup
description: Check and finish the abap-config setup — the SAP connection, the run mode, and the engine inside SAP. Use when the user runs /abap-config:setup, has just installed the plugin, or the SAP tools are missing or fail to connect.
---

# abap-config setup check

Walk through these steps in order. Stop at the first one that fails, say in one or two sentences
what is wrong and the one thing the user does to fix it, and offer to check again afterwards.
Never ask the user to type or paste a password in the chat.

1. **Are the tools there?** Look for the `sap_system` tool from this plugin's `abap` server.
   - Not there: the server did not start. The usual causes, in order:
     - Node.js 18+ is missing. Have the user run `node --version` in a terminal; install from https://nodejs.org.
     - No SAP system is set up yet, or an old one needs migrating: run `abap-config systems list` and follow
       the `systems` skill of this plugin (add a system, or migrate).
     - Then the user runs `/reload-plugins` (or restarts Claude Code) and you check again.
2. **Which systems?** Call `sap_system(action: "systems")`. Show the systems, and the mode from the
   first line of the answer.
3. **Logon and engine.** Call `admin(action: "engine_ping")` for the first system (pass its id as
   `connectionId`). It logs on, then asks the engine in SAP for its version.
   - 401 / logon failed: wrong user or password. Fix with `abap-config systems password <ID>` (a system dialog asks for it).
   - Certificate error: a dev system with a self-signed certificate. Add it again with
     `--allow-self-signed --replace`.
   - Timeout / host not found: wrong URL, or not on the network or VPN.
   - Engine current: done.
   - Engine missing or outdated, **governed mode**: the engine is installed in SAP with abapGit — online
     repository https://github.com/netweaver1970/abap-config-mcp, folder `/abapgit/src/` — or by transport,
     and its SICF service `/sap/bc/zmcp_cust` must be active. Give the user these steps; you cannot do them
     from here.
   - Engine missing or outdated, **legacy-adt mode**: offer `admin(action: "engine_install")`. It writes ABAP
     into the system, so ask first and say into which package (`$TMP` unless the user names one).
4. **Report.** One short table: system, logon OK, mode, max risk tier, engine status. Then mention that
   systems are managed with `abap-config systems …` (the `systems` skill), and mode and max risk tier with
   `/plugin configure abap-config@abap-config`.

If a connection looks like Production (`PRD`, `PROD`, `P01`…), recommend Max risk tier 0 (read-only).
