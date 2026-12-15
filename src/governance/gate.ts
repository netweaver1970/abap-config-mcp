/**
 * Approval gate and configuration record around the customizing writes (spec 005).
 *
 * Per connection (connections.json) or for all (env):
 *   approval: "required" | "off"   ABAP_MCP_APPROVAL   commits need a package approved with the CLI
 *   record:   true | false          ABAP_MCP_RECORD     a Markdown record per commit (default: on when approval is required)
 *   records:  "<dir>"               ABAP_MCP_RECORDS    where the records go
 *
 * A dry run on a gated connection saves a package (the call, the dry run's plan, and the rows as they are)
 * and returns its hash. `abap-config-mcp approve <hash>` in the user's own terminal approves it; no tool
 * can. The commit names the package; the gate checks the approval, re-plans, refuses on any difference,
 * runs the package once, then verifies, records and logs.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import { getConnectionConfig, resolveConnectionId, log } from "../connections"
import {
  savePackage, findPackage, approvalState, markUsed, audit, canonical, type Package, type Row, type Approval,
} from "./store"
import { targetOf, readTarget, verifyTarget, type TargetSpec, type Verification } from "./target"
import { writeRecord, headline } from "./record"

type AnyFn = (...args: any[]) => any

/** Tools whose commits the gate governs. */
export const GOVERNED_WRITE_TOOLS: ReadonlySet<string> = new Set([
  "customizing_apply", "customizing_create", "org_copy", "retail_listing", "site_copy",
  "retail_assortment", "retail_merchcat", "retail_article", "retail_build",
])
/** Tools that write to a request named by transport / createTransport / workItem. */
const NEEDS_REQUEST = new Set(["customizing_apply", "customizing_create"])

export interface Governance { approval: boolean; record: boolean; recordsDir?: string }

const envFlag = (name: string): boolean | undefined => {
  const v = process.env[name]?.trim().toLowerCase()
  if (!v) return undefined
  return ["required", "on", "true", "1", "yes"].includes(v)
}

export function governanceFor(connectionId?: string): Governance {
  let cfg: { approval?: string; record?: boolean; records?: string } = {}
  try { cfg = getConnectionConfig(connectionId) as typeof cfg } catch { /* unknown connection: the tool reports it */ }
  const approval = envFlag("ABAP_MCP_APPROVAL") ?? cfg.approval === "required"
  const record = envFlag("ABAP_MCP_RECORD") ?? cfg.record ?? approval
  return { approval, record, recordsDir: cfg.records }
}

const textOf = (r: any): string =>
  Array.isArray(r?.content) ? r.content.filter((c: any) => c?.type === "text").map((c: any) => c.text).join("\n") : ""
const isErr = (r: any) => r?.isError === true
const reply = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], ...(isError ? { isError: true } : {}) })
const append = (r: any, text: string) => ({ ...r, content: [...(Array.isArray(r?.content) ? r.content : []), { type: "text", text }] })

/** The dry run's text without what changes between two runs of the same plan. */
export function normalizePlan(text: string): string {
  return text.split("\n").map(l => l.trimEnd())
    .filter(l => !/run[_ -]?id|\b\d{1,2}:\d{2}:\d{2}\b|\d+\s?ms\b|elapsed|took \d/i.test(l))
    .join("\n").trim()
}

function system(connectionId?: string): { connection: string; host: string; client: string } {
  const id = resolveConnectionId(connectionId)
  const cfg = getConnectionConfig(id)
  let host = cfg.url
  try { host = new URL(cfg.url).host } catch { /* */ }
  return { connection: id, host, client: cfg.client ?? "" }
}

const callArgs = (args: Record<string, unknown>) => {
  const { commit: _c, package: _p, ...rest } = args
  return rest
}

const short = (h: string) => `${h.slice(0, 12)}…`

/** The first line where two plans differ, for the refusal. */
function firstDiff(a: string, b: string): string {
  const x = a.split("\n"), y = b.split("\n")
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) return `approved: ${JSON.stringify(x[i] ?? "")}\n   now:      ${JSON.stringify(y[i] ?? "")}`
  return ""
}

function rowsSummary(t: TargetSpec | undefined, before: Row[] | undefined): string[] {
  if (!t) return ["   Rows: the dry run above is the plan (this action does not name its rows in advance)."]
  const lines = [`   Object: ${t.view}${t.imgActivity ? ` — ${t.imgActivity}` : ""}`]
  if (t.mode === "rows") for (const p of t.planned ?? []) {
    const key = t.keys.map(k => p[k] ?? "").join(" ")
    const exists = before?.some(b => t.keys.every(k => p[k] === undefined || String(b[k]).trim() === String(p[k]).trim()))
    lines.push(`   ${key}: ${Object.entries(p).filter(([k]) => !t.keys.includes(k)).map(([k, v]) => `${k} ${v}`).join("  ")}${exists ? "  (key exists: update)" : "  (new key)"}`)
  }
  else lines.push(`   ${t.mode === "delete" ? "Deletes" : "Copies to"} ${t.filters[0].field} = ${t.filters[0].value}; rows there now: ${before?.length ?? 0}`)
  return lines
}

function requestOf(args: Record<string, unknown>): string {
  if (args.recordTransport === false) return "none (recordTransport: false)"
  if (args.transport) return String(args.transport)
  if (args.createTransport) return `a new request${args.transportText ? ` "${args.transportText}"` : ""}`
  if (args.workItem) return `the request of work item ${args.workItem}`
  return "not named"
}

async function dryRun(tool: string, handler: AnyFn, args: Record<string, unknown>, extra: unknown) {
  const gov = governanceFor(args.connectionId as string | undefined)
  const result = await handler(args, extra)
  if (!gov.approval || isErr(result)) return result
  const text = textOf(result)
  if (/commit would be refused/i.test(text)) return append(result, "🔐 No package: the engine would refuse this commit, so there is nothing to approve.")
  if (NEEDS_REQUEST.has(tool) && requestOf(args) === "not named")
    return append(result, "🔐 No package yet: approval needs the request fixed in advance. Dry-run again with transport, createTransport (+ transportText), workItem, or recordTransport: false.")

  const sys = system(args.connectionId as string | undefined)
  let target: TargetSpec | undefined, before: Row[] | undefined
  try {
    target = await targetOf(args.connectionId as string | undefined, tool, args)
    if (target) before = await readTarget(args.connectionId as string | undefined, target)
  } catch (e) { log("WARN", `governance: reading the rows before the change failed`, e) }
  const now = new Date()
  const ttlH = Number(process.env.ABAP_MCP_APPROVAL_TTL) > 0 ? Number(process.env.ABAP_MCP_APPROVAL_TTL) : 24
  const pkg: Package = {
    version: 1, created: now.toISOString(), expires: new Date(now.getTime() + ttlH * 3600_000).toISOString(),
    ...sys, tool, args: callArgs(args), plan: normalizePlan(text),
    ...(target && before ? { before: { table: target.table, keys: target.keys, rows: before } } : {}),
  }
  const hash = savePackage(pkg)
  audit("package", { conn: sys.connection, client: sys.client, tool, package: hash, label: headline(tool, args, target), expires: pkg.expires })
  return append(result, [
    `🔐 Package ${short(hash)} (${sys.connection} ${sys.host}/${sys.client}): ${headline(tool, args, target)}`,
    ...rowsSummary(target, before),
    `   Request: ${requestOf(args)}`,
    `   Expires: ${pkg.expires}`,
    "",
    "This connection requires approval. Ask the user to review it and run, in their own terminal:",
    `   abap-config-mcp approve ${hash}`,
    `Then commit with the same arguments plus commit: true and package: "${hash}".`,
    "Do not run the approve command yourself: approval is the user's step.",
  ].join("\n"))
}

async function commit(tool: string, handler: AnyFn, args: Record<string, unknown>, extra: unknown) {
  const connectionId = args.connectionId as string | undefined
  const gov = governanceFor(connectionId)
  if (!gov.approval && !gov.record) return handler({ ...callArgs(args), commit: true }, extra)
  const sys = system(connectionId)
  let hash: string | undefined, approval: Approval | undefined

  if (gov.approval) {
    const ref = String(args.package ?? "").trim()
    if (!ref) return reply(`❌ Not committed: connection ${sys.connection} requires an approved package. Dry-run first (commit: false); it returns a package for the user to approve with \`abap-config-mcp approve <hash>\`, then commit with package: "<hash>".`, true)
    const found = findPackage(ref)
    if (!found) return reply(`❌ Not committed: no package ${ref} (or the file was changed after the dry run). Dry-run again.`, true)
    hash = found.hash
    const pkg = found.pkg
    const st = approvalState(hash, pkg)
    if (!st.ok) {
      audit("refused", { conn: sys.connection, tool, package: hash, reason: st.reason })
      const why = st.reason === "not approved" ? `the user has not approved it yet. They approve it in their own terminal: abap-config-mcp approve ${hash}`
        : st.reason === "expired" ? `it expired at ${st.detail}. Dry-run again for a new package.`
        : st.reason === "used" ? `it already ran (${st.detail}). A package runs once; dry-run again for a new one.`
        : "its approval does not carry a valid signature. Approve it again with abap-config-mcp approve."
      return reply(`❌ Not committed: package ${short(hash)} cannot run: ${why}`, true)
    }
    approval = st.approval
    if (pkg.tool !== tool || pkg.connection !== sys.connection || canonical(pkg.args) !== canonical(callArgs(args))) {
      audit("refused", { conn: sys.connection, tool, package: hash, reason: "arguments differ" })
      return reply(`❌ Not committed: the call differs from approved package ${short(hash)}.\n   approved: ${pkg.tool} ${canonical(pkg.args)}\n   now:      ${tool} ${canonical(callArgs(args))}\nCommit with exactly the approved arguments, or dry-run again.`, true)
    }
    // re-plan: SAP must still be where it was when the user approved
    const again = await handler({ ...callArgs(args), commit: false }, extra)
    const plan = normalizePlan(textOf(again))
    let diff = isErr(again) ? `the dry run now fails: ${textOf(again).slice(0, 300)}` : plan !== pkg.plan ? firstDiff(pkg.plan, plan) : ""
    if (!diff && pkg.before) {
      const t = await targetOf(connectionId, tool, args)
      const now = t ? await readTarget(connectionId, t) : []
      if (canonical(now) !== canonical(pkg.before.rows)) diff = `the rows changed since the approval:\n   approved: ${canonical(pkg.before.rows).slice(0, 400)}\n   now:      ${canonical(now).slice(0, 400)}`
    }
    if (diff) {
      audit("refused", { conn: sys.connection, tool, package: hash, reason: "SAP changed since the approval" })
      return reply(`❌ Not committed: SAP changed since package ${short(hash)} was approved, so it no longer describes what would happen.\n   ${diff}\nDry-run again and have the new package approved.`, true)
    }
    markUsed(hash, { conn: sys.connection, tool })
  }

  // the rows before (again, now), the commit, and the rows after
  let target: TargetSpec | undefined, before: Row[] | undefined
  if (gov.record) {
    try { target = await targetOf(connectionId, tool, args); if (target) before = await readTarget(connectionId, target) }
    catch (e) { log("WARN", "governance: reading the rows before the commit failed", e) }
  }
  audit("commit", { conn: sys.connection, client: sys.client, tool, package: hash ?? null, label: headline(tool, args, target) })
  const result = await handler({ ...callArgs(args), commit: true }, extra)
  const text = textOf(result)
  const pending = !isErr(result) && /\bpending\b/i.test(text) && /run[_ ]?id/i.test(text)
  const status: "ok" | "error" | "pending" = isErr(result) ? "error" : pending ? "pending" : /status:\s*error/i.test(text) ? "error" : "ok"

  let after: Row[] | undefined, verification: Verification | undefined
  if (target && status === "ok") {
    try {
      after = await readTarget(connectionId, target)
      verification = await verifyTarget(connectionId, target, after, text + "\n" + String(args.transport ?? ""))
    } catch (e) { verification = { result: "not verified", details: [`verification failed: ${e instanceof Error ? e.message : String(e)}`] } }
  }
  audit("result", { conn: sys.connection, tool, package: hash ?? null, status, verified: verification?.result ?? null, request: verification?.request ?? null })

  if (!gov.record) return result
  let file: string | undefined
  try {
    file = writeRecord({
      ...sys, tool, label: headline(tool, args, target), args: callArgs(args), status, resultText: text,
      target, before, after, verification, packageHash: hash, approval,
    }, gov.recordsDir, hash ? hash.slice(0, 12) : undefined)
    audit("record", { conn: sys.connection, tool, package: hash ?? null, file })
  } catch (e) { log("WARN", "governance: writing the record failed", e) }

  const lines = ["", "📝 Configuration record"]
  if (verification) lines.push(`   Verification: ${verification.result}`, ...verification.details.map(d => `   • ${d}`))
  else if (status === "pending") lines.push("   The write runs in the background: the record has no verification. Check customizing(action: \"status\") and re-read the rows.")
  if (file) lines.push(`   Record: ${file}`)
  return append(result, lines.join("\n"))
}

/** Proxy a server so the governed write tools get the package parameter and the gate. */
export function wrapServerWithGovernance(server: McpServer): McpServer {
  return new Proxy(server, {
    get(target, prop) {
      if (prop === "registerTool") {
        const original = (target.registerTool as AnyFn).bind(target)
        return (name: string, config: any, handler: AnyFn) => {
          if (!GOVERNED_WRITE_TOOLS.has(name)) return original(name, config, handler)
          const inputSchema = {
            ...(config?.inputSchema ?? {}),
            package: z.string().optional().describe("Commit on a connection that requires approval: the hash of the package the user approved (from the dry run)"),
          }
          const gated = async (args: Record<string, unknown>, extra: unknown) =>
            args?.commit === true ? commit(name, handler, args, extra) : dryRun(name, handler, callArgs(args ?? {}), extra)
          return original(name, { ...config, inputSchema }, gated)
        }
      }
      const value = Reflect.get(target, prop, target)
      return typeof value === "function" ? (value as AnyFn).bind(target) : value
    },
  })
}
