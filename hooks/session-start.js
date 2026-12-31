#!/usr/bin/env node
/**
 * abap-config SessionStart check. Prints nothing when the plugin is ready, so a working setup
 * costs no prompt tokens. Otherwise one systemMessage for the user: what is missing and the one
 * step that fixes it. Reads connections.json only to count systems and spot plain-text passwords;
 * it never prints a value from it.
 */
const fs = require("fs")
const os = require("os")
const path = require("path")

const say = msg => { process.stdout.write(JSON.stringify({ systemMessage: `abap-config: ${msg}` })); process.exit(0) }
const opt = key => {
  const v = (process.env[`CLAUDE_PLUGIN_OPTION_${key.toUpperCase()}`] ?? "").trim()
  return v && !v.startsWith("${") ? v : ""
}

const major = Number(process.versions.node.split(".")[0])
if (major < 18) say(`the SAP tools need Node.js 18 or later; this machine has ${process.versions.node}. Update it from https://nodejs.org, then restart Claude Code.`)

const home = os.homedir()
const chosen = opt("config_file") || (process.env.ABAP_MCP_CONFIG ?? "").trim()
const file = chosen
  ? chosen.replace(/^~(?=[\\/])/, home)
  : [path.join(home, ".abap-mcp", "connections.json"), path.join(home, ".config", "abap-mcp", "connections.json")].find(p => fs.existsSync(p))

// An older setup: a connections.json in this project (where the old HTTP server often ran from).
const legacy = [path.join(process.env.CLAUDE_PROJECT_DIR || process.cwd(), "connections.json")]
  .filter(p => fs.existsSync(p) && p !== file)

if (!file || !fs.existsSync(file)) {
  if (chosen) say(`the connections file ${file} does not exist. Pick another one with /plugin configure abap-config@abap-config, or clear it.`)
  if (legacy.length) say(`found an older setup (${legacy[0]}). Ask Claude to migrate it (/abap-config:systems migrate): passwords move to the OS keychain.`)
  say("no SAP system is set up yet. Ask Claude to add one (/abap-config:systems): host, instance number, client and user; the password is asked in a system dialog, never in the chat.")
}

let d
try { d = JSON.parse(fs.readFileSync(file, "utf8")) } catch (e) { say(`${file} is not valid JSON (${e.message}). Fix it, or ask Claude to check it (/abap-config:setup).`) }
const conns = Array.isArray(d && d.connections) ? d.connections : []
if (!conns.length) say(`${file} has no SAP systems yet. Ask Claude to add one (/abap-config:systems).`)
const plain = conns.filter(c => c && c.password && c.logon !== "per-user").map(c => c.id)
if (plain.length) say(`${plain.length} system(s) in ${file} keep their password in plain text (${plain.join(", ")}). Ask Claude to migrate them to the OS keychain (/abap-config:systems migrate).`)
