/**
 * The retail actions (retail_check, retail_assortment, retail_merchcat, retail_article) with the
 * engine mocked. The engine side (ZCL_MCP_RETAIL_ENGINE) was tested live on S4; see
 * docs/specs/003-retail-automation.md.
 */
import { describe, it, expect, beforeEach, vi } from "vitest"

const calls: Array<Record<string, unknown>> = []
let reply: (body: Record<string, unknown>) => Record<string, unknown> = () => ({ STATUS: "ok" })

vi.mock("../src/tools/customizingEngine", () => ({
  ensureEngineClass: async () => ({ changed: false, action: "" }),
  callEngine: async (_c: string, body: Record<string, unknown>) => { calls.push(body); return reply(body) },
}))

import { handleRetailCheck, handleRetailAssortment, handleRetailMerchCat, handleRetailArticle, formatFindings, eanCheckOk, type Finding } from "../src/tools/retail"

const text = async (p: Promise<{ content: { text: string }[] }>) => (await p).content[0].text
const f = (LEVEL: Finding["LEVEL"], TEXT: string, FIX = ""): Finding => ({ LEVEL, AREA: "LISTING", OBJECT: "1 in A", CHECK: "X", TEXT, FIX })

beforeEach(() => { calls.length = 0; reply = () => ({ STATUS: "ok" }) })

describe("retail_check", () => {
  it("sends the lists comma-separated and shows problems before what passed", async () => {
    reply = () => ({ STATUS: "ok", DATA_JSON: JSON.stringify([f("OK", "fine"), f("E", "no sales view", "MM42"), f("W", "careful")]) })
    const t = await text(handleRetailCheck({ connectionId: "S4", sites: ["s1", " s2 "], assortments: ["A"], articles: ["1"] }))
    expect(calls[0]).toMatchObject({ operation: "retail_check", sites: "s1,s2", assortments: "A", articles: "1" })
    expect(t).toContain("1 blocking, 1 warning(s), 1 passed")
    expect(t.indexOf("no sales view")).toBeLessThan(t.indexOf("careful"))
    expect(t.indexOf("careful")).toBeLessThan(t.indexOf("fine"))
    expect(t).toContain("fix: MM42")
  })

  it("says when articles are checked without assortments", async () => {
    reply = () => ({ STATUS: "ok", DATA_JSON: "[]" })
    expect(await text(handleRetailCheck({ articles: ["1"] }))).toContain("Give assortments as well")
  })

  it("formatFindings can leave out what passed", () => {
    expect(formatFindings([f("OK", "fine"), f("I", "info"), f("E", "bad")], true)).toEqual(["❌ [listing 1 in A] bad"])
  })
})

describe("retail_assortment", () => {
  it("maps the type and lists, and is a dry run by default", async () => {
    reply = () => ({ STATUS: "ok", DATA_JSON: JSON.stringify({ OBJECT: "ZT1", PLANNED: ["Merchandise category 0101"], RESULT: "dry run: SAP accepts it; rolled back" }) })
    const t = await text(handleRetailAssortment({ assortment: "zt1", type: "general", salesOrg: "ZA04", distrChannel: "10", merchCats: ["0101", "0102:2"], users: ["ZSC2"] }))
    expect(calls[0]).toMatchObject({ operation: "retail_assortment", sotyp: "C", vkorg: "ZA04", merch_cats: "0101,0102:2", users: "ZSC2", commit: "" })
    expect(t).toContain("DRY RUN")
    expect(t).toContain("would write: Merchandise category 0101")
    expect(t).toContain("To apply")
  })

  it("rejects an unknown type", async () => {
    expect(await text(handleRetailAssortment({ assortment: "A", type: "mall" }))).toContain("store, dc or general")
    expect(calls).toHaveLength(0)
  })
})

describe("retail_merchcat", () => {
  it("one engine call per category, with the counts", async () => {
    reply = b => b.matkl === "BAD" ? { STATUS: "error", MESSAGES: ["reference missing"] }
                                  : { STATUS: "ok", DATA_JSON: JSON.stringify({ OBJECT: b.matkl, PLANNED: [], RESULT: "T023 1, T023T 1, class 026 1" }) }
    const t = await text(handleRetailMerchCat({ commit: true, categories: [{ code: "ZM1", name: "One", reference: "0101" }, { code: "BAD", name: "Two", reference: "X" }] }))
    expect(calls.map(c => c.commit)).toEqual(["X", "X"])
    expect(t).toContain("1 done, 1 failed")
    expect(t).toContain("reference missing")
  })

  it("needs code, name and reference", async () => {
    expect(await text(handleRetailMerchCat({ categories: [{ code: "ZM1", name: "", reference: "0101" }] }))).toContain("needs categories")
  })
})

describe("retail_article", () => {
  it("checks EANs before calling SAP", async () => {
    expect(await text(handleRetailArticle({ refArticle: "156", articles: [{ name: "A", ean: "2000000001013" }] }))).toContain("wrong check digit")
    expect(await text(handleRetailArticle({ refArticle: "156", articles: [{ name: "A", ean: "2000000001012" }, { name: "B", ean: "2000000001012" }] })))
      .toContain("same EAN")
    expect(calls).toHaveLength(0)
  })

  it("creates each article and names the next step", async () => {
    reply = b => ({ STATUS: "ok", MESSAGES: ["S M3 800: Material 300 created"], DATA_JSON: JSON.stringify({ OBJECT: "300", PLANNED: ["Sales views: ZA04/10"], RESULT: "created" }) })
    const t = await text(handleRetailArticle({ commit: true, refArticle: "156", articles: [{ name: "Cola", ean: "2000000001012", merchCat: "ZMC1" }] }))
    expect(calls[0]).toMatchObject({ operation: "retail_article", ref_article: "156", name: "Cola", ean: "2000000001012", matkl: "ZMC1", commit: "X" })
    expect(t).toContain("Created: 300")
    expect(t).toContain("retail_listing")
  })

  it("GS1 check digits", () => {
    expect(eanCheckOk("4000000010012")).toBe(true)
    expect(eanCheckOk("6001237012839")).toBe(true)
    expect(eanCheckOk("4000000010013")).toBe(false)
    expect(eanCheckOk("ENGEN1")).toBeUndefined()
  })
})
