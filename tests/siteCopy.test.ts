/**
 * customizing_write(action: "site_copy"): the step logic, with the engine mocked.
 * The engine side (ZCL_MCP_SITE_ENGINE) was tested live on S4; see docs/specs/002-site-copy.md.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

const calls: Array<Record<string, unknown>> = []
let state: Record<string, unknown> = {}

vi.mock("../src/tools/customizingEngine", () => ({
  isRunStillGoing: (s?: string) => s === "pending" || s === "running",
  ensureEngineClass: async () => ({ changed: false, action: "" }),
  resolveCustomizingTransport: async () => ({ transport: "DEVK900999" }),
  callEngine: async (_c: string, body: Record<string, unknown>) => {
    calls.push(body)
    const op = body.operation
    if (op === "site_check") return { STATUS: "ok", MESSAGES: state.problems ?? [], DATA_JSON: JSON.stringify(state.check) }
    if (op === "org_copy") {
      if (body.commit === "X") { (state.check as Record<string, unknown>).NEW_EXISTS = true; return { STATUS: "ok", TRANSPORT: "DEVK900500" } }
      return { STATUS: "ok", ROWS_PLANNED: 385 }
    }
    if (op === "create") return { STATUS: "ok", TRANSPORT: body.transport }
    if (op === "retail_assortment") return { STATUS: "ok", DATA_JSON: JSON.stringify({ OBJECT: body.assortment, PLANNED: ["Merchandise category 0101 at assortment grade 1 (WRS6)"], RESULT: "written" }) }
    if (op === "site_copy_std") return { STATUS: "ok", MESSAGES: ["S RFM_SITE_MASTER 020: Business partner NEW1 is created"] }
    if (op === "site_parity") return { STATUS: "ok", DATA_JSON: JSON.stringify({ CHECKED: 10, SKIPPED: 0, COMPLETE: true, EQUAL: 5, NOTES: [],
      DIFFERING: [{ TABLE: "T320", FIELD: "WERKS", CLASS: "C", REF: 2, NEW: 0, FLAG: false },
                  { TABLE: "ZTAB", FIELD: "WERKS", CLASS: "C", REF: 1, NEW: 0, FLAG: true }] }) }
    return { STATUS: "error", MESSAGES: [`unexpected ${String(op)}`] }
  },
}))

import { handleSiteCopy, explainDifference, patchedT001w } from "../src/tools/siteCopy"

const row = (o: Record<string, string>) => Object.entries(o).map(([FIELD, VALUE]) => ({ FIELD, VALUE }))
const freshCheck = () => ({
  REF_EXISTS: true, REF_VLFKZ: "A", REF_KUNNR: "REF1", REF_NAME: "Ref", REF_BETRP: "ZSTO", REF_PROFILE: false,
  BP_GROUPING: "S110", ROLE_GROUPING: "S_CUST", STD_COPY: true, STD_ADDRESS: true,
  NEW_EXISTS: false, NEW_VLFKZ: "", NEW_KUNNR: "", NEW_NAME: "", NEW_BWKEY: "", NEW_ADRNR: "", NEW_ADR_GROUP: "",
  NEW_PROFILE: false, NEW_BP: false, NEW_KNA1: false, NEW_KNA1_ADRNR: "", NEW_KNA1_WERKS: "", NEW_WRF1: false, NEW_WRS1: false,
  PROFILE_ROW: row({ WERKS: "NEW1", BETRP: "ZSTO" }),
  T001W_ROW: row({ MANDT: "100", WERKS: "NEW1", NAME1: "Ref", STRAS: "Site REF1", VLFKZ: "A" }),
})
const text = async (a: Parameters<typeof handleSiteCopy>[0]) => (await handleSiteCopy(a)).content[0].text

beforeEach(() => { calls.length = 0; state = { check: freshCheck() } })

describe("site_copy", () => {
  it("dry run: plans every step and writes nothing", async () => {
    const t = await text({ connectionId: "S4", refSite: "ref1", sites: [{ site: "new1", name: "New site" }] })
    expect(t).toContain("DRY RUN")
    expect(t).toContain("would copy plant REF1 to NEW1 with 385 dependent customizing tables")
    expect(t).toContain("business partner NEW1 (grouping S110, roles S_CUST)")
    expect(calls.every(c => c.commit !== "X")).toBe(true)
    expect(calls.map(c => c.operation)).not.toContain("site_copy_std")
  })

  it("commit without createTransport stops before copying the plant", async () => {
    const t = await text({ connectionId: "S4", refSite: "REF1", sites: [{ site: "NEW1", name: "New site" }], commit: true })
    expect(t).toContain("run again with createTransport: true")
    expect(calls.find(c => c.operation === "org_copy")).toBeUndefined()
  })

  it("commit: plant, name, profile, standard copy and parity, the site data on the copier's request", async () => {
    const t = await text({ connectionId: "S4", refSite: "REF1", sites: [{ site: "NEW1", name: "New site" }], commit: true, createTransport: true })
    const ops = calls.map(c => c.operation)
    expect(ops).toEqual(["site_check", "org_copy", "site_check", "create", "create", "site_copy_std", "retail_assortment", "site_parity"])
    expect(calls.find(c => c.operation === "retail_assortment")).toMatchObject({ assortment: "NEW1", ref_assortment: "REF1", commit: "X" })
    expect(t).toContain("4. Assortment categories: ✓ 1 merchandise category of assortment REF1")
    const creates = calls.filter(c => c.operation === "create")
    expect(creates.map(c => c.table)).toEqual(["T001W", "RFM_SITE_C_WRF1"])
    expect(creates.every(c => c.transport === "DEVK900500" && c.transport_object === "TABU")).toBe(true)
    const t001w = JSON.parse(String(creates[0].rows_json))[0]
    expect(t001w).toContainEqual({ FIELD: "NAME1", VALUE: "New site" })
    expect(t001w).toContainEqual({ FIELD: "STRAS", VALUE: "Site NEW1" })   // reference number replaced
    expect(creates[0].only_missing).toBe("")                                // updates the copied row
    expect(creates[1].only_missing).toBe("X")
    expect(t).toContain("⚠ ZTAB.WERKS")
    expect(t).toContain("· T320.WERKS")
    expect(t).toContain("1 unexpected")
  })

  it("a finished site is left alone: no writes, only the comparison", async () => {
    state.check = { ...freshCheck(), NEW_EXISTS: true, NEW_KUNNR: "NEW1", NEW_WRF1: true, NEW_PROFILE: true,
                    NEW_ADRNR: "0000000042", NEW_KNA1_ADRNR: "0000000042", NEW_NAME: "New site" }
    const t = await text({ connectionId: "S4", refSite: "REF1", sites: [{ site: "NEW1", name: "New site" }], commit: true, createTransport: true })
    expect(calls.map(c => c.operation)).toEqual(["site_check", "retail_assortment", "site_parity"])
    expect(t).toContain("already a retail site")
    expect(t).not.toContain("To apply")
  })

  it("stops on a reference that is not a retail site, and on bad input", async () => {
    state.problems = ["Reference REF1 is a plant, not a retail site (T001W-VLFKZ is blank)."]
    expect(await text({ connectionId: "S4", refSite: "REF1", sites: [{ site: "NEW1", name: "N" }], commit: true, createTransport: true }))
      .toContain("Nothing was done for this site.")
    expect(calls.map(c => c.operation)).toEqual(["site_check"])
    expect(await text({ connectionId: "S4", refSite: "REF1", sites: [{ site: "REF1", name: "N" }] })).toContain("the reference site itself")
    expect(await text({ connectionId: "S4", refSite: "REF1", sites: [{ site: "NEW1", name: "" }] })).toContain("each with a site number and a name")
  })
})

describe("site_copy helpers", () => {
  it("explains the expected differences only", () => {
    const d = (TABLE: string, REF: number, NEW: number) => ({ TABLE, FIELD: "X", CLASS: "A", REF, NEW, FLAG: true })
    expect(explainDifference(d("T320", 2, 0), ["T320"])).toMatch(/skipTables/)
    expect(explainDifference(d("WLK1", 52, 0), [])).toMatch(/retail_listing/)
    expect(explainDifference(d("KNVV", 0, 1), [])).toMatch(/sales area/)
    expect(explainDifference(d("KNVV", 1, 0), [])).toBeUndefined()
    expect(explainDifference(d("RFM_SITE_C_WRF1", 0, 1), [])).toMatch(/plant profile/)
    expect(explainDifference(d("WRF1", 1, 0), [])).toBeUndefined()
    expect(explainDifference(d("WSOF", 2, 0), [])).toMatch(/listing/)
    expect(explainDifference(d("CKMLV", 1, 0), [])).toMatch(/material ledger/)
  })

  it("patches name and address, keeps the rest, and says when nothing changes", () => {
    const r = row({ WERKS: "NEW1", NAME1: "Ref", STRAS: "Main 1", ORT01: "Joburg" })
    const p = patchedT001w(r, { site: "NEW1", name: "New", city: "Cape Town" }, "REF1", "Main 1")!
    expect(p).toContainEqual({ FIELD: "NAME1", VALUE: "New" })
    expect(p).toContainEqual({ FIELD: "STRAS", VALUE: "Main 1" })          // no reference number in it: kept
    expect(p).toContainEqual({ FIELD: "ORT01", VALUE: "Cape Town" })
    expect(patchedT001w(row({ NAME1: "New" }), { site: "NEW1", name: "New" }, "REF1", "Main 1")).toBeUndefined()
    expect(patchedT001w(r, { site: "NEW1", name: "x".repeat(40) }, "REF1", "")!.find(f => f.FIELD === "NAME1")!.VALUE).toHaveLength(30)
  })
})
