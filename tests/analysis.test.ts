import { describe, it, expect, vi, beforeEach } from "vitest"
import {
  handleWhereUsed,
  handleVersionHistory,
  handleAnalyzeDump,
  handleCheckInactiveObjects,
} from "../src/tools/analysis"

vi.mock("../src/connections", () => ({ ensureConnected: vi.fn(), getHeldLock: vi.fn(), trackLock: vi.fn(), forgetLock: vi.fn() }))
import { ensureConnected } from "../src/connections"

const mockClient = {
  usageReferences: vi.fn(),
  usageReferenceSnippets: vi.fn(),
  revisions: vi.fn(),
  dumps: vi.fn(),
  inactiveObjects: vi.fn(),
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(ensureConnected).mockResolvedValue(mockClient as any)
})

// ─── where_used ───────────────────────────────────────────────────────────────

describe("where_used", () => {
  it("returns snippet-based locations when available", async () => {
    mockClient.usageReferences.mockResolvedValue([{ "adtcore:name": "ZPROG", uri: "/url" }])
    mockClient.usageReferenceSnippets.mockResolvedValue([{
      snippets: [{
        uri: { uri: "/sap/bc/adt/programs/ZPROG/source/main", start: { line: 42 } },
        content: "  CALL FUNCTION 'Z_GET_DATA'."
      }]
    }])
    const result = await handleWhereUsed({ url: "/url" })
    const text = result.content[0].text
    expect(text).toContain(":42")
    expect(text).toContain("Z_GET_DATA")
    expect(text).toContain("Found 1 usage location(s)")
  })

  it("falls back to reference list when snippets fail", async () => {
    mockClient.usageReferences.mockResolvedValue([
      { "adtcore:name": "ZPROG", "adtcore:type": "PROG", uri: "/sap/bc/adt/programs/ZPROG" }
    ])
    mockClient.usageReferenceSnippets.mockRejectedValue(new Error("not supported"))
    const result = await handleWhereUsed({ url: "/url" })
    expect(result.content[0].text).toContain("ZPROG")
    expect(result.content[0].text).toContain("Found 1 usage reference(s)")
  })

  it("returns not-found when no references", async () => {
    mockClient.usageReferences.mockResolvedValue([])
    const result = await handleWhereUsed({ url: "/url" })
    expect(result.content[0].text).toContain("No usages found")
  })
})

// ─── version_history ──────────────────────────────────────────────────────────

describe("version_history", () => {
  it("returns formatted revision list", async () => {
    mockClient.revisions.mockResolvedValue([
      { version: "000002", date: "2024-01-15", author: "BASIS", versionTitle: "Added filter" },
      { version: "000001", date: "2024-01-10", author: "DEV01", versionTitle: "Initial" }
    ])
    const result = await handleVersionHistory({ url: "/url" })
    const text = result.content[0].text
    expect(text).toContain("000002")
    expect(text).toContain("BASIS")
    expect(text).toContain("Added filter")
    expect(text).toContain("Version history (2 revision(s))")
  })

  it("returns no-history message when empty", async () => {
    mockClient.revisions.mockResolvedValue([])
    const result = await handleVersionHistory({ url: "/url" })
    expect(result.content[0].text).toContain("No version history found")
  })
})

// ─── analyze_dump ─────────────────────────────────────────────────────────────

describe("analyze_dump", () => {
  it("returns formatted dump list", async () => {
    mockClient.dumps.mockResolvedValue({
      dumps: [{
        id: "DUMP001",
        text: "Short dump title",
        type: "ABAP_RUNTIME_ERROR",
        categories: [{ term: "Basis", label: "Basis" }],
        author: "BTCH",
        links: []
      }]
    })
    const result = await handleAnalyzeDump({})
    const text = result.content[0].text
    expect(text).toContain("DUMP001")
    expect(text).toContain("Short dump title")
    expect(text).toContain("• Basis (BTCH)")   // plain-text entries: category and author
  })

  it("keeps only the header of ADT's HTML dump text, newest first, with a limit", async () => {
    const html = (err: string, prog: string, when: string) =>
      `<p><a class="showInRuntimeViewerLink" href="adt://X">Show in Runtime Error Viewer</a></p><h4>Contents</h4>` +
      `<table cellspacing="3"><tr><td><b>Short Text&nbsp;</b></td><td nowrap> Error when inserting &amp; changing a row </td></tr>` +
      `<tr><td><b>Runtime Error&nbsp;</b></td><td nowrap> ${err} </td></tr><tr><td><b>Program&nbsp;</b></td><td nowrap> ${prog} </td></tr>` +
      `<tr><td><b>Date/Time&nbsp;</b></td><td nowrap> ${when} (System) </td></tr><tr><td><b>User&nbsp;</b></td><td nowrap> GEERT </td></tr>` +
      `<tr><td><b>Client&nbsp;</b></td><td nowrap> 250 </td></tr></table><h4>What happened?</h4>${"x".repeat(5000)}`
    mockClient.dumps.mockResolvedValue({ dumps: [
      { id: "/sap/bc/adt/vit/runtime/dumps/20261229100000host", text: html("TIME_OUT", "ZOLD", "29.12.2026 10:00:00"), type: "", categories: [] },
      { id: "/sap/bc/adt/vit/runtime/dumps/20261230230105host", text: html("ITAB_ILLEGAL_SORT_ORDER", "%_T00VTJ", "30.12.2026 23:01:05"), type: "", categories: [] },
      { id: "/sap/bc/adt/vit/runtime/dumps/20261230120000host", text: html("TIME_OUT", "ZMID", "30.12.2026 12:00:00"), type: "", categories: [] },
    ] })
    const text = (await handleAnalyzeDump({ limit: 2 })).content[0].text
    expect(text).toContain("Runtime dumps: 3, newest 2 shown")
    expect(text).toContain("By error: TIME_OUT 2, ITAB_ILLEGAL_SORT_ORDER 1")
    expect(text).toContain("• 30.12.2026 23:01:05 ITAB_ILLEGAL_SORT_ORDER in %_T00VTJ (GEERT, client 250)")
    expect(text).toContain("Error when inserting & changing a row")
    expect(text.indexOf("%_T00VTJ")).toBeLessThan(text.indexOf("ZMID"))
    expect(text).not.toContain("ZOLD")
    expect(text).toContain("1 more not shown")
    expect(text).not.toMatch(/<|xxxx/)
    expect(text.length).toBeLessThan(900)
  })

  it("returns no-dumps message when list is empty", async () => {
    mockClient.dumps.mockResolvedValue({ dumps: [] })
    const result = await handleAnalyzeDump({})
    expect(result.content[0].text).toContain("No runtime dumps found")
  })
})

// ─── check_inactive_objects ───────────────────────────────────────────────────

describe("check_inactive_objects", () => {
  it("returns list of inactive objects", async () => {
    mockClient.inactiveObjects.mockResolvedValue([{
      object: {
        "adtcore:type": "PROG/P",
        "adtcore:name": "ZPROG",
        "adtcore:uri": "/sap/bc/adt/programs/ZPROG",
        "adtcore:parentUri": "/sap/bc/adt/packages/ZDEV",
        user: "BASIS",
        deleted: false
      }
    }])
    const result = await handleCheckInactiveObjects({})
    const text = result.content[0].text
    expect(text).toContain("ZPROG")
    expect(text).toContain("PROG/P")
    expect(text).toContain("1 inactive object(s)")
  })

  it("returns clean message when all objects are active", async () => {
    mockClient.inactiveObjects.mockResolvedValue([])
    const result = await handleCheckInactiveObjects({})
    expect(result.content[0].text).toContain("No inactive objects")
  })
})
