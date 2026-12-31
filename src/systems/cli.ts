/**
 * `abap-config-mcp systems …` (in the Claude Code plugin: `abap-config systems …`): the SAP systems
 * this server knows, kept in one connections.json without passwords; the passwords are in the OS
 * credential store (credentials.ts).
 *
 *   systems list
 *   systems add <ID> --host H --instance NN --client CCC --user U [--https|--http] [--port P]
 *                    [--url URL] [--language EN] [--allow-self-signed] [--protocol soap-rfc]
 *                    [--default] [--replace] [--password-stdin] [--no-test]
 *   systems password <ID> [--password-stdin]
 *   systems test [ID]
 *   systems default <ID>
 *   systems remove <ID>
 *   systems migrate [--from FILE] [--apply] [--retire-http]
 *
 * The password is asked in a hidden terminal prompt, or, without a terminal (when Claude runs the
 * command), in the operating system's own password dialog. It is never printed, never an argument.
 */
import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import * as http from "http"
import * as https from "https"
import { spawnSync } from "child_process"
import { systemsFilePath, type Config, type ConnectionConfig } from "../config"
import { endpointUrl, normalizeInstance, splitUrl, describeEndpoint, defaultPort } from "./endpoint"
import { osStore, accountFor, promptSecret } from "./credentials"

export interface SystemsIo {
  out: (s: string) => void
  isTty: boolean
  /** Hidden terminal prompt. */
  askHidden: (q: string) => Promise<string>
  /** All of stdin (for --password-stdin). */
  readStdin: () => Promise<string>
}

export interface Net {
  /** Does anything answer HTTP(S) at this base URL? "ok", "cert" (TLS certificate not trusted), or "none". */
  probe: (url: string) => Promise<"ok" | "cert" | "none">
  /** Log on: "ok", "denied" (401), or an error text. */
  logon: (c: ConnectionConfig) => Promise<string>
}

type Conn = Partial<ConnectionConfig> & { id: string }
type FileShape = Omit<Config, "connections"> & { connections: Conn[] }

// ── small helpers ────────────────────────────────────────────────────────────────────────────────
function parseArgs(argv: string[]): { pos: string[]; opt: Record<string, string | true> } {
  const pos: string[] = [], opt: Record<string, string | true> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith("--")) { pos.push(a); continue }
    const [k, inline] = a.slice(2).split(/=(.*)/s, 2)
    if (inline !== undefined) opt[k] = inline
    else if (i + 1 < argv.length && !argv[i + 1].startsWith("--")) opt[k] = argv[++i]
    else opt[k] = true
  }
  return { pos, opt }
}
const str = (v: string | true | undefined) => (typeof v === "string" ? v.trim() : undefined)

function readFile(file: string): FileShape {
  if (!fs.existsSync(file)) return { connections: [] }
  const d = JSON.parse(fs.readFileSync(file, "utf8"))
  return { ...d, connections: Array.isArray(d.connections) ? d.connections : [] }
}
function writeFile(file: string, d: FileShape): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify(d, null, 2) + "\n", { mode: 0o600 })
  fs.renameSync(tmp, file)
}
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-")

/** Where a connection's password comes from, for listings. Never the password itself. */
function passwordSource(c: Conn): string {
  if (c.logon === "per-user") return "per user (sent by each client)"
  if (process.env[`SAP_PASSWORD_${c.id.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`]) return "environment"
  if (c.credential === "os") {
    const store = osStore()
    if (!store) return "OS store (none on this machine!)"
    return store.get(accountFor(c.id, c.username ?? "")) !== undefined ? store.name : `MISSING in ${store.name}`
  }
  return c.password ? "in the file (plain text)" : "none"
}

async function getPassword(io: SystemsIo, opt: Record<string, string | true>, c: Conn): Promise<string | undefined> {
  if (opt["password-stdin"]) return (await io.readStdin()).replace(/\r?\n$/, "")
  const what = `SAP password for ${c.username} on ${c.id}${c.client ? `, client ${c.client}` : ""}`
  if (io.isTty) return io.askHidden(`${what}: `)
  return promptSecret(what, c.username ?? "")
}

function storePassword(io: SystemsIo, c: Conn, pw: string): boolean {
  const store = osStore()
  if (!store) {
    io.out(`There is no OS credential store on this machine (Linux needs secret-tool). Set SAP_PASSWORD_${c.id.toUpperCase()} in the environment the server starts from instead.`)
    return false
  }
  store.set(accountFor(c.id, c.username!), pw)
  return true
}

// ── network: probe the ICM, test a logon ─────────────────────────────────────────────────────────
function request(url: string, opts: { rejectUnauthorized: boolean; auth?: string; timeout?: number }): Promise<number | Error> {
  return new Promise(res => {
    const lib = url.startsWith("https:") ? https : http
    const req = lib.request(url, {
      method: "GET", timeout: opts.timeout ?? 5000,
      headers: opts.auth ? { Authorization: `Basic ${Buffer.from(opts.auth).toString("base64")}` } : {},
      ...(url.startsWith("https:") ? { rejectUnauthorized: opts.rejectUnauthorized } : {}),
    }, r => { r.resume(); res(r.statusCode ?? 0) })
    req.on("timeout", () => req.destroy(new Error("timed out")))
    req.on("error", e => res(e))
    req.end()
  })
}
const isCertError = (e: Error) => /certificate|self[- ]signed|CERT_|UNABLE_TO_VERIFY/i.test(`${(e as NodeJS.ErrnoException).code ?? ""} ${e.message}`)

export const realNet: Net = {
  async probe(base) {
    const r = await request(`${base}/sap/public/ping`, { rejectUnauthorized: true })
    if (!(r instanceof Error)) return "ok"
    if (isCertError(r)) return (await request(`${base}/sap/public/ping`, { rejectUnauthorized: false })) instanceof Error ? "none" : "cert"
    return "none"
  },
  async logon(c) {
    const client = c.client ? `?sap-client=${encodeURIComponent(c.client)}` : ""
    const auth = `${c.username}:${c.password}`
    let last = ""
    for (const p of ["/sap/bc/adt/discovery", "/sap/bc/zmcp_cust", "/sap/bc/ping"]) {
      const r = await request(`${c.url}${p}${client}`, { rejectUnauthorized: !c.allowSelfSigned, auth, timeout: 15000 })
      if (r instanceof Error) return isCertError(r) ? "the TLS certificate is not trusted (add --allow-self-signed for a dev system)" : r.message
      if (r === 401) return "denied"
      if (r >= 200 && r < 400 || r === 403 || r === 405) return "ok"   // 403/405: logged on, just not allowed this service or method
      last = `HTTP ${r} from ${p}`
    }
    return last
  },
}

// ── commands ─────────────────────────────────────────────────────────────────────────────────────
export async function runSystems(argv: string[], io: SystemsIo, net: Net = realNet, file = systemsFilePath()): Promise<number> {
  const { pos, opt } = parseArgs(argv)
  const [cmd, idArg] = pos
  const id = idArg?.toUpperCase()
  const d = readFile(file)
  const find = (x?: string) => d.connections.find(c => c.id.toUpperCase() === x)

  if (!cmd || cmd === "list") {
    if (!d.connections.length) { io.out(`No systems yet (${file}). Add one: systems add <ID> --host … --instance … --client … --user …`); return 0 }
    const def = (d.defaultConnection ?? d.connections[0].id).toUpperCase()
    io.out(`Systems in ${file}:`)
    for (const c of d.connections) {
      io.out(`${c.id.toUpperCase() === def ? "*" : " "} ${c.id.padEnd(6)} ${describeEndpoint(c).padEnd(44)} client ${(c.client ?? "-").padEnd(4)} user ${(c.username ?? "-").padEnd(10)} password: ${passwordSource(c)}`)
    }
    return 0
  }

  if (cmd === "add") {
    if (!id) { io.out("Usage: systems add <ID> --host H --instance NN --client CCC --user U   (or --url URL instead of --host/--instance)"); return 2 }
    if (find(id) && !opt.replace) { io.out(`${id} exists already. Add --replace to overwrite it, or use: systems password ${id}`); return 1 }
    const c: Conn = { id }
    const url = str(opt.url), host = str(opt.host)
    try {
      if (url) c.url = endpointUrl({ url })
      else if (host) {
        c.host = host
        c.instance = normalizeInstance(str(opt.instance))
        if (opt.port) c.port = Number(opt.port)
        if (!c.instance && !c.port) { io.out("Give --instance (the system number, e.g. 00), or --port."); return 2 }
      } else { io.out("Give --host and --instance, or --url."); return 2 }
    } catch (e) { io.out((e as Error).message); return 2 }
    c.client = str(opt.client); c.username = str(opt.user); c.language = str(opt.language) ?? "EN"
    if (!c.username) { io.out("Give --user (the SAP user)."); return 2 }
    if (opt.protocol === "soap-rfc") c.protocol = "soap-rfc"
    if (opt["allow-self-signed"]) c.allowSelfSigned = true

    // Scheme: as given, else try HTTPS 443NN, then HTTP 80NN.
    if (!c.url) {
      if (opt.https) c.https = true
      else if (opt.http) c.https = false
      else {
        const tries: Array<[boolean, string]> = [[true, endpointUrl({ ...c, https: true })], [false, endpointUrl({ ...c, https: false })]]
        let found = false
        for (const [h, u] of tries) {
          const r = await net.probe(u)
          if (r === "none") continue
          c.https = h; found = true
          if (r === "cert") { c.allowSelfSigned = true; io.out(`${u} answers with a certificate that is not trusted: accepting it (a dev system). Remove "allowSelfSigned" later if you add the CA.`) }
          break
        }
        if (!found) {
          io.out(`Nothing answers at ${tries.map(t => t[1]).join(" or ")}. Check host and instance, or give --port, or --url when a web dispatcher or proxy is in front.`)
          return 1
        }
      }
    }
    c.credential = "os"
    const pw = await getPassword(io, opt, c)
    if (!pw) { io.out(`No password given. Nothing changed. To set it later: systems password ${id}`); return 1 }
    if (!storePassword(io, c, pw)) return 1

    const full = { ...c, url: endpointUrl(c), password: pw } as ConnectionConfig
    if (!opt["no-test"]) {
      const r = await net.logon(full)
      if (r === "denied") { io.out(`${id}: SAP refused the logon for ${c.username} (wrong user or password). Nothing saved; the password was removed again.`); osStore()?.remove(accountFor(id, c.username!)); return 1 }
      io.out(r === "ok" ? `${id}: logon OK as ${c.username} on ${full.url}${c.client ? `, client ${c.client}` : ""}.` : `${id}: could not confirm the logon (${r}). Saved anyway; check with: systems test ${id}`)
    }
    d.connections = [...d.connections.filter(x => x.id.toUpperCase() !== id), c]
    if (opt.default) d.defaultConnection = id
    writeFile(file, d)
    io.out(`${id} saved in ${file} (password in the ${osStore()!.name}). Restart the SAP server in your client to use it (Claude Code: /reload-plugins).`)
    return 0
  }

  if (cmd === "password") {
    const c = find(id)
    if (!c) { io.out(`No system ${idArg ?? ""}. See: systems list`); return 1 }
    const pw = await getPassword(io, opt, c)
    if (!pw) { io.out("No password given. Nothing changed."); return 1 }
    if (!storePassword(io, c, pw)) return 1
    if (c.credential !== "os" || c.password) { delete c.password; c.credential = "os"; writeFile(file, d) }
    io.out(`Password for ${c.username} on ${c.id} stored in the ${osStore()!.name}.`)
    return 0
  }

  if (cmd === "test") {
    const list = id ? d.connections.filter(c => c.id.toUpperCase() === id) : d.connections
    if (!list.length) { io.out(id ? `No system ${id}.` : "No systems."); return 1 }
    let bad = 0
    for (const c of list) {
      let r: string
      try {
        const envPw = process.env[`SAP_PASSWORD_${c.id.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`]
        const pw = envPw ?? (c.credential === "os" ? osStore()?.get(accountFor(c.id, c.username ?? "")) : c.password)
        r = c.logon === "per-user" ? "per-user logon: test it through a client" : pw === undefined ? "no password (systems password " + c.id + ")"
          : await net.logon({ ...(c as ConnectionConfig), url: endpointUrl(c, c.id), password: pw })
      } catch (e) { r = (e as Error).message }
      if (r !== "ok") bad++
      io.out(`${c.id.padEnd(6)} ${r === "ok" ? "logon OK" : r === "denied" ? "logon REFUSED (user or password)" : r}`)
    }
    return bad ? 1 : 0
  }

  if (cmd === "default") {
    if (!find(id)) { io.out(`No system ${idArg ?? ""}.`); return 1 }
    d.defaultConnection = id; writeFile(file, d)
    io.out(`${id} is now the default system.`)
    return 0
  }

  if (cmd === "remove") {
    const c = find(id)
    if (!c) { io.out(`No system ${idArg ?? ""}.`); return 1 }
    d.connections = d.connections.filter(x => x !== c)
    if (d.defaultConnection?.toUpperCase() === id) delete d.defaultConnection
    writeFile(file, d)
    if (c.credential === "os") osStore()?.remove(accountFor(c.id, c.username ?? ""))
    io.out(`${c.id} removed (and its password from the OS store).`)
    return 0
  }

  if (cmd === "migrate") return migrate(io, opt, file)

  io.out("Commands: systems list | add <ID> … | password <ID> | test [ID] | default <ID> | remove <ID> | migrate [--apply] [--retire-http]")
  return 2
}

// ── migrate ──────────────────────────────────────────────────────────────────────────────────────
const launchdPlist = () => path.join(os.homedir(), "Library", "LaunchAgents", "com.abap-config-mcp.server.plist")

/** connections.json files of older setups: the repo folder the HTTP server ran from, the working directory, the usual places. */
function oldFiles(from: string | undefined, target: string): string[] {
  if (from) return [path.resolve(from.replace(/^~(?=[\\/])/, os.homedir()))]
  const c: string[] = []
  if (process.env.ABAP_MCP_CONFIG) c.push(process.env.ABAP_MCP_CONFIG)
  const LAUNCHD = launchdPlist()
  if (fs.existsSync(LAUNCHD)) {
    const r = spawnSync("plutil", ["-extract", "WorkingDirectory", "raw", "-o", "-", LAUNCHD], { encoding: "utf8" })
    if (r.status === 0 && r.stdout.trim()) c.push(path.join(r.stdout.trim(), "connections.json"))
  }
  c.push(path.join(process.cwd(), "connections.json"), target,
    path.join(os.homedir(), ".abap-mcp", "connections.json"), path.join(os.homedir(), ".config", "abap-mcp", "connections.json"))
  return [...new Set(c.map(p => path.resolve(p)))].filter(p => fs.existsSync(p))
}

/** MCP client configs that point at the old HTTP server (localhost:<port>/mcp). */
function httpClients(port: number): Array<{ file: string; name: string; scope: string; removable: boolean }> {
  const out: Array<{ file: string; name: string; scope: string; removable: boolean }> = []
  const re = new RegExp(`(localhost|127\\.0\\.0\\.1):${port}\\b`)
  const claude = [path.join(os.homedir(), ".claude.json"), path.join(os.homedir(), ".claude-company", ".claude.json")]
  for (const f of claude) {
    if (!fs.existsSync(f)) continue
    try {
      const j = JSON.parse(fs.readFileSync(f, "utf8"))
      for (const [n, s] of Object.entries<Record<string, unknown>>(j.mcpServers ?? {})) if (re.test(JSON.stringify(s))) out.push({ file: f, name: n, scope: "user", removable: true })
      for (const [proj, pv] of Object.entries<Record<string, any>>(j.projects ?? {}))
        for (const [n, s] of Object.entries<Record<string, unknown>>(pv?.mcpServers ?? {})) if (re.test(JSON.stringify(s))) out.push({ file: f, name: n, scope: `project ${proj}`, removable: false })
    } catch { /* not JSON: skip */ }
  }
  const others = [
    path.join(os.homedir(), "Library", "Application Support", "Claude", "claude_desktop_config.json"),
    path.join(process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"), "Claude", "claude_desktop_config.json"),
    path.join(os.homedir(), ".hermes", "config.yaml"),
    path.join(os.homedir(), ".cursor", "mcp.json"),
  ]
  for (const f of others) if (fs.existsSync(f) && re.test(fs.readFileSync(f, "utf8"))) out.push({ file: f, name: "(see file)", scope: "other client", removable: false })
  return out
}

async function migrate(io: SystemsIo, opt: Record<string, string | true>, target: string): Promise<number> {
  const apply = !!opt.apply
  const sources = oldFiles(str(opt.from), target)
  const dest = readFile(target)
  const store = osStore()
  const plan: string[] = []
  const moves: Array<{ c: Conn; pw?: string }> = []
  const migratedFrom: string[] = []
  let serverSection = dest.server

  for (const f of sources) {
    let src: FileShape
    try { src = readFile(f) } catch (e) { plan.push(`skip ${f}: not valid JSON (${(e as Error).message})`); continue }
    let touched = false
    for (const c0 of src.connections) {
      const exists = dest.connections.find(x => x.id.toUpperCase() === c0.id.toUpperCase())
      const needs = !!c0.password || (!!c0.url && !c0.host)
      if (exists && f !== target) { if (needs) plan.push(`${c0.id}: already in ${target}, left as it is there (the copy in ${f} is not used)`); continue }
      if (!needs && f === target) continue
      touched = true
      const { password, url, ...rest } = c0
      const c: Conn = { ...rest }
      if (url && !c0.host) {
        const e = splitUrl(url)
        Object.assign(c, e)
        plan.push(`${c0.id}: ${url} -> ${describeEndpoint(e)}`)
      }
      if (password && c0.logon !== "per-user") {
        c.credential = "os"
        plan.push(`${c0.id}: password of ${c0.username} -> ${store?.name ?? "NO OS STORE: stays in the file"}`)
        if (!store) { c.password = password; delete c.credential }
      }
      if (!needs) plan.push(`${c0.id}: copied as it is`)
      moves.push({ c, pw: c.credential === "os" ? password : undefined })
    }
    if (src.server && !serverSection) serverSection = src.server
    if (touched || f !== target) migratedFrom.push(f)
  }

  const port = Number(serverSection?.port ?? 4847)
  const clients = httpClients(port)
  const LAUNCHD = launchdPlist()
  const launchd = fs.existsSync(LAUNCHD)

  io.out(`${apply ? "Migrating" : "Migration plan (nothing changed yet; add --apply)"} -> ${target}`)
  io.out(`Found: ${sources.length ? sources.join(", ") : "no connections.json"}`)
  if (!plan.length) io.out("Connections: nothing to migrate (no plain-text passwords, no URL-only systems).")
  else for (const l of plan) io.out(`  ${l}`)
  if (clients.length || launchd) {
    io.out(`Old HTTP setup (server on port ${port}):`)
    if (launchd) io.out(`  launchd agent ${LAUNCHD}${opt["retire-http"] ? " -> stopped and moved aside" : " (keeps running; --retire-http stops it)"}`)
    for (const c of clients) io.out(`  ${c.scope} MCP server "${c.name}" in ${c.file}${c.removable && opt["retire-http"] ? " -> removed (the plugin replaces it)" : c.removable ? " (--retire-http removes it)" : " (change it yourself)"}`)
  }
  if (!apply) return 0

  // 1. passwords into the OS store first: if that fails, nothing else changes.
  for (const m of moves) if (m.pw) store!.set(accountFor(m.c.id, m.c.username ?? ""), m.pw)
  // 2. back up every source file, then write the target.
  const backups: string[] = []
  // Backups hold the old plain-text passwords: keep them in one private folder next to the target,
  // never next to the source (which may be inside a git repository).
  const bdir = path.join(path.dirname(target), "backups")
  fs.mkdirSync(bdir, { recursive: true, mode: 0o700 })
  let n = 0
  for (const f of new Set([...migratedFrom, ...(fs.existsSync(target) ? [target] : [])])) {
    const b = path.join(bdir, `${path.basename(f)}.pre-migration-${stamp()}${n++ ? `-${n}` : ""}`)
    fs.copyFileSync(f, b); fs.chmodSync(b, 0o600); backups.push(`${b}  (from ${f})`)
  }
  for (const m of moves) dest.connections = [...dest.connections.filter(x => x.id.toUpperCase() !== m.c.id.toUpperCase()), m.c]
  if (serverSection) dest.server = serverSection
  writeFile(target, dest)
  for (const f of migratedFrom) if (path.resolve(f) !== path.resolve(target)) fs.rmSync(f)   // its backup stays
  // 3. the old HTTP wiring, only when asked.
  if (opt["retire-http"]) {
    if (launchd) {
      spawnSync("launchctl", ["bootout", `gui/${process.getuid?.() ?? ""}`, LAUNCHD])
      fs.renameSync(LAUNCHD, `${LAUNCHD}.retired-${stamp()}`)
    }
    for (const f of new Set(clients.filter(c => c.removable).map(c => c.file))) {
      const j = JSON.parse(fs.readFileSync(f, "utf8"))
      fs.copyFileSync(f, `${f}.pre-migration-${stamp()}`)
      for (const c of clients.filter(x => x.file === f && x.removable)) delete j.mcpServers[c.name]
      fs.writeFileSync(f, JSON.stringify(j, null, 2))
    }
  }
  io.out(`Done. ${moves.length} system(s) migrated into ${target}.`)
  if (backups.length) io.out(`Backups (they still hold the old plain-text passwords; delete them once everything works):\n  ${backups.join("\n  ")}`)
  io.out(`Check with: systems test`)
  return 0
}

// ── terminal io ──────────────────────────────────────────────────────────────────────────────────
export const stdSystemsIo = (): SystemsIo => ({
  out: s => process.stdout.write(s + "\n"),
  isTty: !!process.stdin.isTTY && !!process.stdout.isTTY,
  readStdin: () => new Promise(res => { let s = ""; process.stdin.setEncoding("utf8"); process.stdin.on("data", c => (s += c)); process.stdin.on("end", () => res(s)) }),
  askHidden: q => new Promise(res => {
    process.stdout.write(q)
    const stdin = process.stdin
    stdin.setRawMode?.(true); stdin.resume(); stdin.setEncoding("utf8")
    let s = ""
    const onData = (ch: string) => {
      for (const k of ch) {
        if (k === "\r" || k === "\n" || k === "\u0004") { stdin.setRawMode?.(false); stdin.pause(); stdin.off("data", onData); process.stdout.write("\n"); return res(s) }
        if (k === "\u0003") { process.stdout.write("\n"); process.exit(130) }
        if (k === "\u007f" || k === "\b") s = s.slice(0, -1); else s += k
      }
    }
    stdin.on("data", onData)
  }),
})

export { defaultPort }
