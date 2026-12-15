import { describe, it, expect, vi, beforeEach } from "vitest"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"

// the rows a call touches: controlled per test
const state = { before: [] as Record<string, string>[], after: [] as Record<string, string>[], committed: false }
vi.mock("../src/governance/target", async (orig) => {
  const real = await orig<typeof import("../src/governance/target")>()
  return {
    ...real,
    targetOf: vi.fn(async (_c: unknown, tool: string, args: any) => tool === "customizing_create" ? ({
      table: "T052", view: "V_T052", keys: ["ZTERM", "ZTAGG"], filters: [{ field: "ZTERM", value: "Z045" }], mode: "rows",
      planned: args.rows, imgActivity: "Define Terms of Payment", tcode: "SM30", labels: { ZTAG1: "Days 1" },
    }) : undefined),
    readTarget: vi.fn(async () => state.committed ? state.after : state.before),
    verifyTarget: vi.fn(async () => ({ result: "verified", details: ["every planned field matches"], request: "DEVK900001", tasks: ["DEVK900002"], recorded: 1 })),
  }
})

import { canonical, savePackage, findPackage, approvalState, writeApproval, markUsed, audit, verifyAudit, auditPath, type Package } from "../src/governance/store"
import { wrapServerWithGovernance, normalizePlan } from "../src/governance/gate"
import { runCli } from "../src/cli"
import { listRecords } from "../src/governance/record"

let home: string
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "gov-test-"))
  process.env.ABAP_MCP_HOME = home
  delete process.env.ABAP_MCP_RECORDS
  process.env.ABAP_MCP_APPROVAL = "required"
  state.before = []; state.after = []; state.committed = false
})

const pkgOf = (over: Partial<Package> = {}): Package => ({
  version: 1, created: new Date().toISOString(), expires: new Date(Date.now() + 3600_000).toISOString(),
  connection: "DEV", host: "sap-test.invalid:44300", client: "100", tool: "customizing_create",
  args: { table: "T052", rows: [{ ZTERM: "Z045" }] }, plan: "1 row planned", ...over,
})

describe("store", () => {
  it("canonical JSON ignores key order", () => {
    expect(canonical({ b: 1, a: { d: 2, c: [3, { f: 1, e: 2 }] } })).toBe(canonical({ a: { c: [3, { e: 2, f: 1 }], d: 2 }, b: 1 }))
  })

  it("finds a package by prefix and rejects one edited after saving", () => {
    const h = savePackage(pkgOf())
    expect(findPackage(h.slice(0, 10))?.hash).toBe(h)
    const f = path.join(home, "packages", `${h}.json`)
    const p = JSON.parse(fs.readFileSync(f, "utf8")); p.args.rows[0].ZTERM = "Z099"
    fs.writeFileSync(f, JSON.stringify(p))
    expect(findPackage(h)).toBeUndefined()
  })

  it("approval states: not approved, approved, bad signature, used, expired", () => {
    const p = pkgOf(); const h = savePackage(p)
    expect(approvalState(h, p)).toMatchObject({ ok: false, reason: "not approved" })
    writeApproval(h)
    expect(approvalState(h, p).ok).toBe(true)
    const af = path.join(home, "approvals", `${h}.json`)
    const a = JSON.parse(fs.readFileSync(af, "utf8")); a.user = "someone-else"; fs.writeFileSync(af, JSON.stringify(a))
    expect(approvalState(h, p)).toMatchObject({ ok: false, reason: "bad signature" })
    markUsed(h)
    expect(approvalState(h, p)).toMatchObject({ ok: false, reason: "used" })
    const old = pkgOf({ expires: new Date(Date.now() - 1000).toISOString() }); const h2 = savePackage(old); writeApproval(h2)
    expect(approvalState(h2, old)).toMatchObject({ ok: false, reason: "expired" })
  })

  it("audit chain is intact, and an edited line breaks it", () => {
    audit("a", { n: 1 }); audit("b", { n: 2 }); audit("c", { n: 3 })
    expect(verifyAudit()).toEqual({ lines: 3 })
    const lines = fs.readFileSync(auditPath(), "utf8").split("\n")
    lines[1] = lines[1].replace('"n":2', '"n":9')
    fs.writeFileSync(auditPath(), lines.join("\n"))
    expect(verifyAudit()).toEqual({ lines: 3, broken: 3 })
  })
})

describe("cli approve", () => {
  const io = (answer: string, isTty = true) => { const out: string[] = []; return { out, io: { out: (s: string) => out.push(s), isTty, ask: async () => answer } } }

  it("refuses without a terminal", async () => {
    const h = savePackage(pkgOf())
    const { io: i, out } = io(h.slice(-6), false)
    expect(await runCli(["approve", h], i)).toBe(2)
    expect(out.join("\n")).toMatch(/interactive terminal/)
    expect(approvalState(h, pkgOf()).ok).toBe(false)
  })

  it("needs the hash's last 6 characters", async () => {
    const p = pkgOf(); const h = savePackage(p)
    expect(await runCli(["approve", h], io("y").io)).toBe(1)
    expect(approvalState(h, p).ok).toBe(false)
    const ok = io(h.slice(-6))
    expect(await runCli(["approve", h.slice(0, 12)], ok.io)).toBe(0)
    expect(ok.out.join("\n")).toMatch(/Dry run \(what SAP will do\)/)
    expect(approvalState(h, p).ok).toBe(true)
  })
})

describe("gate", () => {
  function gated(handler = vi.fn(async (args: any) => { if (args.commit) state.committed = true; return { content: [{ type: "text", text: args.commit ? "✅ COMMITTED on DEVK900002 status: ok" : "📋 DRY RUN — 1 row(s) planned\n   run_id: abc 10:11:12" }] } })) {
    const reg: Record<string, any> = {}
    const fake = { registerTool: (n: string, c: any, h: any) => { reg[n] = { c, h } } } as unknown as McpServer
    wrapServerWithGovernance(fake).registerTool("customizing_create", { inputSchema: {} } as never, handler as never)
    return { call: (args: any) => reg.customizing_create.h(args, {}), schema: reg.customizing_create.c.inputSchema, handler }
  }
  const args = { table: "T052", rows: [{ ZTERM: "Z045", ZTAGG: "00", ZTAG1: "045" }], transport: "DEVK900001" }
  const text = (r: any) => r.content.map((c: any) => c.text).join("\n")

  it("adds the package parameter", () => { expect(gated().schema.package).toBeDefined() })

  it("normalizes run ids and times out of the plan", () => {
    expect(normalizePlan("a\n run_id: x\nb 10:11:12\nc")).toBe("a\nc")
  })

  it("a dry run without a request gives no package", async () => {
    const r = await gated().call({ table: "T052", rows: args.rows })
    expect(text(r)).toMatch(/No package yet/)
  })

  it("dry run → approve → commit once → record; a second commit is refused", async () => {
    const g = gated()
    const dry = await g.call(args)
    const hash = text(dry).match(/approve ([0-9a-f]{64})/)![1]
    expect(text(dry)).toMatch(/Z045 00: ZTAG1 045 {2}\(new key\)/)

    const noPkg = await g.call({ ...args, commit: true })
    expect(noPkg.isError).toBe(true)
    const notApproved = await g.call({ ...args, commit: true, package: hash })
    expect(text(notApproved)).toMatch(/has not approved it yet/)

    writeApproval(hash)
    const other = await g.call({ ...args, transport: "DEVK900009", commit: true, package: hash })
    expect(text(other)).toMatch(/differs from approved package/)

    state.after = [{ ZTERM: "Z045", ZTAGG: "00", ZTAG1: "045" }]
    const ok = await g.call({ ...args, commit: true, package: hash })
    expect(ok.isError).toBeUndefined()
    expect(text(ok)).toMatch(/Verification: verified/)
    expect(g.handler.mock.calls.filter(c => c[0].commit === true)).toHaveLength(1)
    const recs = listRecords()
    expect(recs).toHaveLength(1)
    const md = fs.readFileSync(recs[0], "utf8")
    expect(md).toMatch(/Define Terms of Payment/)
    expect(md).toMatch(/\| ZTAG1 \| Days 1 \| +\| 045 \|/)
    expect(md).toMatch(new RegExp(`Package: \`${hash}\``))

    const again = await g.call({ ...args, commit: true, package: hash })
    expect(text(again)).toMatch(/already ran/)
    expect(verifyAudit().broken).toBeUndefined()
  })

  it("refuses when the rows changed after the approval", async () => {
    const g = gated()
    const hash = text(await g.call(args)).match(/approve ([0-9a-f]{64})/)![1]
    writeApproval(hash)
    state.before = [{ ZTERM: "Z045", ZTAGG: "00", ZTAG1: "030" }]   // someone created Z045 meanwhile
    const r = await g.call({ ...args, commit: true, package: hash })
    expect(text(r)).toMatch(/SAP changed since package/)
    expect(g.handler.mock.calls.filter(c => c[0].commit === true)).toHaveLength(0)
  })

  it("without approval or records the commit passes straight through", async () => {
    delete process.env.ABAP_MCP_APPROVAL
    process.env.ABAP_MCP_RECORD = "off"
    const g = gated()
    const r = await g.call({ ...args, commit: true })
    expect(text(r)).toMatch(/COMMITTED/)
    expect(listRecords()).toHaveLength(0)
    delete process.env.ABAP_MCP_RECORD
  })
})
