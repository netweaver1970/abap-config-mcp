/**
 * customizing_write(action: "retail_build"): plan checks and step order, with the engine and the
 * step tools mocked. Tested live on S4 (docs/specs/003-retail-automation.md §6).
 */
import { describe, it, expect, beforeEach, vi } from "vitest"

const calls: Array<Record<string, unknown>> = []
const listings: unknown[] = []
const siteCopies: unknown[] = []
let exists = false

vi.mock("../src/tools/customizingEngine", () => ({
  ensureEngineClass: async () => ({ changed: false, action: "" }),
  isRunStillGoing: (s?: string) => s === "pending" || s === "running",
  handleRetailListing: async (a: unknown) => { listings.push(a); return { content: [{ type: "text", text: "✏️  LISTING\n   Status:   ok\n   Listed:   1" }] } },
  callEngine: async (_c: string, body: Record<string, unknown>) => {
    calls.push(body)
    const w = (o: string, r: string, planned: string[] = ["x"]) => ({ STATUS: "ok", DATA_JSON: JSON.stringify({ OBJECT: o, PLANNED: planned, RESULT: r }) })
    switch (body.operation) {
      case "retail_merchcat": return exists ? w(String(body.matkl), "exists", []) : w(String(body.matkl), "T023 1, T023T 1, class 026 1")
      case "site_check": return { STATUS: "ok", DATA_JSON: JSON.stringify(exists ? { NEW_KUNNR: "S1", NEW_WRF1: true } : { NEW_KUNNR: "", NEW_WRF1: false }) }
      case "retail_assortment": return exists ? w(String(body.assortment), "unchanged", []) : w(String(body.assortment), "written")
      case "retail_article": return exists ? { STATUS: "error", MESSAGES: [`retail_article stopped: EAN ${body.ean} belongs to article 300 already.`] }
                                           : w("300", "created")
      case "retail_check": return { STATUS: "ok", DATA_JSON: JSON.stringify(exists && body.articles ? [{ LEVEL: "I", AREA: "LISTING", OBJECT: "300 in G1", CHECK: "LISTED", TEXT: "300 is already listed in G1", FIX: "" }] : []) }
    }
    return { STATUS: "error", MESSAGES: [`unexpected ${String(body.operation)}`] }
  },
}))
vi.mock("../src/tools/siteCopy", () => ({
  handleSiteCopy: async (a: unknown) => { siteCopies.push(a); return { content: [{ type: "text", text: "✏️  SITE COPY\n── Site S1\n   3. Standard copy: ✓" }] } },
}))

import { handleRetailBuild, planProblems } from "../src/tools/retailBuild"

const plan = {
  connectionId: "S4",
  merchCats: [{ code: "MC1", name: "Cat", reference: "0101" }],
  sites: [{ site: "S1", name: "Store", reference: "REF" }],
  assortments: [{ assortment: "G1", name: "Gen", type: "general", salesOrg: "ZA04", distrChannel: "10", merchCats: ["MC1"], users: ["S1"] }],
  articles: [{ key: "cola", reference: "262", name: "Cola", ean: "2000000001029", merchCat: "MC1" }],
  listings: [{ article: "cola", assortment: "G1" }],
}
const text = async (a: Parameters<typeof handleRetailBuild>[0]) => (await handleRetailBuild(a)).content[0].text

beforeEach(() => { calls.length = 0; listings.length = 0; siteCopies.length = 0; exists = false })

describe("retail_build", () => {
  it("rejects a plan with an article a repeat could not find, a bad EAN, or nothing in it", async () => {
    expect(planProblems({ articles: [{ reference: "1", name: "A" }] })[0]).toMatch(/needs an ean or a number/)
    expect(planProblems({ articles: [{ reference: "1", name: "A", ean: "2000000001028" }] })[0]).toMatch(/check digit/)
    expect(await text({})).toContain("needs a plan")
    expect(calls).toHaveLength(0)
  })

  it("dry run: validates what it can and defers what depends on planned objects", async () => {
    const t = await text(plan)
    expect(calls.map(c => c.operation)).toEqual(["retail_merchcat", "site_check", "retail_check"])
    expect(t).toContain("would create (T023, T023T, class 026)")
    expect(t).toContain("G1: validated at commit, it needs category MC1, site S1 planned above")
    expect(t).toContain("\"Cola\": validated at commit")
    expect(listings).toHaveLength(0)
    expect(t).toContain("createTransport: true")
  })

  it("commit: every step in order, the article's number used for the listing", async () => {
    const t = await text({ ...plan, commit: true, createTransport: true })
    expect(calls.map(c => c.operation)).toEqual(["retail_merchcat", "site_check", "retail_assortment", "retail_article", "retail_check", "retail_check"])
    expect(siteCopies[0]).toMatchObject({ refSite: "REF", commit: true, createTransport: true, sites: [{ site: "S1", name: "Store" }] })
    expect(listings[0]).toMatchObject({ items: [{ product: "300", assortment: "G1" }], commit: true })
    expect(t).toContain("→ article 300")
    expect(t).toContain("Done.")
  })

  it("a repeat skips everything that exists, including the listing", async () => {
    exists = true
    const t = await text({ ...plan, commit: true, createTransport: true })
    expect(siteCopies).toHaveLength(0)
    expect(listings).toHaveLength(0)
    expect(t).toContain("exists as article 300")
    expect(t).toContain("300 is already listed in G1")
    expect(t).toContain("Done.")
  })
})
