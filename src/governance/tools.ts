/** customizing(action: "records"): list or read the configuration records (spec 005). Reads local files only. */
import * as fs from "fs"
import * as path from "path"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import { listRecords } from "./record"
import { governanceFor } from "./gate"
import { resolveConnectionId } from "../connections"
import { verifyAudit, auditPath } from "./store"

export async function handleRecords(args: { connectionId?: string; record?: string; since?: string; maxResults?: number }) {
  let conn: string | undefined
  try { conn = args.connectionId ? resolveConnectionId(args.connectionId) : undefined } catch { conn = args.connectionId }
  const gov = governanceFor(conn)
  const files = listRecords({ dir: gov.recordsDir, connection: conn, since: args.since })
  if (args.record) {
    const want = args.record.trim()
    const hit = files.find(f => path.basename(f) === want || path.basename(f, ".md") === want || path.basename(f).includes(want))
    if (!hit) return { content: [{ type: "text" as const, text: `No record matching "${want}"${conn ? ` for ${conn}` : ""}.` }], isError: true }
    return { content: [{ type: "text" as const, text: `${hit}\n\n${fs.readFileSync(hit, "utf8")}` }] }
  }
  const max = args.maxResults ?? 50
  const head = (f: string) => { try { return fs.readFileSync(f, "utf8").split("\n")[0].replace(/^#\s*/, "") } catch { return "" } }
  const chain = verifyAudit()
  const lines = [
    `Configuration records${conn ? ` for ${conn}` : ""}${args.since ? ` since ${args.since}` : ""}: ${files.length}` +
      (conn ? ` (approval ${gov.approval ? "required" : "off"}, records ${gov.record ? "on" : "off"})` : ""),
    ...files.slice(0, max).map(f => `• ${path.basename(path.dirname(f))}/${path.basename(f)} — ${head(f)}`),
    files.length > max ? `… ${files.length - max} more` : "",
    `Audit log ${auditPath()}: ${chain.lines} line(s), ${chain.broken ? `chain BROKEN at line ${chain.broken}` : "chain intact"}.`,
  ].filter(Boolean)
  return { content: [{ type: "text" as const, text: lines.join("\n") }] }
}

export function registerGovernanceTools(server: McpServer): void {
  server.registerTool(
    "customizing_records",
    {
      title: "Configuration Records",
      description:
        "List the configuration records that customizing commits left (one Markdown file per commit: values before and after, " +
        "request, verification, approval), newest first, or read one with record. Also reports whether the audit log's hash chain is intact. " +
        "Reads local files only; records exist for connections with approval or records switched on.",
      inputSchema: {
        connectionId: z.string().optional().describe("Only the records of this connection"),
        record: z.string().optional().describe("A record's file name (or part of it) to return in full"),
        since: z.string().optional().describe("Only records from this date on, YYYY-MM-DD"),
        maxResults: z.number().optional().describe("Max records listed (default 50)"),
      },
    },
    handleRecords,
  )
}
