/**
 * Configuration records (spec 005): one Markdown file per commit, with the values before and after,
 * the request, the verification and the approval. Kept per system under the records directory.
 */
import * as fs from "fs"
import * as path from "path"
import { governanceHome, type Approval, type Row } from "./store"
import type { TargetSpec, Verification } from "./target"
import { sameValue } from "./target"

export interface RecordInput {
  connection: string
  host: string
  client: string
  tool: string
  label: string
  args: Record<string, unknown>
  status: "ok" | "error" | "refused" | "pending"
  resultText: string
  target?: TargetSpec
  before?: Row[]
  after?: Row[]
  verification?: Verification
  packageHash?: string
  approval?: Approval
  at?: Date
}

export function recordsDir(configured?: string): string {
  return configured?.trim() || process.env.ABAP_MCP_RECORDS?.trim() || path.join(governanceHome(), "records")
}

const cell = (v: unknown) => String(v ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ") || " "
const SKIP_ARGS = new Set(["commit", "package", "connectionId", "rows"])

/** A one-line description of the change, from the arguments. */
export function headline(tool: string, args: Record<string, unknown>, target?: TargetSpec): string {
  const obj = target ? `${target.view}${target.imgActivity ? ` (${target.imgActivity})` : ""}` : String(args.table ?? args.orgUnit ?? "")
  switch (tool) {
    case "customizing_create": {
      const rows = (args.rows as Record<string, unknown>[] | undefined) ?? []
      const k = target?.keys[0]
      const keys = k ? rows.map(r => String(r[k] ?? r[k.toLowerCase()] ?? "")).filter(Boolean) : []
      return `Create ${rows.length} entr${rows.length === 1 ? "y" : "ies"} in ${obj}${keys.length ? `: ${keys.join(", ")}` : ""}`
    }
    case "customizing_apply":
      return args.action === "delete"
        ? `Delete ${args.keyField} = ${args.targetKey} in ${obj}`
        : `Copy ${args.keyField} ${args.sourceKey ?? ""} → ${args.targetKey} in ${obj}`
    case "org_copy": return `Copy org unit ${args.orgUnit} ${args.sourceKey} → ${args.targetKey}`
    case "org_delete": return `Delete org unit ${args.orgUnit} ${args.sourceKey}`
    default: return `${tool}`
  }
}

function changesTable(t: TargetSpec, before: Row[], after: Row[]): string[] {
  const keyOf = (r: Row) => t.keys.map(k => r[k] ?? "").join(" ")
  const out: string[] = []
  const all = new Map<string, { b?: Row; a?: Row }>()
  for (const r of before) all.set(keyOf(r), { ...(all.get(keyOf(r)) ?? {}), b: r })
  for (const r of after) all.set(keyOf(r), { ...(all.get(keyOf(r)) ?? {}), a: r })
  if (!all.size) return ["No rows before or after the commit."]
  for (const [key, { b, a }] of all) {
    const kind = !b ? "new entry" : !a ? "deleted" : "changed"
    const fields = [...new Set([...Object.keys(b ?? {}), ...Object.keys(a ?? {})])].filter(f => f !== "MANDT")
    const shown = fields.filter(f => kind === "changed" ? !sameValue(b?.[f], a?.[f]) : !sameValue((a ?? b)?.[f], ""))
    out.push(`### ${key} (${kind})`, "")
    if (kind === "changed" && !shown.length) { out.push("No field changed.", ""); continue }
    out.push("| Field | Label | Before | After |", "|---|---|---|---|")
    for (const f of shown) out.push(`| ${f} | ${cell(t.labels[f])} | ${cell(b ? b[f] : "")} | ${cell(a ? a[f] : "")} |`)
    out.push("")
  }
  return out
}

/** Render the record as Markdown. */
export function renderRecord(r: RecordInput): string {
  const at = r.at ?? new Date()
  const t = r.target
  const v = r.verification
  const lines: string[] = [
    `# ${r.label}`, "",
    `- **When:** ${at.toISOString()}`,
    `- **System:** connection ${r.connection}, host ${r.host}, client ${r.client}`,
    `- **Tool:** ${r.tool}${r.args.action ? ` (${r.args.action})` : ""}`,
    `- **Result:** ${r.status}${v ? `, ${v.result}` : ""}`,
  ]
  if (t) {
    lines.push(`- **Maintenance object:** ${t.view}${t.view !== t.table ? ` (table ${t.table})` : ""}`)
    if (t.imgActivity) lines.push(`- **IMG activity:** ${t.imgActivity}`)
    if (t.tcode) lines.push(`- **Maintained with:** ${t.tcode}`)
  }
  if (v?.request) lines.push(`- **Request:** ${v.request}${v.tasks?.length ? ` (tasks ${v.tasks.join(", ")})` : ""}`)
  if (r.args.workItem) lines.push(`- **Work item:** ${r.args.workItem}`)
  lines.push("")

  const params = Object.entries(r.args).filter(([k, x]) => !SKIP_ARGS.has(k) && x !== undefined)
  if (params.length) {
    lines.push("## Call", "", "| Parameter | Value |", "|---|---|")
    for (const [k, x] of params) lines.push(`| ${k} | ${cell(typeof x === "object" ? JSON.stringify(x) : x)} |`)
    lines.push("")
  }
  if (t && r.before && r.after) lines.push("## Changes", "", ...changesTable(t, r.before, r.after))
  else if (Array.isArray(r.args.rows)) lines.push("## Planned rows", "", "```json", JSON.stringify(r.args.rows, null, 2), "```", "")

  if (v) lines.push("## Verification", "", ...v.details.map(d => `- ${d}`), "")
  lines.push("## Governance", "")
  if (r.packageHash) {
    lines.push(`- Package: \`${r.packageHash}\``)
    if (r.approval) lines.push(`- Approved by ${r.approval.user} at ${r.approval.at} (abap-config-mcp approve, outside the agent)`)
  } else lines.push("- No approval gate on this connection: the commit was not approved as a package.")
  lines.push("", "## Messages", "", "```", r.resultText.trim().slice(0, 8000), "```", "")
  return lines.join("\n")
}

/** Write the record; returns its path. */
export function writeRecord(r: RecordInput, dirOverride?: string, runId?: string): string {
  const at = r.at ?? new Date()
  const d = path.join(recordsDir(dirOverride), `${r.connection}-${r.client || "000"}`)
  fs.mkdirSync(d, { recursive: true, mode: 0o700 })
  const stamp = at.toISOString().replace(/[:]/g, "").replace(/\..*$/, "")
  const slug = (runId ?? r.label).replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60)
  const file = path.join(d, `${stamp}-${slug}.md`)
  fs.writeFileSync(file, renderRecord({ ...r, at }), { mode: 0o600 })
  return file
}

/** Records, newest first, optionally only for one connection or since a date. */
export function listRecords(opts: { dir?: string; connection?: string; since?: string } = {}): string[] {
  const root = recordsDir(opts.dir)
  let systems: string[] = []
  try { systems = fs.readdirSync(root) } catch { return [] }
  const files = systems.filter(sd => !opts.connection || sd.startsWith(`${opts.connection}-`))
    .flatMap(sd => { try { return fs.readdirSync(path.join(root, sd)).filter(f => f.endsWith(".md")).map(f => path.join(root, sd, f)) } catch { return [] } })
  const since = opts.since?.replace(/-/g, "")
  return files.filter(f => !since || path.basename(f).replace(/-/g, "") >= since).sort((a, b) => path.basename(b).localeCompare(path.basename(a)))
}
