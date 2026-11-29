/**
 * Retail master data the standard way, headless, through the engine's optional class
 * ZCL_MCP_RETAIL_ENGINE (retail_* operations). Spec: docs/specs/003-retail-automation.md.
 *
 *   retail_check       read-only: the settings that stop a retail flow without an error, per
 *                      system, site, assortment, article and article-in-assortment, each with
 *                      the transaction that fixes it
 *   retail_assortment  an assortment created or extended with BAPI_ASSORTMENT_MAINTAINDATA:
 *                      header and name, merchandise categories (WRS6), users (WRSZ)
 *   retail_merchcat    merchandise categories copied from a reference category: the class of
 *                      type 026 (CLMA_CLASS_CREATE), then T023/T023T (MERCHANDISE_GROUP_MODIFY_ALE)
 *   retail_article     retail articles copied from a reference article with
 *                      BAPI_MATERIAL_MAINTAINDATA_RT (MM41's function)
 *
 * Every write is a dry run unless commit: true. The assortment and article dry runs call the
 * BAPI and roll back, so they show SAP's own validation. Master data (delivery class A) is not
 * recorded on transports. Everything goes through the engine, so the tools work the same in
 * governed and legacy-adt mode.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import { log } from "../connections"
import { callEngine, ensureEngineClass, type EngineRequest, type EngineResponse } from "./customizingEngine"
import { ENGINE_VERSION } from "../abap/zcl_mcp_cust_engine"

const BUDGET_MS = 50_000

export interface Finding { LEVEL: "E" | "W" | "I" | "OK"; AREA: string; OBJECT: string; CHECK: string; TEXT: string; FIX: string }
interface Written { OBJECT: string; PLANNED: string[]; RESULT: string }

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] })
const parse = <T>(r: EngineResponse): T | undefined => {
  try { return r.DATA_JSON ? JSON.parse(r.DATA_JSON) as T : undefined } catch { return undefined }
}
const list = (v?: string[] | string) => (Array.isArray(v) ? v : (v ?? "").split(",")).map(s => s.trim()).filter(Boolean)

async function deployNote(connectionId?: string, autoDeploy?: boolean): Promise<string[]> {
  if (autoDeploy === false) return []
  try {
    const d = await ensureEngineClass(connectionId)
    return d.changed ? [`(engine ${d.action} to v${ENGINE_VERSION})`] : []
  } catch (err) { log("WARN", "auto-deploy of engine class failed", err); return [] }
}

async function engine(connectionId: string | undefined, body: EngineRequest, icfPath?: string): Promise<EngineResponse> {
  return callEngine(connectionId, body, icfPath)
}

// ─── retail_check ────────────────────────────────────────────────────────────

export async function runRetailCheck(connectionId: string | undefined, sites: string[], assortments: string[], articles: string[],
  icfPath?: string): Promise<{ findings: Finding[]; error?: string }> {
  const r = await engine(connectionId, { operation: "retail_check", sites: sites.join(","), assortments: assortments.join(","),
    articles: articles.join(",") }, icfPath)
  if (r.STATUS !== "ok") return { findings: [], error: (r.MESSAGES ?? []).join(" ") || `retail_check: ${r.STATUS}` }
  return { findings: parse<Finding[]>(r) ?? [] }
}

const MARK: Record<Finding["LEVEL"], string> = { E: "❌", W: "⚠", I: "·", OK: "✓" }

/** Findings as text: problems first, then what passed (unless onlyProblems). */
export function formatFindings(findings: Finding[], onlyProblems = false): string[] {
  const order: Finding["LEVEL"][] = ["E", "W", "I", "OK"]
  const lines: string[] = []
  for (const level of order) {
    const hits = findings.filter(f => f.LEVEL === level)
    if (!hits.length || (onlyProblems && (level === "OK" || level === "I"))) continue
    for (const f of hits) {
      lines.push(`${MARK[level]} [${f.AREA.toLowerCase()} ${f.OBJECT}] ${f.TEXT}`)
      if (f.FIX && level !== "OK") lines.push(`     fix: ${f.FIX}`)
    }
  }
  return lines
}

export async function handleRetailCheck(args: { sites?: string[]; assortments?: string[]; articles?: string[];
  autoDeploy?: boolean; icfPath?: string; connectionId?: string }) {
  const sites = list(args.sites), assortments = list(args.assortments), articles = list(args.articles)
  const lines = await deployNote(args.connectionId, args.autoDeploy)
  const { findings, error } = await runRetailCheck(args.connectionId, sites, assortments, articles, args.icfPath)
  if (error) return text([...lines, `❌ ${error}`].join("\n"))
  const n = (l: Finding["LEVEL"]) => findings.filter(f => f.LEVEL === l).length
  lines.push(`🔎 RETAIL CHECK — ${sites.length} site(s), ${assortments.length} assortment(s), ${articles.length} article(s): ` +
             `${n("E")} blocking, ${n("W")} warning(s), ${n("OK")} passed`, "")
  lines.push(...formatFindings(findings))
  if (articles.length && !assortments.length) lines.push("", "Give assortments as well to check each article against them (sales view, listing procedure, merchandise category).")
  return text(lines.join("\n"))
}

// ─── shared write formatting ─────────────────────────────────────────────────

function writtenLines(r: EngineResponse, commit: boolean, label: string): string[] {
  const w = parse<Written>(r)
  const out = [`── ${label} ${w?.OBJECT ?? ""}`.trimEnd()]
  for (const p of w?.PLANNED ?? []) out.push(`   ${commit ? "•" : "would write:"} ${p}`)
  for (const m of r.MESSAGES ?? []) out.push(`   ${m}`)
  out.push(`   ${r.STATUS === "ok" ? "✓" : "❌"} ${w?.RESULT ?? r.STATUS}`)
  return out
}

// ─── retail_assortment ───────────────────────────────────────────────────────

const SOTYP: Record<string, string> = { store: "A", dc: "B", general: "C", a: "A", b: "B", c: "C" }

export interface AssortmentArgs {
  assortment: string; name?: string; type?: string; salesOrg?: string; distrChannel?: string; validFrom?: string
  merchCats?: string[]; users?: string[]; refAssortment?: string; commit?: boolean; autoDeploy?: boolean; icfPath?: string; connectionId?: string
}

export async function handleRetailAssortment(args: AssortmentArgs) {
  const commit = args.commit === true
  if (!args.assortment?.trim()) return text("❌ retail_assortment needs assortment (the assortment number).")
  const sotyp = args.type ? SOTYP[args.type.trim().toLowerCase()] : undefined
  if (args.type && !sotyp) return text(`❌ type must be store, dc or general (A, B or C), not "${args.type}".`)
  const lines = await deployNote(args.connectionId, args.autoDeploy)
  lines.push(commit ? `✏️  ASSORTMENT ${args.assortment.toUpperCase()}` : `📋 DRY RUN — assortment ${args.assortment.toUpperCase()} (SAP validates, then rolled back)`)
  const r = await engine(args.connectionId, { operation: "retail_assortment", assortment: args.assortment, name: args.name ?? "",
    sotyp: sotyp ?? "", vkorg: args.salesOrg ?? "", vtweg: args.distrChannel ?? "", valid_from: args.validFrom ?? "",
    merch_cats: list(args.merchCats).join(","), users: list(args.users).join(","), ref_assortment: args.refAssortment ?? "",
    commit: commit ? "X" : "" }, args.icfPath)
  lines.push(...writtenLines(r, commit, "Assortment"))
  if (!commit && r.STATUS === "ok" && (parse<Written>(r)?.PLANNED.length ?? 0) > 0) lines.push("", "To apply: run again with commit: true.")
  return text(lines.join("\n"))
}

// ─── retail_merchcat ─────────────────────────────────────────────────────────

export interface MerchCatArgs {
  categories: { code: string; name: string; reference: string }[]
  commit?: boolean; autoDeploy?: boolean; icfPath?: string; connectionId?: string
}

export async function handleRetailMerchCat(args: MerchCatArgs) {
  const commit = args.commit === true
  const cats = args.categories ?? []
  if (!cats.length || cats.some(c => !c.code?.trim() || !c.name?.trim() || !c.reference?.trim())) {
    return text("❌ retail_merchcat needs categories: [{ code, name, reference }], reference being an existing merchandise category to copy.")
  }
  const started = Date.now()
  const lines = await deployNote(args.connectionId, args.autoDeploy)
  lines.push(commit ? `✏️  MERCHANDISE CATEGORIES` : `📋 DRY RUN — merchandise categories (SAP's function commits itself, so a dry run only plans)`)
  let ok = 0, failed = 0, left: string[] = []
  for (const c of cats) {
    if (Date.now() - started > BUDGET_MS - 8_000) { left.push(c.code); continue }
    const r = await engine(args.connectionId, { operation: "retail_merchcat", matkl: c.code, ref_matkl: c.reference, name: c.name,
      commit: commit ? "X" : "" }, args.icfPath)
    r.STATUS === "ok" ? ok++ : failed++
    lines.push("", ...writtenLines(r, commit, "Merchandise category"))
  }
  lines.push("", `${ok} done, ${failed} failed${left.length ? `, not started (out of time): ${left.join(", ")} — run again` : ""}.`)
  if (!commit && failed === 0) lines.push("To apply: run again with commit: true.")
  return text(lines.join("\n"))
}

// ─── retail_article ──────────────────────────────────────────────────────────

export interface ArticleArgs {
  refArticle: string
  articles: { name: string; ean?: string; merchCat?: string; number?: string }[]
  commit?: boolean; autoDeploy?: boolean; icfPath?: string; connectionId?: string
}

/** GS1 check digit of an EAN-8/12/13/14 (the last digit); undefined when the input is not numeric. */
export function eanCheckOk(ean: string): boolean | undefined {
  if (!/^\d{8}$|^\d{12,14}$/.test(ean)) return undefined
  const d = ean.split("").map(Number), check = d.pop()!
  const sum = d.reverse().reduce((s, n, i) => s + n * (i % 2 === 0 ? 3 : 1), 0)
  return (10 - (sum % 10)) % 10 === check
}

export async function handleRetailArticle(args: ArticleArgs) {
  const commit = args.commit === true
  const arts = args.articles ?? []
  if (!args.refArticle?.trim() || !arts.length || arts.some(a => !a.name?.trim())) {
    return text("❌ retail_article needs refArticle and articles: [{ name, ean?, merchCat?, number? }].")
  }
  const badEan = arts.find(a => a.ean && eanCheckOk(a.ean) === false)
  if (badEan) return text(`❌ EAN ${badEan.ean} has a wrong check digit (GS1); SAP would reject it.`)
  const eans = arts.map(a => a.ean).filter(Boolean)
  if (new Set(eans).size !== eans.length) return text("❌ the same EAN is given for two articles.")
  const started = Date.now()
  const lines = await deployNote(args.connectionId, args.autoDeploy)
  lines.push(commit ? `✏️  ARTICLES from ${args.refArticle}` : `📋 DRY RUN — articles from ${args.refArticle} (SAP validates, then rolled back)`)
  if (!commit && arts.some(a => !a.number)) lines.push("   note: a dry run without number takes a number from the internal range to validate with; it is not used again (gaps are normal)")
  let ok = 0, failed = 0
  const left: string[] = [], created: string[] = []
  for (const a of arts) {
    if (Date.now() - started > BUDGET_MS - 10_000) { left.push(a.name); continue }
    const r = await engine(args.connectionId, { operation: "retail_article", ref_article: args.refArticle, name: a.name,
      ean: a.ean ?? "", matkl: a.merchCat ?? "", article: a.number ?? "", commit: commit ? "X" : "" }, args.icfPath)
    r.STATUS === "ok" ? ok++ : failed++
    if (commit && r.STATUS === "ok") created.push(parse<Written>(r)?.OBJECT ?? "")
    lines.push("", ...writtenLines(r, commit, `"${a.name}"`))
  }
  lines.push("", `${ok} done, ${failed} failed${left.length ? `, not started (out of time): ${left.join(", ")} — run again with those` : ""}.`)
  if (created.length) lines.push(`Created: ${created.join(", ")}. Next: list them with customizing_write(action: "retail_listing").`)
  if (!commit && failed === 0) lines.push("To apply: run again with commit: true.")
  return text(lines.join("\n"))
}

// ─── registration ────────────────────────────────────────────────────────────

const common = {
  autoDeploy:   z.boolean().optional().describe("Auto-deploy/update the engine class if missing or outdated (default: true; legacy-adt mode only)"),
  icfPath:      z.string().optional().describe("SICF path of the engine (default: /sap/bc/zmcp_cust)"),
  connectionId: z.string().optional().describe("SAP system connection ID"),
}

export function registerRetailTools(server: McpServer): void {
  server.registerTool("retail_check", {
    title: "Check Retail Readiness",
    description:
      "Read-only check of what stops retail master data from working, often without any error message: the RFC server " +
      "group DEFAULT (RZ12; without it SAP's listing writes nothing), listing conditions switched off (TWPA-LIKON), sites " +
      "without customer, site master data, plant profile row, sales area or assortment, assortments without users or " +
      "merchandise categories, articles that are not retail articles (ATTYP) or lack sales views, and per article and " +
      "assortment: the sales view of its distribution chain, the listing procedure and whether that procedure finds the " +
      "article's merchandise category in the assortment (WM 589). Each finding names the transaction or action that fixes it.",
    inputSchema: {
      sites:       z.array(z.string()).optional().describe("Sites to check, e.g. [\"2BQE\", \"ZSC2\"]"),
      assortments: z.array(z.string()).optional().describe("Assortments to check, e.g. [\"ZA_STD\"]"),
      articles:    z.array(z.string()).optional().describe("Articles to check, also against each given assortment"),
      ...common,
    },
  }, handleRetailCheck)

  server.registerTool("retail_assortment", {
    title: "Create or Extend a Retail Assortment",
    description:
      "Create an assortment or add to one with SAP's BAPI_ASSORTMENT_MAINTAINDATA (as WSOA1/WSOA2): name, type and " +
      "distribution chain for a new one, merchandise categories (WRS6, needed by listing procedures that check them) and " +
      "users, i.e. sites (WRSZ). Only what is missing is added, so a repeated call changes nothing. DRY RUN by default: " +
      "SAP validates the change and it is rolled back. Master data, not recorded on a transport.",
    inputSchema: {
      assortment:   z.string().describe("Assortment number, e.g. ZA_STD or a site's own assortment"),
      name:         z.string().optional().describe("Name; required for a new assortment"),
      type:         z.string().optional().describe("New assortment: store, dc or general (SAP's A, B, C)"),
      salesOrg:     z.string().optional().describe("New assortment: sales organization"),
      distrChannel: z.string().optional().describe("New assortment: distribution channel"),
      validFrom:    z.string().optional().describe("Valid-from date YYYYMMDD for a new assortment and new users (default: today)"),
      merchCats:    z.array(z.string()).optional().describe("Merchandise categories to add, e.g. [\"0101\", \"0102:2\"] (code:assortment grade, default grade 1)"),
      users:        z.array(z.string()).optional().describe("Sites to assign as users, e.g. [\"ZSC2\"]"),
      refAssortment: z.string().optional().describe("Also add every merchandise category of this assortment, with its grade (e.g. a reference site's own assortment)"),
      commit:       z.boolean().optional().describe("Actually write (default: false = dry run validated by SAP)"),
      ...common,
    },
  }, handleRetailAssortment)

  server.registerTool("retail_merchcat", {
    title: "Create Merchandise Categories",
    description:
      "Create merchandise categories copied from a reference category, as SAP's ALE inbound does: the category's class of " +
      "type 026 with the merchandise category flag (CLMA_CLASS_CREATE), then T023 with the reference's division, " +
      "valuation class and units and T023T with the name (MERCHANDISE_GROUP_MODIFY_ALE, with change documents). The " +
      "reference's merchandise category article is not copied. DRY RUN by default; SAP's function commits itself, so " +
      "the dry run only plans. A category that exists is left alone.",
    inputSchema: {
      categories: z.array(z.object({
        code:      z.string().describe("New merchandise category, up to 9 characters"),
        name:      z.string().describe("Its name (T023T)"),
        reference: z.string().describe("Existing merchandise category to copy the settings from"),
      })).describe("e.g. [{ code: \"ZMC01\", name: \"Soft drinks\", reference: \"0101\" }]"),
      commit: z.boolean().optional().describe("Actually create (default: false = dry run)"),
      ...common,
    },
  }, handleRetailMerchCat)

  server.registerTool("retail_article", {
    title: "Create Retail Articles from a Reference",
    description:
      "Create retail articles copied from a reference article with SAP's BAPI_MATERIAL_MAINTAINDATA_RT (MM41's function): " +
      "article type and category, basic data, retail data (MAW1, incl. loading group and listing procedures), units of " +
      "measure, sales views (MVKE) and tax classification, each with its own name, merchandise category and EAN. The " +
      "reference's EANs are not copied. Numbers come from the internal number range unless given. DRY RUN by default: " +
      "SAP validates each article and it is rolled back. List the articles afterwards with retail_listing.",
    inputSchema: {
      refArticle: z.string().describe("Existing retail article (ATTYP set) to copy, e.g. 156 or V100000"),
      articles: z.array(z.object({
        name:     z.string().describe("Article name (MAKT), in every language of the reference"),
        ean:      z.string().optional().describe("Main EAN of the base unit (GS1 check digit is verified)"),
        merchCat: z.string().optional().describe("Merchandise category (default: the reference's)"),
        number:   z.string().optional().describe("Article number (default: the next internal number)"),
      })).describe("e.g. [{ name: \"Cola 330ml\", ean: \"2000000001012\", merchCat: \"0101\" }]"),
      commit: z.boolean().optional().describe("Actually create (default: false = dry run validated by SAP)"),
      ...common,
    },
  }, handleRetailArticle)
}
