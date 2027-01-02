import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { EventEmitter } from "events"

// No SAP: ADT construction throws; https answers as the engine.
vi.mock("abap-adt-api", () => ({
  session_types: { stateful: "stateful" },
  createSSLConfig: () => ({}),
  ADTClient: class { constructor() { throw new Error("ADT client constructed") } },
}))
const engine = vi.hoisted(() => ({ requests: [] as Record<string, unknown>[], reply: (_r: Record<string, unknown>) => ({}) as Record<string, unknown> }))
vi.mock("https", () => ({ default: { request: fakeRequest }, request: fakeRequest }))
function fakeRequest(_o: unknown, cb: (res: EventEmitter & { statusCode: number; headers: Record<string, string> }) => void) {
  const req = new EventEmitter() as EventEmitter & { setTimeout: () => void; end: (b: string) => void }
  req.setTimeout = () => {}
  req.end = (body: string) => {
    const parsed = JSON.parse(body); engine.requests.push(parsed)
    const res = new EventEmitter() as EventEmitter & { statusCode: number; headers: Record<string, string> }
    res.statusCode = 200; res.headers = { "content-type": "application/json" }
    cb(res); res.emit("data", Buffer.from(JSON.stringify(engine.reply(parsed)))); res.emit("end")
  }
  return req
}

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"

import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { createMcpServer } from "../src/server"
import { resetServerModeForTests } from "../src/mode"
import { toolSurface } from "../src/tools/toolGroups"
import { coreActions, DEFAULT_CORE, firstSentence } from "../src/tools/compactSurface"
import { ENGINE_VERSION } from "../src/abap/zcl_mcp_cust_engine"

type Tool = { description: string; inputSchema: { shape: Record<string, any> }; annotations: Record<string, unknown>;
  handler: (a: unknown, e: unknown) => Promise<{ content: { text: string }[] }> }
const toolsOf = (s: McpServer) => (s as unknown as { _registeredTools: Record<string, Tool> })._registeredTools
const actionsOf = (t: Tool): string[] => Object.values(t.inputSchema.shape.action._zod.def.entries)

const ENV = ["ABAP_MCP_MODE", "ABAP_MCP_TOOLS", "ABAP_MCP_CORE", "ABAP_MCP_MAX_TIER", "ABAP_MCP_DATA_TOOLS"]
function setEnv(vars: Record<string, string | undefined>) {
  for (const k of ENV) delete process.env[k]
  for (const [k, v] of Object.entries(vars)) if (v !== undefined) process.env[k] = v
  resetServerModeForTests()
}
const compact = (mode: string, extra: Record<string, string> = {}) => { setEnv({ ABAP_MCP_MODE: mode, ABAP_MCP_TOOLS: "compact", ...extra }); return toolsOf(createMcpServer()) }

async function listJson(mode: string, tools: string): Promise<string> {
  setEnv({ ABAP_MCP_MODE: mode, ABAP_MCP_TOOLS: tools })
  const server = createMcpServer()
  const [a, b] = InMemoryTransport.createLinkedPair()
  const client = new Client({ name: "t", version: "1" })
  await Promise.all([server.connect(a), client.connect(b)])
  const r = await client.listTools()
  await client.close(); await server.close()
  return JSON.stringify(r.tools)
}

beforeEach(() => {
  engine.requests = []
  engine.reply = () => ({ STATUS: "ok", VERSION: ENGINE_VERSION, DATA_JSON: "[]", MESSAGES: [] })
  vi.spyOn(console, "log").mockImplementation(() => {})
})
afterEach(() => { setEnv({}); vi.restoreAllMocks() })

describe("compact surface", () => {
  it("is chosen with ABAP_MCP_TOOLS=compact and has the same groups and actions as grouped, plus help", () => {
    setEnv({ ABAP_MCP_MODE: "legacy-adt", ABAP_MCP_TOOLS: "compact" })
    expect(toolSurface()).toBe("compact")
    const c = toolsOf(createMcpServer())
    setEnv({ ABAP_MCP_MODE: "legacy-adt" })
    const g = toolsOf(createMcpServer())
    expect(Object.keys(c)).toEqual(Object.keys(g))
    for (const name of Object.keys(g)) {
      expect(actionsOf(c[name])).toEqual([...actionsOf(g[name]), "help"])
      expect(c[name].annotations).toEqual(g[name].annotations)
    }
  })

  it("types the core actions' parameters and gives the others a signature and args", () => {
    const w = compact("legacy-adt").abap_write
    const keys = Object.keys(w.inputSchema.shape)
    expect(keys).toEqual(expect.arrayContaining(["source", "url", "transport", "args", "about", "connectionId"]))   // write, activate, create are core
    expect(keys).not.toContain("parentPackage")                                                                       // create_package is not
    expect(w.description).toMatch(/^• write — /m)
    expect(w.description).toMatch(/^• create_package\(name, description, parentPackage, …\) — /m)
    expect(w.description).toMatch(/^• help\(about\?\)/m)
  })

  it("cuts parameter descriptions to one sentence without breaking at abbreviations", () => {
    expect(firstSentence("ADT object URL (e.g. /sap/bc/adt/x). Second sentence.")).toBe("ADT object URL (e.g. /sap/bc/adt/x).")
    expect(firstSentence("Needs 7.50 and later. More.")).toBe("Needs 7.50 and later.")
    expect(firstSentence("Text elements in the format SAP requires. • a bullet")).toBe("Text elements in the format SAP requires.")
    const all = Object.values(compact("legacy-adt")).map(t => JSON.stringify(Object.values(t.inputSchema.shape).map((s: any) => s.description))).join("")
    expect(all).not.toMatch(/: g\.|— e\./)
  })

  it("help explains one action, or the whole group without about", async () => {
    const w = compact("legacy-adt").abap_write
    const one = (await w.handler({ action: "help", about: "create_package" }, {})).content[0].text
    expect(one).toContain('Call: abap_write(action: "create_package", args: { <parameters> })')
    expect(one).toMatch(/• parentPackage \(required\): \{"type":"string"\}/)
    const core = (await w.handler({ action: "help", about: "write" }, {})).content[0].text
    expect(core).toContain('Call: abap_write(action: "write", <parameters>)')
    const whole = (await w.handler({ action: "help" }, {})).content[0].text
    expect(whole).toContain("Actions (pass action plus that action's parameters")
    await expect(w.handler({ action: "help", about: "nope" }, {})).rejects.toThrow(/about "nope" is not one of/)
  })

  it("refuses direct parameters for a signature action and points to args with its help", async () => {
    const w = compact("legacy-adt").abap_write
    await expect(w.handler({ action: "create_package", name: "ZX" }, {})).rejects.toThrow(
      /takes its parameters in args, but "name" was given directly[\s\S]*Call: abap_write\(action: "create_package", args/)
  })

  it("answers a parameter error with the action's help, and refuses a parameter given twice", async () => {
    const w = compact("legacy-adt").abap_write
    await expect(w.handler({ action: "create_package", args: { name: "ZX" } }, {})).rejects.toThrow(
      /Missing required parameter "description"[\s\S]*abap_write\(action: "create_package"\)\n\n/)
    await expect(w.handler({ action: "write", url: "/x", args: { url: "/y" } }, {})).rejects.toThrow(/"url" is given both directly and in args/)
    await expect(w.handler({ action: "write", args: [1] }, {})).rejects.toThrow(/args must be an object/)
  })

  it("runs an action with its parameters in args and rewrites the answer like grouped", async () => {
    const s = compact("governed").sap_system
    expect(Object.keys(s.inputSchema.shape)).toContain("connectionId")
    const r = await s.handler({ action: "systems", connectionId: "DEV" }, { sessionId: "c1" })
    expect(r.content[0].text).toMatch(/governed/i)
    const t = compact("legacy-adt").transport
    await expect(t.handler({ action: "details", args: {} }, {})).rejects.toThrow(/Missing required parameter "transportNumber"/)
  })

  it("uses the run mode's default core: governed has no write/activate, legacy-adt does", () => {
    expect(coreActions("governed")).toEqual(new Set(DEFAULT_CORE.governed))
    const gov = compact("governed")
    expect(Object.keys(gov.abap.inputSchema.shape)).toEqual(expect.arrayContaining(["query", "url", "pattern", "tableName"]))   // search, source, grep, table are core
    expect(gov.abap_write).toBeUndefined()
    const adt = compact("legacy-adt")
    expect(adt.abap_debug.description).toMatch(/^• run_class — /m)
  })

  it("takes ABAP_MCP_CORE, refuses unknown names, and an empty list gives signatures only", () => {
    const t = compact("legacy-adt", { ABAP_MCP_CORE: "abap_write.create_package" }).abap_write
    expect(Object.keys(t.inputSchema.shape)).toContain("parentPackage")
    expect(t.description).toMatch(/^• create_package — /m)
    expect(t.description).toMatch(/^• write\(url, …\) — |^• write\([^)]*\) — /m)
    setEnv({ ABAP_MCP_MODE: "legacy-adt", ABAP_MCP_TOOLS: "compact", ABAP_MCP_CORE: "abap.nope" })
    expect(() => createMcpServer()).toThrow(/"abap.nope", which is not an action/)
    const none = compact("legacy-adt", { ABAP_MCP_CORE: "" })
    for (const tool of Object.values(none)) expect(Object.keys(tool.inputSchema.shape).sort()).toEqual(["about", "action", "args", "connectionId"])
  })

  it("leaves out what the tier cap removes, and adds data.query to the core when data tools are on", () => {
    const capped = compact("legacy-adt", { ABAP_MCP_MAX_TIER: "0" })
    expect(capped.abap_write).toBeUndefined()
    expect(capped.customizing_write).toBeUndefined()
    const data = compact("legacy-adt", { ABAP_MCP_DATA_TOOLS: "1" }).data
    expect(Object.keys(data.inputSchema.shape)).toContain("sql")
    expect(data.description).toMatch(/^• query — /m)
  })

  it("is the same on every build, and stays well under the grouped size in both modes", async () => {
    for (const mode of ["governed", "legacy-adt"]) {
      const a = await listJson(mode, "compact")
      expect(await listJson(mode, "compact")).toBe(a)
      const grouped = await listJson(mode, "grouped")
      expect(a.length).toBeLessThan(30_000)                 // the budget: a new action's text must not push it over
      expect(a.length).toBeLessThan(grouped.length * 0.45)  // at least 55% smaller than grouped
    }
  })
})
