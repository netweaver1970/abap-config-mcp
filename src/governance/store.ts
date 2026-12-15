/**
 * Governance store (spec 005): approvable packages, approvals, and the hash-chained audit log.
 *
 * Everything lives under ABAP_MCP_HOME (default ~/.abap-config-mcp):
 *   packages/<hash>.json        a dry run's package, named by the SHA-256 of its canonical JSON
 *   approvals/<hash>.json       written only by the CLI (`abap-config-mcp approve`), HMAC-signed
 *   approvals/<hash>.used.json  written when a commit ran the package (one run per package)
 *   approval.key                the HMAC key, created by the CLI, mode 0600
 *   audit.jsonl                 one line per event, each carrying the hash of the line before it
 *   records/                    configuration records (see record.ts)
 *
 * The MCP server reads approvals and the key to check them; no tool writes either.
 */
import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto"

export function governanceHome(): string {
  return process.env.ABAP_MCP_HOME?.trim() || path.join(os.homedir(), ".abap-config-mcp")
}
const dir = (...p: string[]) => path.join(governanceHome(), ...p)
const ensureDir = (d: string) => fs.mkdirSync(d, { recursive: true, mode: 0o700 })

/** JSON with object keys sorted at every level, so equal content gives an equal hash. */
export function canonical(v: unknown): string {
  if (v === undefined) return "null"
  if (v === null || typeof v !== "object") return JSON.stringify(v)
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`
  const o = v as Record<string, unknown>
  return `{${Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`
}
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex")

export type Row = Record<string, string>

export interface Package {
  version: 1
  created: string
  expires: string
  connection: string
  host: string
  client: string
  tool: string
  /** the call's arguments without commit and package */
  args: Record<string, unknown>
  /** the dry run's text, normalized (see normalizePlan) */
  plan: string
  /** the rows that the change will touch, as they are now (only for tools that name their rows) */
  before?: { table: string; keys: string[]; rows: Row[] }
}

export function packageHash(p: Package): string { return sha256(canonical(p)) }

export function savePackage(p: Package): string {
  const h = packageHash(p)
  ensureDir(dir("packages"))
  fs.writeFileSync(dir("packages", `${h}.json`), JSON.stringify(p, null, 2), { mode: 0o600 })
  return h
}

/** A package by its full hash or a unique prefix of at least 8 characters. */
export function findPackage(ref: string): { hash: string; pkg: Package } | undefined {
  const r = ref.trim().toLowerCase()
  if (!/^[0-9a-f]{8,64}$/.test(r)) return undefined
  let names: string[] = []
  try { names = fs.readdirSync(dir("packages")).filter(n => n.endsWith(".json")) } catch { return undefined }
  const hits = names.filter(n => n.startsWith(r))
  if (hits.length !== 1) return undefined
  const hash = hits[0].slice(0, -5)
  const pkg = JSON.parse(fs.readFileSync(dir("packages", hits[0]), "utf8")) as Package
  // a package file edited after the dry run no longer matches its name
  if (packageHash(pkg) !== hash) return undefined
  return { hash, pkg }
}

export function listPackages(): { hash: string; pkg: Package }[] {
  let names: string[] = []
  try { names = fs.readdirSync(dir("packages")).filter(n => n.endsWith(".json")) } catch { return [] }
  return names.map(n => findPackage(n.slice(0, -5))).filter((x): x is { hash: string; pkg: Package } => !!x)
    .sort((a, b) => a.pkg.created.localeCompare(b.pkg.created))
}

export function deletePackage(hash: string): void {
  for (const f of [dir("packages", `${hash}.json`), dir("approvals", `${hash}.json`)]) { try { fs.unlinkSync(f) } catch { /* */ } }
}

// ─── approvals ────────────────────────────────────────────────────────────────

function keyPath() { return dir("approval.key") }

/** The HMAC key; the CLI creates it, the server only reads it. */
export function approvalKey(create: boolean): Buffer | undefined {
  try { return fs.readFileSync(keyPath()) } catch { /* */ }
  if (!create) return undefined
  ensureDir(governanceHome())
  const k = randomBytes(32)
  fs.writeFileSync(keyPath(), k, { mode: 0o600 })
  return k
}

const sign = (key: Buffer, hash: string, at: string, user: string) =>
  createHmac("sha256", key).update(`${hash}\n${at}\n${user}`).digest("hex")

export interface Approval { hash: string; at: string; user: string; hmac: string }

export function writeApproval(hash: string): Approval {
  const key = approvalKey(true)!
  const at = new Date().toISOString()
  const user = os.userInfo().username
  const a: Approval = { hash, at, user, hmac: sign(key, hash, at, user) }
  ensureDir(dir("approvals"))
  fs.writeFileSync(dir("approvals", `${hash}.json`), JSON.stringify(a, null, 2), { mode: 0o600 })
  return a
}

export type ApprovalState =
  | { ok: true; approval: Approval }
  | { ok: false; reason: "not approved" | "bad signature" | "expired" | "used"; detail?: string }

export function approvalState(hash: string, pkg: Package, now = new Date()): ApprovalState {
  if (isUsed(hash)) return { ok: false, reason: "used", detail: readUsed(hash)?.at }
  if (new Date(pkg.expires) < now) return { ok: false, reason: "expired", detail: pkg.expires }
  let a: Approval
  try { a = JSON.parse(fs.readFileSync(dir("approvals", `${hash}.json`), "utf8")) } catch { return { ok: false, reason: "not approved" } }
  const key = approvalKey(false)
  if (!key || a.hash !== hash) return { ok: false, reason: "bad signature" }
  const want = Buffer.from(sign(key, hash, a.at, a.user), "hex")
  const got = Buffer.from(String(a.hmac), "hex")
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { ok: false, reason: "bad signature" }
  return { ok: true, approval: a }
}

export function isUsed(hash: string): boolean { return fs.existsSync(dir("approvals", `${hash}.used.json`)) }
function readUsed(hash: string): { at: string } | undefined {
  try { return JSON.parse(fs.readFileSync(dir("approvals", `${hash}.used.json`), "utf8")) } catch { return undefined }
}
export function markUsed(hash: string, runInfo: Record<string, unknown> = {}): void {
  ensureDir(dir("approvals"))
  fs.writeFileSync(dir("approvals", `${hash}.used.json`), JSON.stringify({ at: new Date().toISOString(), ...runInfo }, null, 2), { mode: 0o600 })
}

// ─── audit log ────────────────────────────────────────────────────────────────

export function auditPath(): string { return dir("audit.jsonl") }

function lastLine(file: string): string | undefined {
  try {
    const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean)
    return lines[lines.length - 1]
  } catch { return undefined }
}

/** Append one event; `prev` is the SHA-256 of the previous line ("" for the first). */
export function audit(event: string, data: Record<string, unknown>): void {
  try {
    ensureDir(governanceHome())
    const prevLine = lastLine(auditPath())
    const entry = { at: new Date().toISOString(), event, ...data, prev: prevLine ? sha256(prevLine) : "" }
    fs.appendFileSync(auditPath(), JSON.stringify(entry) + "\n", { mode: 0o600 })
  } catch { /* the audit log must never break a write */ }
}

/** Check the chain; returns the first broken line number (1-based), or undefined when intact. */
export function verifyAudit(file = auditPath()): { lines: number; broken?: number } {
  let lines: string[] = []
  try { lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean) } catch { return { lines: 0 } }
  for (let i = 0; i < lines.length; i++) {
    let prev: unknown
    try { prev = JSON.parse(lines[i]).prev } catch { return { lines: lines.length, broken: i + 1 } }
    const want = i === 0 ? "" : sha256(lines[i - 1])
    if (prev !== want) return { lines: lines.length, broken: i + 1 }
  }
  return { lines: lines.length }
}
