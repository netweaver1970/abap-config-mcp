/**
 * The rows a customizing write touches (spec 005): read before the change for the package,
 * and again after the commit to verify it, plus SAP's own evidence (E071K, table logging flag).
 * Works in both server modes through customizingSource.
 */
import { customizingSource, ddicDescribe } from "../tools/customizingSource"
import type { Row } from "./store"

export interface TargetSpec { table: string; view: string; keys: string[]; filters: { field: string; value: string }[]; mode: "rows" | "copy" | "delete"; planned?: Row[]; imgActivity?: string; tcode?: string; labels: Record<string, string> }

const s = (v: unknown) => (v === undefined || v === null ? "" : String(v).trim())
const NUM = /^-?\d+(\.\d+)?$/
/** SAP values compared the way a person reads them: "045" = 45, "0.000" = 0, trailing blanks ignored. */
export function sameValue(a: unknown, b: unknown): boolean {
  const x = s(a), y = s(b)
  if (x === y) return true
  if (NUM.test(x) && NUM.test(y)) return Number(x) === Number(y)
  if ((x === "" && NUM.test(y) && Number(y) === 0) || (y === "" && NUM.test(x) && Number(x) === 0)) return true
  return false
}

const toRows = (values: unknown[]): Row[] =>
  values.map(v => Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k.toUpperCase(), s(x)])))

/** Which rows a call touches, or undefined for tools that do not name their rows. */
export async function targetOf(connectionId: string | undefined, tool: string, args: Record<string, unknown>): Promise<TargetSpec | undefined> {
  if (tool !== "customizing_create" && tool !== "customizing_apply") return undefined
  const name = s(args.table).toUpperCase()
  if (!name) return undefined
  const src = customizingSource(connectionId)
  const m = await src.resolve(name)
  const table = m.rootTable
  const meta = await src.tableMeta(table, "E")
  const keys = meta.fields.filter(f => s(f.KEYFLAG) === "X").map(f => s(f.FIELDNAME)).filter(f => f !== "MANDT" && f !== "CLIENT")
  const view = m.view ?? table
  const labels: Record<string, string> = Object.fromEntries(meta.fields.map(f => [s(f.FIELDNAME), s(f.DDTEXT)]))
  // legacy-adt's table metadata has no field texts; the engine's ddic_describe has them
  if (!Object.values(labels).some(Boolean)) {
    try { for (const f of (await ddicDescribe(connectionId, table)).FIELDS ?? []) labels[s(f.FIELDNAME)] = s(f.DDTEXT) } catch { /* labels are optional */ }
  }
  const info = { imgActivity: m.imgActivityText || undefined, tcode: m.maintTcode || undefined, labels }
  if (tool === "customizing_create") {
    const planned = ((args.rows as Record<string, unknown>[]) ?? []).map(r =>
      Object.fromEntries(Object.entries(r).map(([k, v]) => [k.toUpperCase(), s(v)])))
    const first = keys[0]
    const values = [...new Set(planned.map(r => r[first]).filter(Boolean))]
    return { table, view, keys, filters: values.map(value => ({ field: first, value })), mode: "rows", planned, ...info }
  }
  const action = s(args.action) === "delete" ? "delete" : "copy"
  return { table, view, keys, filters: [{ field: s(args.keyField).toUpperCase(), value: s(args.targetKey) }], mode: action, ...info }
}

/** The current rows of the target (only rows whose given key fields match a planned row). */
export async function readTarget(connectionId: string | undefined, t: TargetSpec): Promise<Row[]> {
  const src = customizingSource(connectionId)
  const out: Row[] = []
  for (const f of t.filters) {
    const r = await src.rowsWhere(t.table, f, 500)
    out.push(...toRows(r.result.values ?? []))
  }
  const rows = t.mode === "rows" && t.planned
    ? out.filter(r => t.planned!.some(p => t.keys.every(k => p[k] === undefined || sameValue(p[k], r[k]))))
    : out
  // stable order, so that a package hash does not depend on the database's order
  const keyOf = (r: Row) => t.keys.map(k => r[k] ?? "").join("\u0001")
  const seen = new Set<string>()
  return rows.filter(r => { const k = keyOf(r); if (seen.has(k)) return false; seen.add(k); return true })
    .sort((a, b) => keyOf(a).localeCompare(keyOf(b)))
    .map(r => { const { MANDT: _m, ...rest } = r; return rest })
}

export interface Verification {
  result: "verified" | "differs" | "not verified"
  details: string[]
  request?: string
  tasks?: string[]
  recorded?: number
  tableLogging?: boolean
}

/** Compare the rows after the commit with the plan, and look for the keys on the request. */
export async function verifyTarget(connectionId: string | undefined, t: TargetSpec, after: Row[], resultText: string): Promise<Verification> {
  const details: string[] = []
  let ok = true
  if (t.mode === "rows") {
    for (const p of t.planned ?? []) {
      const keyText = t.keys.map(k => p[k] ?? "").join(" ")
      const a = after.find(r => t.keys.every(k => p[k] === undefined || sameValue(p[k], r[k])))
      if (!a) { ok = false; details.push(`${keyText}: not found after the commit`); continue }
      const bad = Object.entries(p).filter(([k]) => k !== "MANDT").filter(([k, v]) => !sameValue(v, a[k]))
      if (bad.length) { ok = false; details.push(`${keyText}: ${bad.map(([k, v]) => `${k} is ${JSON.stringify(a[k] ?? "")}, planned ${JSON.stringify(v)}`).join("; ")}`) }
      else details.push(`${keyText}: every planned field matches`)
    }
  } else if (t.mode === "copy") {
    if (!after.length) { ok = false; details.push(`no rows for ${t.filters[0].field} = ${t.filters[0].value} after the commit`) }
    else details.push(`${after.length} row(s) for ${t.filters[0].field} = ${t.filters[0].value}`)
  } else {
    if (after.length) { ok = false; details.push(`${after.length} row(s) for ${t.filters[0].field} = ${t.filters[0].value} still exist`) }
    else details.push(`no rows left for ${t.filters[0].field} = ${t.filters[0].value}`)
  }

  const v: Verification = { result: ok ? "verified" : "differs", details }
  const src = customizingSource(connectionId)
  // the request: the first request/task number in the result, lifted to its request
  const num = resultText.match(/\b([A-Z][A-Z0-9]{2}K\d{6})\b/)?.[1]
  if (num) {
    try {
      const e070 = toRows((await src.rowsWhere("E070", { field: "TRKORR", value: num }, 1)).result.values ?? [])[0]
      const request = e070?.STRKORR || num
      const tasks = toRows((await src.rowsWhere("E070", { field: "STRKORR", value: request }, 50)).result.values ?? []).map(r => r.TRKORR)
      v.request = request
      v.tasks = tasks
      const owners = new Set([request, ...tasks])
      // E071K holds the table's keys (OBJNAME = table) with the view as MASTERNAME; read per task
      const keys: Row[] = []
      for (const tr of owners) keys.push(...toRows((await src.rowsWhere("E071K", { field: "TRKORR", value: tr }, 2000)).result.values ?? [])
        .filter(r => r.OBJNAME === t.table && (!r.MASTERNAME || r.MASTERNAME === t.view || r.MASTERNAME === t.table)))
      const want = t.mode === "rows" ? (t.planned ?? []).map(p => s(p[t.keys[0]])) : [t.filters[0].value]
      v.recorded = keys.filter(k => want.some(w => w && k.TABKEY.includes(w))).length
      if (!v.recorded) { v.result = v.result === "verified" ? "differs" : v.result; details.push(`no key of ${t.table} for ${want.join(", ")} on ${request} or its tasks (E071K)`) }
      else details.push(`${v.recorded} key(s) of ${t.table} (via ${t.view}) on ${request} (E071K)`)
    } catch (e) { details.push(`request check failed: ${e instanceof Error ? e.message : String(e)}`) }
  } else if (!/recordTransport|not recorded|untransported/i.test(resultText)) {
    details.push("no request number in the result, so the request was not checked")
  }
  try {
    const dd09 = toRows((await src.rowsWhere("DD09L", { field: "TABNAME", value: t.table }, 5)).result.values ?? [])
    v.tableLogging = dd09.some(r => r.PROTOKOLL === "X")
    details.push(v.tableLogging
      ? `table logging is on for ${t.table}: SCU3 shows the change with old and new values (if rec/client is set)`
      : `table logging is off for ${t.table}`)
  } catch { /* optional evidence */ }
  return v
}
