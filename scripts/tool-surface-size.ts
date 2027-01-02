/**
 * Size of the tool list (what a client puts in every prompt) per surface and run mode.
 *
 *   npx tsx scripts/tool-surface-size.ts            table for grouped / compact / legacy × governed / legacy-adt
 *   npx tsx scripts/tool-surface-size.ts --groups   also per group
 *   npx tsx scripts/tool-surface-size.ts --dump=/tmp/x   writes each tools/list to /tmp/x-<mode>-<surface>.json
 *
 * Builds the server in-process with a placeholder system (no SAP calls) and counts tools/list as
 * compact JSON. Tokens are estimated at 3.5 characters each.
 */
import fs from "fs"
import os from "os"
import path from "path"

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "surface-"))
const cfg = path.join(dir, "connections.json")
fs.writeFileSync(cfg, JSON.stringify({ connections: [{ id: "DEV", url: "http://127.0.0.1:9", client: "100", username: "X", password: "x" }] }))
process.env.ABAP_MCP_CONFIG = cfg

async function main() {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js")
  const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js")
  const { createMcpServer } = await import("../src/server")
  const { resetServerModeForTests } = await import("../src/mode")
  console.log = () => {}   // the server's startup log
  const perGroup = process.argv.includes("--groups")

  const rows: string[] = []
  for (const mode of ["governed", "legacy-adt"]) {
    for (const surface of ["grouped", "compact", "legacy"]) {
      process.env.ABAP_MCP_MODE = mode; process.env.ABAP_MCP_TOOLS = surface; resetServerModeForTests()
      const server = createMcpServer()
      const [a, b] = InMemoryTransport.createLinkedPair()
      const client = new Client({ name: "size", version: "1" })
      await Promise.all([server.connect(a), client.connect(b)])
      const { tools } = await client.listTools()
      const chars = JSON.stringify(tools).length
      rows.push(`${mode.padEnd(11)} ${surface.padEnd(8)} ${String(tools.length).padStart(5)} ${String(chars).padStart(9)} ${String(Math.round(chars / 3.5)).padStart(8)}`)
      if (perGroup && surface !== "legacy") for (const t of tools) rows.push(`              ${t.name.padEnd(20)} ${String(JSON.stringify(t).length).padStart(9)}  (description ${t.description?.length ?? 0}, schema ${JSON.stringify(t.inputSchema).length})`)
      const dump = process.argv.find(x => x.startsWith("--dump="))
      if (dump) fs.writeFileSync(`${dump.slice(7)}-${mode}-${surface}.json`, JSON.stringify(tools, null, 1))
      await client.close(); await server.close()
    }
  }
  process.stdout.write(`mode        surface  tools     chars  ~tokens\n${rows.join("\n")}\n`)
  fs.rmSync(dir, { recursive: true, force: true })
  process.exit(0)
}
main().catch(e => { process.stderr.write(String(e?.stack ?? e) + "\n"); process.exit(1) })
