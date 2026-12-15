import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { EventEmitter } from "events"

// No SAP here. Any ADT client construction throws, so a test that reaches one fails loudly.
const adtConstructed = vi.hoisted(() => ({ n: 0 }))
vi.mock("abap-adt-api", () => ({
  session_types: { stateful: "stateful" },
  createSSLConfig: () => ({}),
  ADTClient: class { constructor() { adtConstructed.n++; throw new Error("ADT client constructed") } },
}))

// The engine's HTTP endpoint: https.request answers every call with a canned engine response.
const engineReply = vi.hoisted(() => ({ status: 200, body: "" as string | ((req: string) => string), requests: [] as string[] }))
vi.mock("https", () => ({
  default: { request: fakeRequest },
  request: fakeRequest,
}))
function fakeRequest(_opts: unknown, cb: (res: EventEmitter & { statusCode: number; headers: Record<string, string> }) => void) {
  const req = new EventEmitter() as EventEmitter & { setTimeout: () => void; end: (b: string) => void }
  req.setTimeout = () => {}
  req.end = (body: string) => {
    engineReply.requests.push(body)
    const res = new EventEmitter() as EventEmitter & { statusCode: number; headers: Record<string, string> }
    res.statusCode = engineReply.status
    res.headers = { "content-type": "application/json" }
    cb(res)
    const text = typeof engineReply.body === "function" ? engineReply.body(body) : engineReply.body
    res.emit("data", Buffer.from(text))
    res.emit("end")
  }
  return req
}

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { serverMode, resetServerModeForTests, assertGovernedLogon, GOVERNED_TOOLS } from "../src/mode"
import { createMcpServer } from "../src/server"
import { ensureConnected, newIsolatedClient, runInSession } from "../src/connections"
import { ensureEngineClass, callEngine } from "../src/tools/customizingEngine"
import { ENGINE_VERSION } from "../src/abap/zcl_mcp_cust_engine"

const GOVERNED = [
  "connected_systems", "customizing_engine_ping", "customizing_status", "hana_memory_report",
  "abap_memory_report", "retail_listing", "customizing_selftest",
  "customizing_describe", "customizing_read", "customizing_diff", "customizing_plan_change",
  "list_all_transports", "get_transport_for_object", "customizing_apply", "customizing_create",
  "org_copy", "transport_move", "img_search", "site_copy",
  "customizing_records", "retail_check", "retail_assortment", "retail_merchcat", "retail_article", "retail_build",
  "bw_capabilities", "bw_list", "bw_read", "bw_where_used", "bw_create", "bw_change", "bw_activate", "bw_delete",
  "search_abap_objects", "get_abap_object_info", "get_abap_object_lines", "get_abap_batch_lines", "search_abap_object_lines",
  "where_used", "version_history", "browse_package", "get_text_elements", "check_inactive_objects",
  "search_database_tables", "describe_database_table", "syntax_check", "analyze_dump",
].sort()

/** A plausible engine answer per operation, so each governed tool runs to its end. */
function engineByOperation(req: string): string {
  const op = (JSON.parse(req) as { operation: string }).operation
  if (op === "ddic_describe") return JSON.stringify({ STATUS: "ok", VERSION: ENGINE_VERSION, MESSAGES: [], DATA_JSON: JSON.stringify({
    INPUT: "T001W", ROOT_TABLE: "T001W", TABLES: ["T001W"], TRANSPORT_OBJECT: "TABU", TRANSPORT_NAME: "T001W",
    CONTFLAG: "C", TABCLASS: "TRANSP", MAINFLAG: "X", FIELDS: [{ FIELDNAME: "WERKS", KEYFLAG: "X", DATATYPE: "CHAR", LENG: "000004" }] }) })
  if (op === "read") return JSON.stringify({ STATUS: "ok", VERSION: ENGINE_VERSION, MESSAGES: [],
    DATA_JSON: JSON.stringify({ COLUMNS: ["WERKS", "NAME1"], ROWS: [{ WERKS: "1000", NAME1: "Plant" }], MORE: false }) })
  if (op === "ping") return JSON.stringify({ STATUS: "ok", VERSION: ENGINE_VERSION, MESSAGES: [], DATA_JSON: JSON.stringify({ HAS_ORG_COPY: "X" }) })
  if (op === "org_copy") return JSON.stringify({ STATUS: "ok", VERSION: ENGINE_VERSION, DRY_RUN: "X", MESSAGES: [],
    DATA_JSON: JSON.stringify([{ TABNAME: "T001W", TEXT: "Plants" }]) })
  if (op === "retest_scope") return JSON.stringify({ STATUS: "ok", VERSION: ENGINE_VERSION, MESSAGES: [],
    DATA_JSON: JSON.stringify({ DOMAIN: "WERKS", CANDIDATES: 1, TABLES: [{ TAB: "T024E", FIELD: "WERKS", CLS: "C", COUNTED: "X", SRC: 1, TGT: 0 }] }) })
  if (op === "dependencies") return JSON.stringify({ STATUS: "ok", VERSION: ENGINE_VERSION, MESSAGES: [], DATA_JSON: JSON.stringify({
    COVERED: ["A1T", "A1", "B1"], REQUESTS: [
      { TRKORR: "A1", TRFUNCTION: "K", TRSTATUS: "D", STRKORR: "", AS4USER: "U", TARSYSTEM: "QAS", CLIENT: "", TEXT: "" },
      { TRKORR: "A1T", TRFUNCTION: "S", TRSTATUS: "D", STRKORR: "A1", AS4USER: "U", TARSYSTEM: "", CLIENT: "", TEXT: "" },
      { TRKORR: "B1", TRFUNCTION: "K", TRSTATUS: "D", STRKORR: "", AS4USER: "U", TARSYSTEM: "QAS", CLIENT: "", TEXT: "" }],
    ENTRIES: [], FUNCTIONS: [] }) })
  if (op === "img_search") return JSON.stringify({ STATUS: "ok", VERSION: ENGINE_VERSION, MESSAGES: [],
    DATA_JSON: JSON.stringify([{ ACTIVITY: "SIMG_PLANT", TEXT: "Define plant", OBJECTTYPE: "V", OBJECTNAME: "V_T001W", TCODE: "SM30" }]) })
  if (op === "transport_info") return JSON.stringify({ STATUS: "ok", VERSION: ENGINE_VERSION, MESSAGES: [],
    DATA_JSON: JSON.stringify({ PGMID: "R3TR", OBJ_TYPE: "PROG", OBJ_NAME: "ZREPORT", EXISTS: "X", DEVCLASS: "$TMP" }) })
  return JSON.stringify({ STATUS: "ok", VERSION: ENGINE_VERSION, DATA_JSON: "[]", MESSAGES: [] })
}

const ADT_REFUSAL = "Calling ADT for X on DEV stopped: this server runs in governed mode, which makes no ADT calls. " +
  "Use SAP's ADT MCP server for code work, or run this server with ABAP_MCP_MODE=legacy-adt."

function toolsOf(server: McpServer): Record<string, { handler: (args: unknown, extra: unknown) => Promise<{ content: { text: string }[] }> }> {
  return (server as unknown as { _registeredTools: never })._registeredTools
}

function setMode(m: string | undefined) {
  if (m === undefined) delete process.env.ABAP_MCP_MODE
  else process.env.ABAP_MCP_MODE = m
  resetServerModeForTests()
}

// These tests look at the per-tool layer under the groups (toolGroups.test.ts covers the groups).
process.env.ABAP_MCP_TOOLS = "legacy"

beforeEach(() => {
  adtConstructed.n = 0
  engineReply.status = 200
  engineReply.requests = []
  engineReply.body = () => JSON.stringify({ STATUS: "ok", VERSION: ENGINE_VERSION, DATA_JSON: "[]", MESSAGES: [] })
  vi.spyOn(console, "log").mockImplementation(() => {})
})
afterEach(() => { setMode(undefined); vi.restoreAllMocks() })

describe("mode switch", () => {
  it("defaults to governed", () => {
    setMode(undefined)
    expect(serverMode()).toBe("governed")
  })

  it("takes direct, the name before 2.1, as legacy-adt", () => {
    setMode("direct")
    expect(serverMode()).toBe("legacy-adt")
    setMode("Legacy-ADT")
    expect(serverMode()).toBe("legacy-adt")
  })

  it("reads ABAP_MCP_MODE", () => {
    setMode("governed")
    expect(serverMode()).toBe("governed")
  })

  it("refuses an unknown value with what, why and what to do", () => {
    setMode("sandbox")
    expect(() => serverMode()).toThrow(/Reading the server mode stopped: ABAP_MCP_MODE is "sandbox", and the only modes are "governed" and "legacy-adt"\. Set it to/)
  })

  it("lets the environment variable win over the config file", async () => {
    vi.resetModules()
    vi.doMock("../src/config", () => ({ loadConfig: () => ({ connections: [], server: { mode: "governed" } }) }))
    const fresh = await import("../src/mode")
    delete process.env.ABAP_MCP_MODE
    fresh.resetServerModeForTests()
    expect(fresh.serverMode()).toBe("governed")           // from the file
    process.env.ABAP_MCP_MODE = "legacy-adt"
    fresh.resetServerModeForTests()
    expect(fresh.serverMode()).toBe("legacy-adt")         // env wins
    vi.doUnmock("../src/config")
    vi.resetModules()
  })
})

describe("tool set", () => {
  it("governed mode registers exactly the engine-only tools", () => {
    setMode("governed")
    const names = Object.keys(toolsOf(createMcpServer())).sort()
    expect(names).toEqual(GOVERNED)
    expect([...GOVERNED_TOOLS].sort()).toEqual(GOVERNED)
  })

  it("legacy-adt mode registers the full set, a superset of the governed one", () => {
    setMode("legacy-adt")
    const direct = Object.keys(toolsOf(createMcpServer()))
    expect(direct.length).toBeGreaterThan(50)
    for (const t of GOVERNED) expect(direct).toContain(t)
    for (const t of ["write_abap_object_source", "engine_deploy", "customizing_engine_bootstrap", "customizing_apply"]) expect(direct).toContain(t)
  })

  it("governed mode is what an unset mode registers, and direct still means legacy-adt", () => {
    setMode(undefined)
    expect(Object.keys(toolsOf(createMcpServer())).sort()).toEqual(GOVERNED)
    setMode("legacy-adt")
    const legacy = Object.keys(toolsOf(createMcpServer())).sort()
    setMode("direct")
    expect(Object.keys(toolsOf(createMcpServer())).sort()).toEqual(legacy)
  })
})

describe("ADT guard in governed mode", () => {
  it("ensureConnected refuses with the three-part message and builds no client", async () => {
    setMode("governed")
    await expect(ensureConnected("DEV")).rejects.toThrow(
      "Calling ADT for this call on DEV stopped: this server runs in governed mode, which makes no ADT calls. " +
      "Use SAP's ADT MCP server for code work, or run this server with ABAP_MCP_MODE=legacy-adt.")
    expect(adtConstructed.n).toBe(0)
  })

  it("newIsolatedClient refuses the same way", async () => {
    setMode("governed")
    await expect(newIsolatedClient("DEV", 1000)).rejects.toThrow(ADT_REFUSAL.replace("for X", "for this call"))
    expect(adtConstructed.n).toBe(0)
  })

  it("names the tool that was running", async () => {
    setMode("governed")
    // A governed tool never calls ADT, so run the guard inside a tool's scope by hand.
    await expect(runInSession("s1", () => ensureConnected("DEV"), "retail_listing"))
      .rejects.toThrow("Calling ADT for retail_listing on DEV stopped:")
  })

  it("no governed tool constructs an ADT client", async () => {
    setMode("governed")
    engineReply.body = engineByOperation
    const tools = toolsOf(createMcpServer())
    const diff = { objectName: "T001W", keyField: "WERKS", sourceKey: "1000", targetKey: "2000" }
    const args: Record<string, unknown> = {
      customizing_status: { runId: "R1" },
      retail_listing: { items: [{ product: "P1", assortment: "A1" }] },   // autoDeploy defaults to true
      customizing_selftest: {},                                           // autoDeploy defaults to true
      customizing_describe: { objectName: "V_T001W" },
      customizing_read: { objectName: "T001W", keyField: "WERKS", keyValue: "1000" },
      customizing_diff: diff,
      customizing_plan_change: diff,
      list_all_transports: {},
      get_transport_for_object: { url: "/sap/bc/adt/programs/programs/zreport" },
      customizing_apply: { table: "T001W", keyField: "WERKS", sourceKey: "1000", targetKey: "2000" },
      customizing_create: { table: "T001W", rows: [{ WERKS: "2000", NAME1: "New" }] },
      org_copy: { orgUnit: "WERKS", sourceKey: "1000", targetKey: "2000" },
      transport_move: { from: "A1T", to: "B1" },
      img_search: { keyword: "plant" },
      bw_capabilities: {}, bw_list: { type: "IOBJ" }, bw_read: { type: "IOBJ", name: "ZX" }, bw_where_used: { type: "IOBJ", name: "ZX" },
      bw_create: { type: "IOBJ", name: "ZX", definition: { details: { TYPE: "CHA" } } }, bw_change: { type: "IOBJ", name: "ZX" },
      bw_activate: { type: "IOBJ", name: "ZX" }, bw_delete: { type: "IOBJ", name: "ZX" },
      search_abap_objects: { query: "ZCL*" }, get_abap_object_info: { url: "/sap/bc/adt/oo/classes/zcl_x" },
      get_abap_object_lines: { url: "/sap/bc/adt/programs/programs/zreport/source/main" },
      get_abap_batch_lines: { urls: ["/sap/bc/adt/programs/programs/zreport"] },
      search_abap_object_lines: { url: "/sap/bc/adt/programs/programs/zreport", pattern: "select" },
      where_used: { url: "/sap/bc/adt/oo/classes/zcl_x" }, version_history: { url: "/sap/bc/adt/oo/classes/zcl_x" },
      browse_package: { packageName: "ZPKG" }, get_text_elements: { objectType: "PROG/P", objectName: "ZREPORT" },
      search_database_tables: { keyword: "plant" }, describe_database_table: { tableName: "T001W" },
      syntax_check: { url: "/sap/bc/adt/programs/programs/zreport/source/main", source: "REPORT zreport." },
    }
    for (const name of GOVERNED) {
      const r = await tools[name].handler(args[name] ?? {}, { sessionId: "s1" })
      expect(r.content[0].text, name).not.toMatch(/ADT client constructed|governed mode, which makes no ADT calls/)
      if (name === "org_copy") expect(r.content[0].text).toContain("RETEST FIRST — source has rows, target has none: 1")
      if (name === "img_search") expect(r.content[0].text).toContain("SIMG_PLANT")
    }
    expect(adtConstructed.n).toBe(0)
    expect(engineReply.requests.length).toBeGreaterThan(0)   // they did reach the engine's endpoint
  })

  it("a legacy-adt run of an ADT tool does build a client", async () => {
    setMode("legacy-adt")
    await expect(ensureConnected("DEV")).rejects.toThrow("ADT client constructed")
    expect(adtConstructed.n).toBe(1)
  })

  it("connected_systems states the mode on its first line", async () => {
    setMode("governed")
    const r = await toolsOf(createMcpServer()).connected_systems.handler({}, { sessionId: "s1" })
    expect(r.content[0].text.split("\n")[0]).toMatch(/^Mode: governed/)
    setMode("legacy-adt")
    const d = await toolsOf(createMcpServer()).connected_systems.handler({}, { sessionId: "s1" })
    expect(d.content[0].text.split("\n")[0]).toMatch(/^Mode: legacy-adt/)
  })
})

describe("engine installation in governed mode", () => {
  it("ensureEngineClass makes no ADT call and deploys nothing", async () => {
    setMode("governed")
    const r = await ensureEngineClass("DEV")
    expect(r.changed).toBe(false)
    expect(r.action).toMatch(/^governed mode: the engine is installed by abapGit or transport/)
    expect(adtConstructed.n).toBe(0)
  })

  it("a missing engine names both ways to install it", async () => {
    setMode("governed")
    engineReply.status = 404
    engineReply.body = "<html>Not found</html>"
    await expect(callEngine("DEV", { operation: "ping" })).rejects.toThrow(/Install it with abapGit, or transport it from a system where it was deployed in legacy-adt mode/)
  })

  it("the ping reports a wrong version with the two routes, not the bootstrap tool", async () => {
    setMode("governed")
    engineReply.body = () => JSON.stringify({ STATUS: "ok", VERSION: "0.0.1", MESSAGES: [] })
    const r = await toolsOf(createMcpServer()).customizing_engine_ping.handler({}, { sessionId: "s1" })
    expect(r.content[0].text).toContain("Install it with abapGit")
    expect(r.content[0].text).not.toContain("customizing_engine_bootstrap")
  })

  it("legacy-adt mode keeps the old wording for a missing engine", async () => {
    setMode("legacy-adt")
    engineReply.status = 404
    engineReply.body = "<html>Not found</html>"
    await expect(callEngine("DEV", { operation: "ping" })).rejects.toThrow(/^Engine HTTP 404: <html>Not found<\/html>$/)
  })
})

describe("rule 4: own users only", () => {
  it("refuses a shared connection in governed mode, naming it", () => {
    setMode("governed")
    expect(() => assertGovernedLogon([{ id: "S4", logon: "per-user" }, { id: "CAR" }])).toThrow(
      'Starting the HTTP server in governed mode stopped: connection CAR logs on with one shared SAP user, ' +
      'and in governed mode every call must run as the person making it. Set "logon": "per-user" on it in connections.json')
  })

  it("accepts per-user connections", () => {
    setMode("governed")
    expect(() => assertGovernedLogon([{ id: "S4", logon: "per-user" }, { id: "CAR", logon: "per-user" }])).not.toThrow()
  })

  it("does not apply in legacy-adt mode", () => {
    setMode("legacy-adt")
    expect(() => assertGovernedLogon([{ id: "S4" }])).not.toThrow()
  })
})
