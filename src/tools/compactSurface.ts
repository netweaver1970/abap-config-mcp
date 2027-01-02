/**
 * The compact tool surface (spec 006): the same groups as the grouped surface, described in far
 * fewer tokens.
 *
 * - Core actions (the most used ones) keep their parameters in the group's schema, with each
 *   parameter description cut to its first sentence.
 * - Every other action is one signature line in the description, `name(required, optional?) — what
 *   it does.`, and takes its parameters in one `args` object.
 * - `help` in every group returns an action's full description and parameters (or, with no
 *   `about`, the whole group as the grouped surface describes it).
 * - A call whose parameters fail the action's check gets that action's help in the error, so the
 *   retry needs no separate help call.
 *
 * The output depends only on the catalog and on which actions the layers below let through, so it
 * is the same on every start: local models can reuse their prompt cache.
 */

import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js"
import { z } from "zod"
import { loadConfig } from "../config"
import { checkArgs } from "./paramGuard"
import { hintsFor, type ToolHints } from "./toolAnnotations"
import {
  TOOL_GROUPS, actionShape, buildGroup, mergeHints, mergeParams, rewriteResult, rewriteToolNames, unwrap,
  type BuiltGroup, type Collected, type GroupAction, type GroupDef,
} from "./toolGroups"

type AnyFn = (...args: any[]) => any

// ─── the core list ───────────────────────────────────────────────────────────

/** Default core per run mode, ranked by real usage among the actions that mode offers (spec 006). */
export const DEFAULT_CORE: Record<"governed" | "legacy-adt", string[]> = {
  "governed": [
    "abap.source", "abap.grep", "abap.search", "abap.table", "customizing_write.create",
    "customizing_write.copy", "customizing.status", "sap_system.systems", "customizing.describe", "abap.where_used",
    "data.query",
  ],
  "legacy-adt": [
    "abap_write.write", "abap_write.activate", "abap.source", "abap.grep", "abap_debug.run_class",
    "abap.search", "abap.table", "abap_write.create", "customizing_write.create", "abap_test.unit",
    "data.query",
  ],
}

const ALL_ACTIONS = () => new Set(TOOL_GROUPS.flatMap(g => g.actions.map(a => `${g.name}.${a.action}`)))

/**
 * The core list: ABAP_MCP_CORE (comma-separated group.action), else "core" in the server section of
 * connections.json, else the default for the run mode. Unknown names stop the server with a list
 * of what exists; an empty list means no core (every action as a signature).
 */
export function coreActions(mode: "governed" | "legacy-adt"): Set<string> {
  let raw: unknown = process.env.ABAP_MCP_CORE
  let source = "ABAP_MCP_CORE"
  if (raw === undefined) {
    source = '"core" in connections.json'
    try { raw = (loadConfig().server as { core?: unknown } | undefined)?.core } catch { raw = undefined }
  }
  if (raw === undefined || raw === null) return new Set(DEFAULT_CORE[mode])
  const list = (Array.isArray(raw) ? raw.map(String) : String(raw).split(",")).map(s => s.trim()).filter(Boolean)
  const known = ALL_ACTIONS()
  const unknown = list.filter(n => !known.has(n))
  if (unknown.length) {
    throw new Error(`Reading the core actions stopped: ${source} names ${unknown.map(n => JSON.stringify(n)).join(", ")}, ` +
      `which ${unknown.length === 1 ? "is not an action" : "are not actions"}. Use group.action, for example abap.source or customizing_write.create. ` +
      `The actions are: ${[...known].join(", ")}.`)
  }
  return new Set(list)
}

// ─── building one compact group ──────────────────────────────────────────────

/**
 * The first sentence of a text. A period ends a sentence only when followed by a space and an
 * upper-case letter, a quote, a parenthesis or a bullet, or by the end, and not after an abbreviation
 * (e.g., i.e., incl., etc.) or a single letter, so "e.g. ZCL_X" or "7.50 and later" stay whole.
 */
export function firstSentence(text: string): string {
  const s = text.replace(/\s+/g, " ").trim()
  const re = /[.!?](?=\s+["'(\[A-Z•]|\s*$)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s))) {
    const before = s.slice(0, m.index + 1)
    if (/(?:\b(?:e\.g|i\.e|incl|etc|vs|approx|cf|no|ca)\.|\b[A-Za-z]\.)$/i.test(before)) continue
    return before
  }
  return s
}

/** At most n characters, cut at a word boundary with an ellipsis. */
const cut = (t: string, n: number) => {
  if (t.length <= n) return t
  const head = t.slice(0, n - 1)
  const sp = head.lastIndexOf(" ")
  return `${(sp > n * 0.6 ? head.slice(0, sp) : head).replace(/[\s,;:(—-]+$/, "")}…`
}

const MAX_PARAM_DESC = 160
/** A parameter description cut to its first sentence, at most 160 characters. */
export const shortDesc = (d: string): string => cut(firstSentence(d), MAX_PARAM_DESC)

const isOptional = (t: z.ZodType) => Boolean((t as any).isOptional?.())

/**
 * `name(required, …)`: the required parameters of a signature line (connectionId left out), and
 * "…" when the action also has optional ones (named in its help and in any parameter error).
 */
function signature(a: GroupAction, shape: Record<string, z.ZodType>): string {
  const ps = Object.entries(shape).filter(([k]) => k !== "connectionId")
  const req = ps.filter(([, t]) => !isOptional(t)).map(([k]) => k)
  const more = ps.length > req.length ? "…" : ""
  return `${a.action}(${[...req, ...(more ? [more] : [])].join(", ")})`
}

/** One sentence of what an action does, at most 100 characters (the rest is in help). */
function oneLine(a: GroupAction, c: Collected): string {
  return cut(firstSentence(rewriteToolNames(a.summary ?? c.config.description ?? "")), 100)
}

/** The full help of one action: its whole description, how to call it, and its parameters as JSON schema. */
function actionHelp(g: GroupDef, a: GroupAction, c: Collected, shape: Record<string, z.ZodType>, core: boolean): string {
  const text = rewriteToolNames(a.summary ?? c.config.description ?? "").trim()
  const params = Object.entries(shape)
  const lines = params.map(([k, t]) => {
    const d = rewriteToolNames((t as any).description ?? (unwrap(t) as any).description ?? "")
    let schema = ""
    try { const js = z.toJSONSchema(unwrap(t), { unrepresentable: "any" }) as Record<string, unknown>; delete js.$schema; delete js.description; schema = JSON.stringify(js) } catch { schema = "any" }
    return `  • ${k}${isOptional(t) ? "" : " (required)"}: ${schema}${d ? ` — ${d}` : ""}`
  })
  const call = core
    ? `${g.name}(action: "${a.action}", <parameters>)`
    : `${g.name}(action: "${a.action}", args: { <parameters> })`
  return `${g.name}(action: "${a.action}")\n\n${text}\n\nCall: ${call}\nParameters:\n${lines.length ? lines.join("\n") : "  (none)"}`
}

/**
 * One compact group tool from the tools collected for it, or undefined when none of its actions is
 * available. `core` holds group.action names; actions not available here are ignored.
 */
export function buildCompactGroup(g: GroupDef, collected: Map<string, Collected>, core: Set<string>): BuiltGroup | undefined {
  const avail = g.actions.filter(a => collected.has(a.tool))
  if (!avail.length) return undefined
  const shapes = new Map(avail.map(a => [a.action, actionShape(collected.get(a.tool)!, a)]))
  const isCore = (a: GroupAction) => core.has(`${g.name}.${a.action}`)
  const coreActs = avail.filter(isCore)
  const otherActs = avail.filter(a => !isCore(a))

  const actionNames = [...avail.map(a => a.action), "help"]
  const inputSchema: Record<string, z.ZodType> = {
    action: z.enum(actionNames as [string, ...string[]]).describe("The action."),
    ...mergeParams(coreActs, shapes, shortDesc),
  }
  if (!("connectionId" in inputSchema)) inputSchema.connectionId = z.string().optional().describe("SAP system connection ID (default connection if omitted).")
  if (otherActs.length) inputSchema.args = z.looseObject({}).optional().describe("Parameters of a name(…) action.")
  inputSchema.about = z.string().optional().describe("help: which action.")

  const lines = [
    ...coreActs.map(a => `• ${a.action} — ${oneLine(a, collected.get(a.tool)!)}`),
    ...otherActs.map(a => `• ${signature(a, shapes.get(a.action)!)} — ${oneLine(a, collected.get(a.tool)!)}`),
    `• help(about?) — an action's full parameters`,
  ]
  const how = otherActs.length
    ? (coreActs.length
      ? `name(…) actions take args: {…}; … = optional, see help.`
      : `Actions take args: {…}; … = optional, see help.`)
    : ""
  const description = `${g.intro}\n${how ? `${how}\n` : ""}${lines.join("\n")}`

  const hints = mergeHints(avail.map(a => {
    const own = (collected.get(a.tool)!.config.annotations ?? {}) as Partial<ToolHints>
    return a.readOnly ? { readOnlyHint: true, idempotentHint: true } : { ...hintsFor(a.tool), ...own } as ToolHints
  }))

  const byAction = new Map(avail.map(a => [a.action, a]))
  const help = (name: string) => {
    const a = byAction.get(name)!
    return actionHelp(g, a, collected.get(a.tool)!, shapes.get(a.action)!, isCore(a))
  }
  let wholeGroup: string | undefined
  const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] })

  const handler = async (rawArgs: Record<string, unknown>, extra: unknown) => {
    const { action, args, about, connectionId, ...top } = rawArgs ?? {}
    if (action === "help") {
      if (about === undefined || about === "") {
        wholeGroup ??= buildGroup(g, collected)!.config.description
        return text(wholeGroup)
      }
      if (!byAction.has(String(about))) throw new McpError(ErrorCode.InvalidParams,
        `❌ ${g.name}(action: "help") was not run: about ${JSON.stringify(about)} is not one of ${avail.map(x => x.action).join(", ")}.`)
      return text(help(String(about)))
    }
    const a = byAction.get(String(action))
    if (!a) throw new McpError(ErrorCode.InvalidParams,
      `❌ ${g.name} was not run: action ${JSON.stringify(action)} is not one of ${actionNames.join(", ")}. Pass one of those as action.`)
    const label = `${g.name}(action: "${a.action}")`
    if (args !== undefined && (args === null || typeof args !== "object" || Array.isArray(args))) throw new McpError(ErrorCode.InvalidParams,
      `❌ ${label} was not run: args must be an object of parameters, for example args: { "name": "ZCL_X" }.\n\n${help(a.action)}`)
    const given = (args ?? {}) as Record<string, unknown>
    const topKeys = Object.keys(top).filter(k => top[k] !== undefined)
    let merged: Record<string, unknown>
    if (isCore(a)) {
      const twice = topKeys.filter(k => k in given)
      if (twice.length) throw new McpError(ErrorCode.InvalidParams,
        `❌ ${label} was not run: ${twice.map(k => `"${k}"`).join(", ")} ${twice.length === 1 ? "is" : "are"} given both directly and in args. Give each parameter once.`)
      merged = { ...top, ...given }
    } else {
      if (topKeys.length) throw new McpError(ErrorCode.InvalidParams,
        `❌ ${label} was not run: it takes its parameters in args, but ${topKeys.map(k => `"${k}"`).join(", ")} ${topKeys.length === 1 ? "was" : "were"} given directly. ` +
        `Call ${g.name}(action: "${a.action}", args: { … }).\n\n${help(a.action)}`)
      merged = { ...given }
    }
    const shape = shapes.get(a.action)!
    // connectionId is offered for every action; one that works without a system just ignores it
    if (connectionId !== undefined && "connectionId" in shape) merged.connectionId = connectionId
    else if ("connectionId" in merged && !("connectionId" in shape)) delete merged.connectionId
    const r = checkArgs(label, z.object(shape), merged)
    if (!r.ok) throw new McpError(ErrorCode.InvalidParams, `${r.message}\n\n${help(a.action)}`)
    const c = collected.get(a.tool)!
    return rewriteResult(await c.handler({ ...r.args, ...(a.fixed ?? {}) }, extra))
  }

  return {
    name: g.name,
    config: { title: g.title, description, inputSchema, annotations: { title: g.title, ...hints, openWorldHint: true } },
    handler,
    actions: avail.map(a => a.action),
  }
}

export type { AnyFn }
