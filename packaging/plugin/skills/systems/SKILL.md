---
name: systems
description: Add, list, test, change or remove the SAP systems the abap-config tools connect to, set a password, or migrate an older setup (a connections.json with plain-text passwords, the old HTTP server). Use when the user runs /abap-config:systems, wants a second (or further) SAP system, changed their SAP password, or is told to migrate.
---

# SAP systems for abap-config

The systems live in one file, `~/.abap-mcp/connections.json` (no passwords in it). Passwords are in
the operating system's credential store: macOS Keychain, Windows Credential Manager, Linux Secret
Service. Everything goes through the `abap-config` command (it is on your Bash PATH while the
plugin is enabled; in a user's own terminal the same commands are `npx -y abap-config-mcp systems …`).

**Never ask for a password in the chat, never pass one as an argument, and never read the keychain
yourself.** `abap-config systems add` and `abap-config systems password` ask for it in a system
dialog that the user answers directly; it never reaches you. Tell the user a dialog will appear.

## Add a system

Ask only for what is missing, in one message:

| Field | Example | Notes |
|---|---|---|
| System id | `QAS` | Short name used as `connectionId`; usually the SID |
| Application server host | `sapqas01` | Or a URL instead, see below |
| Instance number | `00` | The two-digit system number |
| Client | `200` | |
| SAP user | `DEVELOPER` | |

Then run:

```
abap-config systems add QAS --host sapqas01 --instance 00 --client 200 --user DEVELOPER
```

It tries HTTPS (port 443NN) and then HTTP (80NN), opens the password dialog, tests the logon and
only then saves. Options when needed:
- `--url https://sap.example.com` instead of `--host/--instance`: the system is reached through a web
  dispatcher, load balancer or proxy on another box (or any non-standard address).
- `--port 8443` with `--host`: the ICM listens on a non-standard port. `--https` / `--http` skip the probe.
- `--allow-self-signed` (found automatically on HTTPS), `--language DE`, `--default` (make it the
  system used when a call names none), `--protocol soap-rfc` (an old system without ADT: read-only).
- `--replace` to overwrite an existing id.

A second, third … system is the same command with another id. After adding, the SAP server must
restart to see it: tell the user to run `/reload-plugins`.

If the command says no dialog could be shown (a session without a desktop), give the user the command
to run in their own terminal with `npx -y abap-config-mcp systems add …` (same options): it asks
for the password there, hidden.

## Other commands

- `abap-config systems list`: the systems, the default (`*`), and where each password is.
- `abap-config systems test [ID]`: logs on to one or all systems.
- `abap-config systems password ID`: a new password (dialog), e.g. after a password change in SAP.
- `abap-config systems default ID`
- `abap-config systems remove ID`: confirm with the user first; it also deletes the stored password.

## Migrate an older setup

1. Run `abap-config systems migrate` (a dry run). It finds old `connections.json` files (next to the
   old HTTP server, in the project, in `~/.abap-mcp`), and lists what it would do: URLs on standard
   ports become host + instance, plain-text passwords move to the OS store. It also lists MCP
   clients still pointing at the old HTTP server and its launchd agent.
2. Show the user that plan and ask before going on. Then `abap-config systems migrate --apply`.
3. Only if the user wants the old HTTP server gone too (the plugin replaces it for Claude Code; other
   clients listed as "change it yourself" may still need it): `--apply --retire-http` removes the old
   `abap` entry from `~/.claude.json` (with a backup) and stops the launchd agent.
4. `abap-config systems test`, then `/reload-plugins`. The migration keeps backups of the old files;
   they still contain the plain-text passwords, so tell the user to delete them once all works.

`--from FILE` migrates one specific file.
