/**
 * customizing_write(action: "retail_build"): a retail structure from one plan, in dependency
 * order, with SAP's standard functions, ending with retail_check. Spec: docs/specs/003-retail-automation.md §6.
 *
 *   1. merchandise categories   retail_merchcat (from a reference category)
 *   2. sites                    site_copy (from a reference site; stores and DCs)
 *   3. assortments              retail_assortment (new or extended: categories, users)
 *   4. articles                 retail_article (from a reference article)
 *   5. listings                 retail_listing
 *   6. check                    retail_check over everything in the plan
 *
 * Every step skips what exists already, so a call that runs out of time is repeated with the same
 * plan and continues. That is why every article needs an EAN or a number: it is how a repeat finds
 * the article it created before. A dry run validates each step with SAP where the objects it needs
 * exist already, and says so where they are only planned.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import { log } from "../connections"
import { callEngine, ensureEngineClass, handleRetailListing, isRunStillGoing, type EngineResponse } from "./customizingEngine"
import { handleSiteCopy, type SiteSpec } from "./siteCopy"
import { eanCheckOk, formatFindings, runRetailCheck, type Finding } from "./retail"
import { ENGINE_VERSION } from "../abap/zcl_mcp_cust_engine"

const BUDGET_MS = 50_000

export interface BuildPlan {
  merchCats?: { code: string; name: string; reference: string }[]
  sites?: (SiteSpec & { reference: string })[]
  assortments?: { assortment: string; name?: string; type?: string; salesOrg?: string; distrChannel?: string
                  merchCats?: string[]; users?: string[]; refAssortment?: string }[]
  articles?: { key?: string; reference: string; name: string; ean?: string; merchCat?: string; number?: string }[]
  listings?: { article: string; assortment: string; dateFrom?: string; dateTo?: string }[]
}
export interface BuildArgs extends BuildPlan {
  commit?: boolean; createTransport?: boolean; transport?: string; workItem?: string
  autoDeploy?: boolean; icfPath?: string; connectionId?: string
}

interface Written { OBJECT: string; PLANNED: string[]; RESULT: string }
const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] })
const parse = <T>(r: EngineResponse): T | undefined => {
  try { return r.DATA_JSON ? JSON.parse(r.DATA_JSON) as T : undefined } catch { return undefined }
}
const up = (s?: string) => (s ?? "").trim().toUpperCase()
const SOTYP: Record<string, string> = { store: "A", dc: "B", general: "C", a: "A", b: "B", c: "C" }

/** The plan's own mistakes, before anything is called. */
export function planProblems(p: BuildPlan): string[] {
  const out: string[] = []
  const arts = p.articles ?? []
  for (const a of arts) {
    if (!a.reference?.trim() || !a.name?.trim()) out.push(`article "${a.name ?? a.key ?? "?"}": needs reference and name`)
    if (!a.ean && !a.number) out.push(`article "${a.name}": needs an ean or a number, so a repeated build finds it instead of creating it again`)
    if (a.ean && eanCheckOk(a.ean) === false) out.push(`article "${a.name}": EAN ${a.ean} has a wrong check digit (GS1)`)
  }
  const eans = arts.map(a => a.ean).filter(Boolean)
  if (new Set(eans).size !== eans.length) out.push("two articles have the same EAN")
  for (const l of p.listings ?? []) {
    if (!l.article?.trim() || !l.assortment?.trim()) out.push("listing: needs article and assortment")
  }
  for (const s of p.sites ?? []) if (!s.site?.trim() || !s.name?.trim() || !s.reference?.trim()) out.push(`site "${s.site ?? "?"}": needs site, name and reference`)
  for (const c of p.merchCats ?? []) if (!c.code?.trim() || !c.name?.trim() || !c.reference?.trim()) out.push(`merchandise category "${c.code ?? "?"}": needs code, name and reference`)
  for (const a of p.assortments ?? []) {
    if (!a.assortment?.trim()) out.push("assortment: needs assortment")
    if (a.type && !SOTYP[a.type.trim().toLowerCase()]) out.push(`assortment ${a.assortment}: type must be store, dc or general`)
  }
  return out
}

export async function handleRetailBuild(args: BuildArgs, extra?: { sessionId?: string }) {
  const started = Date.now()
  const deadline = started + BUDGET_MS
  const commit = args.commit === true
  const problems = planProblems(args)
  if (problems.length) return text(["❌ retail_build: the plan has problems, nothing was done:", ...problems.map(p => `   • ${p}`)].join("\n"))
  const total = (args.merchCats?.length ?? 0) + (args.sites?.length ?? 0) + (args.assortments?.length ?? 0) +
                (args.articles?.length ?? 0) + (args.listings?.length ?? 0)
  if (!total) return text("❌ retail_build needs a plan: merchCats, sites, assortments, articles and/or listings.")

  const lines: string[] = []
  if (args.autoDeploy !== false) {
    try { const d = await ensureEngineClass(args.connectionId); if (d.changed) lines.push(`(engine ${d.action} to v${ENGINE_VERSION})`) }
    catch (err) { log("WARN", "auto-deploy of engine class failed", err) }
  }
  lines.push(commit ? `✏️  RETAIL BUILD` : `📋 DRY RUN — retail build, nothing written`)
  const call = (body: Parameters<typeof callEngine>[1]) => callEngine(args.connectionId, body, args.icfPath)
  const timeLeft = (need: number) => deadline - Date.now() > need
  let stopped: string | undefined
  let failures = 0
  const planned = { mcs: new Set<string>(), sites: new Set<string>(), asorts: new Set<string>(), arts: new Set<string>() }

  // 1. merchandise categories
  if (args.merchCats?.length) {
    lines.push("", "1. Merchandise categories")
    for (const c of args.merchCats) {
      if (!timeLeft(8_000)) { stopped = `merchandise category ${c.code}`; break }
      const r = await call({ operation: "retail_merchcat", matkl: c.code, ref_matkl: c.reference, name: c.name, commit: commit ? "X" : "" })
      const w = parse<Written>(r)
      if (r.STATUS !== "ok") failures++
      else if (w?.RESULT !== "exists" && !commit) planned.mcs.add(up(c.code))
      lines.push(`   ${r.STATUS !== "ok" ? "❌" : w?.RESULT === "exists" ? "✓" : commit ? "✓" : "·"} ${up(c.code)} "${c.name}" from ${up(c.reference)}: ` +
                 `${w?.RESULT === "exists" ? "exists" : r.STATUS !== "ok" ? (r.MESSAGES ?? []).join(" ") : commit ? w?.RESULT ?? "" : "would create (T023, T023T, class 026)"}`)
    }
  }

  // 2. sites, one site_copy per reference
  if (!stopped && args.sites?.length) {
    lines.push("", "2. Sites")
    for (const s of args.sites) {
      if (!timeLeft(30_000)) { stopped = `site ${s.site}`; break }
      const chk = await call({ operation: "site_check", ref_site: s.reference, site: s.site })
      const facts = parse<{ NEW_KUNNR: string; NEW_WRF1: boolean; NEW_EXISTS: boolean }>(chk)
      if (chk.STATUS === "ok" && facts?.NEW_KUNNR && facts.NEW_WRF1) {
        lines.push(`   ✓ ${up(s.site)} is a retail site already (customer ${facts.NEW_KUNNR}); left as it is`)
        continue
      }
      if (!commit) planned.sites.add(up(s.site))
      const { reference, ...spec } = s
      const r = await handleSiteCopy({ connectionId: args.connectionId, refSite: reference, sites: [spec], commit,
        createTransport: args.createTransport, transport: args.transport, workItem: args.workItem, icfPath: args.icfPath, autoDeploy: false }, extra)
      const out = r.content[0].text.split("\n").filter(l => l.trim() && !/^(📋|✏️)/.test(l) && !/^To apply:/.test(l))
      lines.push(...out.map(l => `   ${l}`))
      if (/❌/.test(r.content[0].text)) failures++
      if (/Not finished|run site_copy again|run again with createTransport/.test(r.content[0].text) && commit) { stopped = `site ${s.site}`; break }
    }
  }

  // 3. assortments
  if (!stopped && args.assortments?.length) {
    lines.push("", "3. Assortments")
    for (const a of args.assortments) {
      if (!timeLeft(8_000)) { stopped = `assortment ${a.assortment}`; break }
      const pendingMc = (a.merchCats ?? []).map(m => up(m.split(":")[0])).filter(m => planned.mcs.has(m))
      const pendingUser = (a.users ?? []).map(up).filter(u => planned.sites.has(u))
      if (!commit && (pendingMc.length || pendingUser.length)) {
        lines.push(`   · ${up(a.assortment)}: validated at commit, it needs ${[...pendingMc.map(m => `category ${m}`), ...pendingUser.map(u => `site ${u}`)].join(", ")} planned above`)
        planned.asorts.add(up(a.assortment))
        continue
      }
      const r = await call({ operation: "retail_assortment", assortment: a.assortment, name: a.name ?? "",
        sotyp: a.type ? SOTYP[a.type.trim().toLowerCase()] : "", vkorg: a.salesOrg ?? "", vtweg: a.distrChannel ?? "",
        merch_cats: (a.merchCats ?? []).join(","), users: (a.users ?? []).join(","), ref_assortment: a.refAssortment ?? "",
        commit: commit ? "X" : "" })
      const w = parse<Written>(r)
      if (r.STATUS !== "ok") failures++
      else if (!commit && w?.PLANNED.length) planned.asorts.add(up(a.assortment))
      lines.push(`   ${r.STATUS !== "ok" ? "❌" : w?.PLANNED.length ? (commit ? "✓" : "·") : "✓"} ${up(a.assortment)}: ` +
                 (r.STATUS !== "ok" ? (r.MESSAGES ?? []).join(" ") : w?.PLANNED.length ? `${w.PLANNED.join("; ")} — ${w.RESULT}` : "nothing to change"))
    }
  }

  // 4. articles: a repeat finds an article by its number or EAN
  const articleNo = new Map<string, string>()   // key, name, ean, number → article number
  if (!stopped && args.articles?.length) {
    lines.push("", "4. Articles")
    for (const a of args.articles) {
      if (!timeLeft(10_000)) { stopped = `article "${a.name}"`; break }
      const keys = [a.key, a.name, a.ean, a.number].filter(Boolean).map(k => up(k))
      if (!commit && a.merchCat && planned.mcs.has(up(a.merchCat))) {
        lines.push(`   · "${a.name}": validated at commit, it needs category ${up(a.merchCat)} planned above`)
        keys.forEach(k => articleNo.set(k, `(new "${a.name}")`)); planned.arts.add(up(a.key ?? a.name))
        continue
      }
      const r = await call({ operation: "retail_article", ref_article: a.reference, name: a.name, ean: a.ean ?? "",
        matkl: a.merchCat ?? "", article: a.number ?? "", commit: commit ? "X" : "" })
      const w = parse<Written>(r)
      const owner = (r.MESSAGES ?? []).join(" ").match(/EAN \S+ belongs to article (\S+) already/)?.[1]
      if (owner) {
        keys.forEach(k => articleNo.set(k, owner))
        lines.push(`   ✓ "${a.name}": exists as article ${owner} (EAN ${a.ean})`)
      } else if (r.STATUS === "ok" && w?.RESULT === "exists") {
        keys.forEach(k => articleNo.set(k, w.OBJECT))
        lines.push(`   ✓ "${a.name}": article ${w.OBJECT} exists`)
      } else if (r.STATUS === "ok") {
        keys.forEach(k => articleNo.set(k, commit ? w?.OBJECT ?? "" : `(new "${a.name}")`))
        if (!commit) planned.arts.add(up(a.key ?? a.name))
        lines.push(`   ${commit ? "✓" : "·"} "${a.name}" from ${a.reference}${commit ? ` → article ${w?.OBJECT}` : ""}: ${w?.RESULT ?? ""}`)
      } else {
        failures++
        lines.push(`   ❌ "${a.name}": ${(r.MESSAGES ?? []).join(" ")}`)
      }
    }
  }

  // 5. listings
  if (!stopped && args.listings?.length) {
    lines.push("", "5. Listings")
    const items: { product: string; assortment: string; dateFrom?: string; dateTo?: string }[] = []
    for (const l of args.listings) {
      const no = articleNo.get(up(l.article)) ?? l.article
      if (no.startsWith("(new") || planned.asorts.has(up(l.assortment)) && !commit) {
        lines.push(`   · ${no} in ${up(l.assortment)}: validated at commit, it needs objects planned above`)
        continue
      }
      items.push({ product: no, assortment: l.assortment, dateFrom: l.dateFrom, dateTo: l.dateTo })
    }
    // a pair that is listed already is left alone (a second listing writes nothing and reports an error)
    for (let i = items.length - 1; i >= 0 && timeLeft(15_000); i--) {
      const c = await runRetailCheck(args.connectionId, [], [items[i].assortment], [items[i].product], args.icfPath)
      const listed = c.findings.find(f => f.CHECK === "LISTED")
      if (listed) { lines.push(`   ✓ ${listed.TEXT}`); items.splice(i, 1) }
    }
    if (items.length && !timeLeft(15_000)) stopped = "listings"
    else if (items.length) {
      const r = await handleRetailListing({ items, commit, autoDeploy: false, icfPath: args.icfPath, connectionId: args.connectionId })
      const t = r.content[0].text
      lines.push(...t.split("\n").filter(l => l.trim() && !/Prepared items|^\s*[[\]{}]|^\s*"|To execute/.test(l)).map(l => `   ${l}`))
      if (/Status:\s+error/.test(t)) failures++
      if (/Job (still )?RUNNING|still running/i.test(t) || isRunStillGoing(t.match(/Status:\s+(\w+)/)?.[1])) stopped = "listings (the job is still running)"
    }
  }

  // 6. the check over everything in the plan
  if (!stopped && timeLeft(6_000)) {
    const sites = (args.sites ?? []).map(s => up(s.site)).filter(s => commit || !planned.sites.has(s))
    const asorts = [...new Set([...(args.assortments ?? []).map(a => up(a.assortment)), ...(args.listings ?? []).map(l => up(l.assortment))])]
                     .filter(a => commit || !planned.asorts.has(a))
    const arts = [...new Set((args.listings ?? []).map(l => articleNo.get(up(l.article)) ?? l.article))].filter(a => !a.startsWith("(new"))
    const c = await runRetailCheck(args.connectionId, sites, asorts, arts, args.icfPath)
    lines.push("", "6. Check")
    if (c.error) lines.push(`   ${c.error}`)
    else {
      const blocking = c.findings.filter((f: Finding) => f.LEVEL === "E").length
      lines.push(`   ${blocking ? `❌ ${blocking} blocking` : "✓ nothing blocking"}, ${c.findings.filter(f => f.LEVEL === "W").length} warning(s)` +
                 `${!commit && (planned.sites.size || planned.asorts.size) ? " (objects that are only planned are checked after the commit)" : ""}`)
      lines.push(...formatFindings(c.findings, true).map(l => `   ${l}`))
    }
  }

  lines.push("")
  if (stopped) lines.push(`Not finished (stopped at ${stopped}, out of time): run retail_build again with the same plan; done steps are skipped.`)
  else if (failures) lines.push(`${failures} step(s) failed; fix them and run again with the same plan.`)
  else if (!commit) lines.push(`To apply: run again with commit: true${args.sites?.length ? " and createTransport: true (the plant copies create their own Customizing request)" : ""}.`)
  else lines.push("Done.")
  return text(lines.join("\n"))
}

export function registerRetailBuildTool(server: McpServer): void {
  server.registerTool("retail_build", {
    title: "Build a Retail Structure",
    description:
      "Build retail master data from one plan, in dependency order, with SAP's standard functions: merchandise categories " +
      "(retail_merchcat), sites (site_copy, stores and DCs from reference sites), assortments (retail_assortment), articles " +
      "(retail_article, from reference articles) and listings (retail_listing), then retail_check over the result. Every step " +
      "skips what exists, so a call that runs out of time is repeated with the same plan. Articles need an EAN or a number, " +
      "which is how a repeat finds them; listings name an article by its key, name, EAN or number. DRY RUN by default: each " +
      "step is validated by SAP where its prerequisites exist already.",
    inputSchema: {
      merchCats: z.array(z.object({ code: z.string(), name: z.string(), reference: z.string() })).optional()
        .describe("Merchandise categories to create, each from a reference category"),
      sites: z.array(z.object({
        site: z.string(), name: z.string(), reference: z.string().describe("Reference retail site (store or DC) to copy"),
        street: z.string().optional(), postalCode: z.string().optional(), city: z.string().optional(),
      })).optional().describe("Sites to create with site_copy"),
      assortments: z.array(z.object({
        assortment: z.string(), name: z.string().optional(), type: z.string().optional().describe("store, dc or general (new assortments)"),
        salesOrg: z.string().optional(), distrChannel: z.string().optional(),
        merchCats: z.array(z.string()).optional(), users: z.array(z.string()).optional(), refAssortment: z.string().optional(),
      })).optional().describe("Assortments to create or extend"),
      articles: z.array(z.object({
        key: z.string().optional().describe("Your name for it, to refer to it in listings"),
        reference: z.string().describe("Reference retail article to copy"), name: z.string(),
        ean: z.string().optional(), merchCat: z.string().optional(), number: z.string().optional(),
      })).optional().describe("Articles to create; each needs ean or number"),
      listings: z.array(z.object({
        article: z.string().describe("Article number, or the key / name / EAN of an article in this plan"),
        assortment: z.string(), dateFrom: z.string().optional(), dateTo: z.string().optional(),
      })).optional().describe("Listings to make"),
      commit:          z.boolean().optional().describe("Actually build (default: false = dry run)"),
      createTransport: z.boolean().optional().describe("Required on commit when sites are copied: the plant copy creates its own Customizing request"),
      transport:       z.string().optional().describe("Customizing request for the site data when a plant exists already"),
      workItem:        z.string().optional().describe("Name of the piece of work; keeps using the same transport for it"),
      autoDeploy:      z.boolean().optional().describe("Auto-deploy/update the engine class if missing or outdated (default: true; legacy-adt mode only)"),
      icfPath:         z.string().optional().describe("SICF path of the engine (default: /sap/bc/zmcp_cust)"),
      connectionId:    z.string().optional().describe("SAP system connection ID"),
    },
  }, handleRetailBuild)
}
