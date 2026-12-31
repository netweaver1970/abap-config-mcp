import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import { ensureConnected } from "../connections"

export async function handleWhereUsed(args: {
  url: string
  line?: number
  column?: number
  connectionId?: string
}) {
  const client = await ensureConnected(args.connectionId)
  const refs = await client.usageReferences(args.url, args.line, args.column)

  if (!refs || refs.length === 0) {
    return { content: [{ type: "text" as const, text: `No usages found for: ${args.url}` }] }
  }

  try {
    const groups = await client.usageReferenceSnippets(refs)
    const lines: string[] = []
    for (const group of groups) {
      for (const snip of group.snippets) {
        const line = snip.uri.start?.line ?? 0
        lines.push(`${snip.uri.uri}:${line}\n  ${snip.content.trim()}`)
      }
    }
    if (lines.length > 0) {
      return {
        content: [{
          type: "text" as const,
          text: `Found ${lines.length} usage location(s):\n\n${lines.join("\n\n")}`
        }]
      }
    }
  } catch {
    // Fall through to the plain reference list below.
  }

  const refLines = refs.map(r =>
    `${r["adtcore:name"]}${r["adtcore:type"] ? ` (${r["adtcore:type"]})` : ""} — ${r.uri}`
  )
  return {
    content: [{
      type: "text" as const,
      text: `Found ${refs.length} usage reference(s):\n${refLines.join("\n")}`
    }]
  }
}

export async function handleVersionHistory(args: { url: string; connectionId?: string }) {
  const client = await ensureConnected(args.connectionId)
  const revisions = await client.revisions(args.url)

  if (!revisions || revisions.length === 0) {
    return { content: [{ type: "text" as const, text: `No version history found for: ${args.url}` }] }
  }

  const lines = revisions.map(r =>
    `${r.version} | ${r.date} | ${r.author.padEnd(12)} | ${r.versionTitle ?? ""}`
  )

  return {
    content: [{
      type: "text" as const,
      text: `Version history (${revisions.length} revision(s)):\n${lines.join("\n")}`
    }]
  }
}

const decode = (s: string) => s
  .replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, "")
  .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, "&")
  .replace(/\s+/g, " ").trim()

/**
 * ADT's dump feed puts the whole dump (HTML, several KB each) in the entry text. Keep only the
 * header fields: short text, runtime error, program, time, user, client.
 */
export function dumpHeader(html: string): Record<string, string> {
  const h: Record<string, string> = {}
  for (const m of html.matchAll(/<b>([^<]+?)(?:&nbsp;|\s)*<\/b><\/td>\s*<td[^>]*>([\s\S]*?)<\/td>/gi)) h[decode(m[1])] = decode(m[2])
  if (!h["Short Text"]) {
    const plain = decode(html.replace(/<a [^>]*showInRuntimeViewerLink[\s\S]*?<\/a>/i, ""))
    h["Short Text"] = plain.length > 160 ? `${plain.slice(0, 157)}…` : plain
  }
  return h
}

export async function handleAnalyzeDump(args: { query?: string; limit?: number; connectionId?: string }) {
  const client = await ensureConnected(args.connectionId)
  const feed = await client.dumps(args.query)
  const dumps = feed.dumps ?? []

  if (dumps.length === 0) {
    return { content: [{ type: "text" as const, text: "No runtime dumps found." }] }
  }

  const limit = Math.max(1, Math.min(args.limit ?? 20, 200))
  const rows = dumps.map(d => {
    const h = dumpHeader(d.text ?? "")
    return { d, h, error: h["Runtime Error"] || d.categories?.[0]?.term || d.type || "?" }
  })
  // dump ids start with the time (…/dumps/20261230230105host…): newest first.
  const stamp = (id: string) => /\/dumps\/(\d{14})/.exec(id)?.[1] ?? ""
  rows.sort((a, b) => stamp(b.d.id).localeCompare(stamp(a.d.id)))
  const byError = new Map<string, number>()
  for (const r of rows) byError.set(r.error, (byError.get(r.error) ?? 0) + 1)

  const lines = rows.slice(0, limit).map(({ d, h, error }) => {
    const who = [h["User"] || d.author, h["Client"] && `client ${h["Client"]}`].filter(Boolean).join(", ")
    const head = [h["Date/Time"]?.replace(/\s*\(System\)$/, ""), error, h["Program"] && `in ${h["Program"]}`].filter(Boolean).join(" ")
    return `• ${head}${who ? ` (${who})` : ""}\n    ${h["Short Text"] ?? ""}\n    id: ${d.id}`
  })
  const summary = [...byError].sort((a, b) => b[1] - a[1]).map(([e, n]) => `${e} ${n}`).join(", ")
  const more = rows.length > limit ? `\n\n${rows.length - limit} more not shown; pass limit (up to 200) or a query to see others.` : ""
  return {
    content: [{
      type: "text" as const,
      text: `Runtime dumps: ${rows.length}${rows.length > limit ? `, newest ${limit} shown` : ""}\nBy error: ${summary}\n\n${lines.join("\n")}${more}`
    }]
  }
}

export async function handleCheckInactiveObjects(args: { connectionId?: string }) {
  const client = await ensureConnected(args.connectionId)
  const records = await client.inactiveObjects()

  if (!records || records.length === 0) {
    return { content: [{ type: "text" as const, text: "No inactive objects found." }] }
  }

  const lines = records
    .map(r => r.object)
    .filter((o): o is NonNullable<typeof o> => !!o)
    .map(o => `${o["adtcore:type"].padEnd(12)} ${o["adtcore:name"]}\n  ${o["adtcore:uri"]}`)

  if (lines.length === 0) {
    return { content: [{ type: "text" as const, text: "No inactive objects found." }] }
  }

  return {
    content: [{
      type: "text" as const,
      text: `${lines.length} inactive object(s):\n${lines.join("\n")}`
    }]
  }
}

export function registerAnalysisTools(server: McpServer): void {
  server.registerTool(
    "where_used",
    {
      title: "Where Used",
      description: "List where an ABAP object, or a symbol inside it, is used (the where-used list). Returns each usage as a location with a source snippet when SAP provides snippets, otherwise as name, type and URL. For symbol-level search pass line and column of the symbol in the object's source. Use search_abap_object_lines to search text inside one object instead. Read-only.",
      inputSchema: {
        url: z.string().describe("ADT URL of the object (e.g. /sap/bc/adt/oo/classes/zcl_order_api) or, for a symbol, its source URL ending in /source/main"),
        line: z.number().optional().describe("Line of the symbol in the source; give together with column for a symbol-level search, omit for the whole object"),
        column: z.number().optional().describe("Column of the symbol in that line; give together with line"),
        connectionId: z.string().optional().describe("SAP system connection ID")
      }
    },
    handleWhereUsed
  )

  server.registerTool(
    "version_history",
    {
      title: "Version History",
      description: "List the stored revisions of an ABAP object, one line per revision: version id, date, author and version title. Lists metadata only, not the source of each version. Use it to see who changed an object and when; use get_transport_for_object for its current transport. Read-only. Returns a no-history message for objects without revisions.",
      inputSchema: {
        url: z.string().describe("ADT URL of the object (e.g. /sap/bc/adt/programs/programs/ZREPORT)"),
        connectionId: z.string().optional().describe("SAP system connection ID (default connection if omitted)")
      }
    },
    handleVersionHistory
  )

  server.registerTool(
    "analyze_dump",
    {
      title: "Analyze Runtime Dump",
      description: "List ABAP runtime dumps (the short dumps shown in ST22) from the SAP system: time, runtime error, program, user, short text and dump id, newest first, with a count per error. Lists them only; it does not return the dump text or stack. Use it to find a failing run after abap_run_class or run_unit_tests, then open the dump in ST22. Read-only; the optional query narrows the feed.",
      inputSchema: {
        query: z.string().optional().describe("Free-text filter passed to the ADT dump feed; omit to list the dumps ADT returns by default"),
        limit: z.number().int().min(1).max(200).optional().describe("How many dumps to list (default 20, at most 200); the count per error always covers all of them"),
        connectionId: z.string().optional().describe("SAP system connection ID")
      }
    },
    handleAnalyzeDump
  )

  server.registerTool(
    "check_inactive_objects",
    {
      title: "Check Inactive Objects",
      description: "List ABAP objects with an inactive version (saved but not activated): type, name and ADT URL, for the connected user's inactive worklist. Use it after write_abap_object_source to find what still needs activating, then pass the URLs to abap_activate or abap_activate_multiple. Read-only; takes no object input.",
      inputSchema: {
        connectionId: z.string().optional().describe("SAP system connection ID")
      }
    },
    handleCheckInactiveObjects
  )
}
