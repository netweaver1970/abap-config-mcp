/**
 * customizing_write(action: "site_copy"): a new retail site from a reference retail site, headless,
 * the standard way. Spec: docs/specs/002-site-copy.md.
 *
 * Per site, each step only when it is still missing, so a call that runs out of time can be repeated:
 *   1. the plant with its customizing: org_copy WERKS (SAP's entity copier, EC02)
 *   2. the site's name and street on T001W, and its plant profile row (RFM_SITE_C_WRF1, as in
 *      "Maintain Retail Site Parameters"): written directly, keys recorded as R3TR TABU
 *   3. SAP's standard copy from the reference site (RFM_SITE_COPY_FROM_REFSITE_RFC): business
 *      partner and customer, site master data, site assortment; then T001W on the customer address
 *      and the copied plant address deleted (engine operation site_copy_std)
 *   4. the merchandise categories of the reference site's own assortment (WRS6), which SAP's copy
 *      leaves out: retail_assortment with the reference assortment (ZCL_MCP_RETAIL_ENGINE)
 *   5. a parity check against the reference site (engine operation site_parity)
 * Everything goes through the engine (ZCL_MCP_SITE_ENGINE behind ZCL_MCP_CUST_ENGINE), so it works
 * the same in governed and legacy-adt mode.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { z } from "zod"
import { log } from "../connections"
import {
  callEngine, ensureEngineClass, isRunStillGoing, resolveCustomizingTransport,
  type EngineRequest, type EngineResponse,
} from "./customizingEngine"
import { ENGINE_VERSION } from "../abap/zcl_mcp_cust_engine"

const BUDGET_MS = 50_000            // the whole call, under the MCP client's 60 s
const PARITY_MIN_MS = 18_000        // start the parity check only with this much left

interface Fv { FIELD: string; VALUE: string }
export interface SiteCheck {
  REF_EXISTS: boolean; REF_VLFKZ: string; REF_KUNNR: string; REF_NAME: string; REF_BETRP: string
  REF_PROFILE: boolean; BP_GROUPING: string; ROLE_GROUPING: string; STD_COPY: boolean; STD_ADDRESS: boolean
  NEW_EXISTS: boolean; NEW_VLFKZ: string; NEW_KUNNR: string; NEW_NAME: string; NEW_BWKEY: string
  NEW_ADRNR: string; NEW_ADR_GROUP: string; NEW_PROFILE: boolean; NEW_BP: boolean; NEW_KNA1: boolean
  NEW_KNA1_ADRNR: string; NEW_KNA1_WERKS: string; NEW_WRF1: boolean; NEW_WRS1: boolean
  PROFILE_ROW: Fv[]; T001W_ROW: Fv[]
}
interface ParityCount { TABLE: string; FIELD: string; CLASS: string; REF: number; NEW: number; FLAG: boolean }
export interface Parity { CHECKED: number; SKIPPED: number; COMPLETE: boolean; EQUAL: number; DIFFERING: ParityCount[]; NOTES: string[] }

export interface SiteSpec { site: string; name: string; street?: string; postalCode?: string; city?: string }
export interface SiteCopyArgs {
  connectionId?: string
  refSite: string
  sites: SiteSpec[]
  commit?: boolean
  createTransport?: boolean
  transport?: string
  workItem?: string
  showAllTransports?: boolean
  skipTables?: string[]
  autoDeploy?: boolean
  icfPath?: string
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] })
const parse = <T>(r: EngineResponse): T | undefined => {
  try { return r.DATA_JSON ? JSON.parse(r.DATA_JSON) as T : undefined } catch { return undefined }
}
const valueOf = (row: Fv[], field: string) => row.find(f => f.FIELD === field)?.VALUE ?? ""

/** Why a parity difference is expected, or undefined when it is not. */
export function explainDifference(d: ParityCount, skip: string[]): string | undefined {
  if (skip.includes(d.TABLE)) return "left out on purpose (skipTables)"
  if (d.TABLE === "WLK1") return "listings: list articles with customizing_write(action: \"retail_listing\")"
  if (d.TABLE === "RFM_SITE_C_WRF1" && d.REF === 0 && d.NEW === 1) return "the plant profile row site_copy writes; the reference was made without one (e.g. with WB01)"
  if (["KNVV", "KNVP"].includes(d.TABLE) && d.REF === 0 && d.NEW > 0) return "SAP's copy gives the site customer the site's sales area; the reference customer has none"
  if (d.TABLE === "WSOF" && d.NEW < d.REF) return "assortment modules: a listing creates them (retail_listing)"
  if (["CKMLV", "CKMLV_LOG"].includes(d.TABLE) && d.NEW === 0) return "the material ledger record WB01 writes when its material ledger fields are filled; SAP's site copy does not (sites made otherwise have none either)"
  return undefined
}

/** The T001W row with the new site's name and address; undefined when nothing changes. */
export function patchedT001w(row: Fv[], spec: SiteSpec, refSite: string, refStreet: string): Fv[] | undefined {
  const want: Record<string, string> = { NAME1: spec.name.slice(0, 30) }
  const street = spec.street ?? (refStreet.includes(refSite) ? refStreet.split(refSite).join(spec.site) : undefined)
  if (street !== undefined) want.STRAS = street.slice(0, 30)
  if (spec.postalCode !== undefined) want.PSTLZ = spec.postalCode
  if (spec.city !== undefined) want.ORT01 = spec.city
  if (Object.entries(want).every(([f, v]) => valueOf(row, f) === v)) return undefined
  return row.map(f => (f.FIELD in want ? { FIELD: f.FIELD, VALUE: want[f.FIELD] } : f))
}

async function poll(connectionId: string | undefined, r: EngineResponse, deadline: number, icfPath?: string): Promise<EngineResponse> {
  if (!(r.STATUS === "pending" && r.RUN_ID)) return r
  const runId = r.RUN_ID
  while (Date.now() < deadline - 3_000) {
    await new Promise(res => setTimeout(res, 2_500))
    let s: EngineResponse
    try { s = await callEngine(connectionId, { operation: "status", run_id: runId }, icfPath) } catch { continue }
    if (s.STATUS && !isRunStillGoing(s.STATUS)) {
      return { ...r, STATUS: s.STATUS, ROWS_WRITTEN: s.ROWS_WRITTEN ?? r.ROWS_WRITTEN,
               TRANSPORT: s.TRANSPORT ?? r.TRANSPORT, MESSAGES: s.MESSAGES ?? r.MESSAGES, RUN_ID: undefined }
    }
    if (s.STATUS === "running") r = { ...r, STATUS: "running", MESSAGES: s.MESSAGES ?? r.MESSAGES }
  }
  return r
}

/** Direct write of full rows into a table without a maintenance view, keys recorded as R3TR TABU. */
async function writeRows(args: SiteCopyArgs, table: string, rows: Fv[][], onlyMissing: boolean,
  transport: string | undefined, deadline: number): Promise<EngineResponse> {
  const body: EngineRequest = {
    operation: "create", table, rows_json: JSON.stringify(rows), transport,
    only_missing: onlyMissing ? "X" : "", commit: "X", record_transport: transport ? "X" : "false",
    create_transport: "", view_name: "", transport_object: "TABU", cluster_name: "",
  }
  return poll(args.connectionId, await callEngine(args.connectionId, body, args.icfPath), deadline, args.icfPath)
}

export async function handleSiteCopy(args: SiteCopyArgs, extra?: { sessionId?: string }) {
  const started = Date.now()
  const deadline = started + BUDGET_MS
  const commit = args.commit === true
  const ref = (args.refSite ?? "").trim().toUpperCase()
  const skip = (args.skipTables ?? ["T320"]).map(t => t.trim().toUpperCase())
  const sites = (args.sites ?? []).map(s => ({ ...s, site: (s.site ?? "").trim().toUpperCase(), name: (s.name ?? "").trim() }))

  if (!ref || sites.length === 0 || sites.some(s => !s.site || !s.name)) {
    return text(`❌ site_copy needs refSite and sites: [{ site, name }], each with a site number and a name.`)
  }
  const dup = sites.find((s, i) => sites.findIndex(o => o.site === s.site) !== i || s.site === ref)
  if (dup) return text(`❌ site_copy stopped: site ${dup.site} is ${dup.site === ref ? "the reference site itself" : "listed twice"}.`)

  const lines: string[] = []
  if (args.autoDeploy !== false) {
    try {
      const d = await ensureEngineClass(args.connectionId)
      if (d.changed) lines.push(`(engine ${d.action} to v${ENGINE_VERSION})`)
    } catch (err) { log("WARN", "auto-deploy of engine class failed", err) }
  }
  lines.push(commit ? `✏️  SITE COPY from ${ref}` : `📋 DRY RUN — site copy from ${ref}, nothing written`)

  let transport = args.transport
  let unfinished: string | undefined
  let todo = false   // a dry run found something to do

  for (const spec of sites) {
    const out: string[] = ["", `── Site ${spec.site} "${spec.name}"`]
    lines.push(...out)
    const say = (l: string) => lines.push(`   ${l}`)
    if (Date.now() > deadline - 8_000) { unfinished = spec.site; say("not started: out of time for this call"); break }

    const check = async () => {
      const r = await callEngine(args.connectionId, { operation: "site_check", ref_site: ref, site: spec.site }, args.icfPath)
      if (r.STATUS !== "ok") throw new Error((r.MESSAGES ?? []).join(" ") || `site_check: ${r.STATUS}`)
      return { facts: parse<SiteCheck>(r), problems: r.MESSAGES ?? [] }
    }
    let { facts: c, problems } = await check()
    if (!c) { say("❌ site_check returned no data; update the engine (customizing_engine_bootstrap or abapGit)."); break }
    if (problems.length) {
      problems.forEach(p => say(`❌ ${p}`))
      say("Nothing was done for this site.")
      break
    }
    if (!c.STD_COPY) {
      say("❌ SAP's site copy (RFM_SITE_COPY_FROM_REFSITE_RFC) does not exist on this release, so a retail site cannot be copied the standard way here. Nothing was done.")
      break
    }

    // 1. the plant
    if (!c.NEW_EXISTS) {
      if (!commit) {
        const r = await callEngine(args.connectionId, { operation: "org_copy", org_unit: "WERKS", source_key: ref, target_key: spec.site,
          action: "COPY", commit: "", create_transport: "" }, args.icfPath)
        say(r.STATUS === "ok"
          ? `1. Plant: would copy plant ${ref} to ${spec.site} with ${r.ROWS_PLANNED ?? "its"} dependent customizing tables (org_copy WERKS)`
          : `1. Plant: ❌ org_copy dry run: ${(r.MESSAGES ?? []).join(" ")}`)
      } else {
        if (!args.createTransport) {
          say(`1. Plant: ❌ stopped. The plant copy records onto a Customizing request the entity copier creates itself; ` +
              `run again with createTransport: true to allow that.`)
          break
        }
        let r = await callEngine(args.connectionId, { operation: "org_copy", org_unit: "WERKS", source_key: ref, target_key: spec.site,
          action: "COPY", commit: "X", create_transport: "X" }, args.icfPath)
        r = await poll(args.connectionId, r, deadline, args.icfPath)
        if (isRunStillGoing(r.STATUS)) {
          say(`1. Plant: ⚙️  the plant copy is still running (run ${r.RUN_ID ?? ""}); run site_copy again in a minute to continue.`)
          unfinished = spec.site
          break
        }
        if (r.STATUS !== "ok") { say(`1. Plant: ❌ ${(r.MESSAGES ?? []).join(" ")}`); break }
        say(`1. Plant: ✓ copied from ${ref} (org_copy WERKS) on ${r.TRANSPORT ?? "the copier's request"}`)
        transport ??= r.TRANSPORT
        ;({ facts: c } = await check())
        if (!c?.NEW_EXISTS) { say("❌ the plant is still missing after the copy; nothing more was done."); break }
      }
    } else {
      say(`1. Plant: ✓ exists (T001W ${spec.site}, valuation area ${c.NEW_BWKEY})`)
    }

    // 2. name and address on T001W, plant profile row
    const complete = !!c.NEW_KUNNR && c.NEW_WRF1
    const addressDone = !!c.NEW_KNA1_ADRNR && c.NEW_ADRNR === c.NEW_KNA1_ADRNR
    if (!c.NEW_EXISTS || !complete || !addressDone) todo = true
    const refStreet = c.NEW_EXISTS ? valueOf(c.T001W_ROW, "STRAS") : ""
    const t001w = c.NEW_EXISTS && !complete ? patchedT001w(c.T001W_ROW, spec, ref, refStreet) : undefined
    const needProfile = !c.NEW_PROFILE && !complete
    if (commit && (t001w || needProfile) && !transport) {
      const tsel = await resolveCustomizingTransport({ table: "T001W", transport: args.transport, createTransport: args.createTransport,
        workItem: args.workItem, connectionId: args.connectionId, showAllTransports: args.showAllTransports }, true,
        `the site data of ${spec.site} (T001W, RFM_SITE_C_WRF1)`, extra?.sessionId)
      if (tsel.prompt) { lines.push("", tsel.prompt); unfinished = spec.site; break }
      if (tsel.engineCreates) {
        say("2. ❌ name your Customizing request with transport: the site data joins the plant copy's request when the plant is copied in the same call.")
        break
      }
      transport = tsel.transport
      tsel.confirm?.()
    }
    if (complete) {
      say(`2. Site data: ✓ already a retail site (customer ${c.NEW_KUNNR}); name and profile are left as they are`)
      if (c.NEW_NAME !== spec.name) say(`   note: its name is "${c.NEW_NAME}"; change it in the site and business partner, not here`)
    } else if (!c.NEW_EXISTS) {
      say(`2. Site data: would set T001W NAME1 "${spec.name}" and write the plant profile row (RFM_SITE_C_WRF1, profile ${c.REF_BETRP})`)
    } else {
      if (t001w) {
        const changed = t001w.filter(f => valueOf(c!.T001W_ROW, f.FIELD) !== f.VALUE).map(f => `${f.FIELD} "${f.VALUE}"`).join(", ")
        if (!commit) say(`2. Name and address: would set ${changed} on T001W`)
        else {
          const r = await writeRows(args, "T001W", [t001w], false, transport, deadline)
          if (r.STATUS !== "ok") { say(`2. Name and address: ❌ ${(r.MESSAGES ?? []).join(" ")}`); break }
          say(`2. Name and address: ✓ ${changed} on T001W (R3TR TABU on ${r.TRANSPORT ?? transport})`)
        }
      } else say(`2. Name and address: ✓ already set`)
      if (needProfile) {
        const prof = c.PROFILE_ROW.map(f => `${f.FIELD}=${f.VALUE}`).filter(s => !/=$|=0(\.00)?$/.test(s)).join(" ")
        if (!commit) say(`2. Plant profile: would write RFM_SITE_C_WRF1 ${prof} (from ${c.REF_PROFILE ? `${ref}'s row` : `${ref}'s WRF1`})`)
        else {
          const r = await writeRows(args, "RFM_SITE_C_WRF1", [c.PROFILE_ROW], true, transport, deadline)
          if (r.STATUS !== "ok") { say(`2. Plant profile: ❌ ${(r.MESSAGES ?? []).join(" ")}`); break }
          say(`2. Plant profile: ✓ RFM_SITE_C_WRF1 ${prof} (R3TR TABU on ${r.TRANSPORT ?? transport})`)
        }
      } else say(`2. Plant profile: ✓ RFM_SITE_C_WRF1 exists`)
    }

    // 3. SAP's standard site copy
    if (complete && addressDone) {
      say(`3. Standard copy: ✓ done (partner ${c.NEW_KUNNR}, site master data, one address ${c.NEW_ADRNR})`)
    } else if (!commit) {
      say(complete
        ? `3. Address: would point T001W at the customer address ${c.NEW_KNA1_ADRNR} and delete the copied plant address ${c.NEW_ADRNR}`
        : `3. Standard copy: would call RFM_SITE_COPY_FROM_REFSITE_RFC from ${ref}: business partner ${spec.site} ` +
          `(grouping ${c.BP_GROUPING}, roles ${c.ROLE_GROUPING}), customer, site master data, site assortment; ` +
          `then T001W on the customer address and the copied plant address deleted`)
    } else {
      if (Date.now() > deadline - 10_000) { unfinished = spec.site; say("3. not started: out of time for this call"); break }
      const r = await callEngine(args.connectionId, { operation: "site_copy_std", ref_site: ref, site: spec.site, commit: "X" }, args.icfPath)
      ;(r.MESSAGES ?? []).forEach(m => say(`   ${m}`))
      if (r.STATUS !== "ok") { say("3. Standard copy: ❌ stopped; see the messages above"); break }
      say(`3. Standard copy: ✓`)
    }

    // 4. the merchandise categories of the reference's own assortment (SAP's copy leaves them out)
    if (!c.NEW_EXISTS && !commit) {
      say(`4. Assortment categories: would add the merchandise categories of assortment ${ref} to assortment ${spec.site} (WRS6)`)
    } else if (Date.now() > deadline - 12_000) {
      say(`4. Assortment categories: not run (out of time); run site_copy again`)
    } else {
      const r = await callEngine(args.connectionId, { operation: "retail_assortment", assortment: spec.site, ref_assortment: ref,
        commit: commit ? "X" : "" }, args.icfPath)
      const w = parse<{ PLANNED: string[]; RESULT: string }>(r)
      const msgs = (r.MESSAGES ?? []).join(" ")
      if (r.STATUS === "ok" && w && w.PLANNED.length === 0) say(`4. Assortment categories: ✓ assortment ${spec.site} has those of ${ref}`)
      else if (r.STATUS === "ok" && w) {
        if (!commit) todo = true
        say(`4. Assortment categories: ${commit ? "✓" : "would add"} ${w.PLANNED.length} merchandise categor${w.PLANNED.length === 1 ? "y" : "ies"} of assortment ${ref} (WRS6)${commit ? "" : `; ${w.RESULT}`}`)
      } else if (/does not exist/.test(msgs)) say(`4. Assortment categories: · skipped (${msgs})`)
      else if (/not installed/.test(msgs)) say(`4. Assortment categories: · skipped: the engine's retail class (ZCL_MCP_RETAIL_ENGINE) is not installed`)
      else say(`4. Assortment categories: ❌ ${msgs}`)
    }

    // 5. parity with the reference
    if (c.NEW_EXISTS || commit) {
      if (deadline - Date.now() < PARITY_MIN_MS) {
        say(`5. Parity: not run (out of time); run site_copy again without commit to compare ${spec.site} with ${ref}`)
      } else {
        const r = await callEngine(args.connectionId, { operation: "site_parity", ref_site: ref, site: spec.site,
          skip: skip.join(","), budget_ms: Math.max(5_000, deadline - Date.now() - 5_000) }, args.icfPath)
        const p = parse<Parity>(r)
        if (r.STATUS !== "ok" || !p) say(`5. Parity: ❌ ${(r.MESSAGES ?? []).join(" ")}`)
        else {
          const unexpected = p.DIFFERING.filter(d => !explainDifference(d, skip))
          say(`5. Parity with ${ref}: ${p.CHECKED} table/field pairs on KUNNR/WERKS/ASORT/BWKEY${p.COMPLETE ? "" : " (stopped early: out of time)"}, ` +
              `${p.EQUAL} with equal rows, ${p.DIFFERING.length} different, ${unexpected.length} unexpected`)
          for (const d of p.DIFFERING) {
            const why = explainDifference(d, skip)
            say(`   ${why ? "·" : "⚠"} ${d.TABLE}.${d.FIELD} (class ${d.CLASS}): ${ref} ${d.REF}, ${spec.site} ${d.NEW}${why ? ` — ${why}` : ""}`)
          }
          p.NOTES.forEach(n => say(`   ${n}`))
        }
      }
    }
  }

  if (unfinished) lines.push("", `Not finished: run site_copy again with the same arguments; done steps are skipped.`)
  else if (!commit && todo) lines.push("", `To apply: run again with commit: true and createTransport: true (the plant copy creates its own Customizing request).`)
  return text(lines.join("\n"))
}

export function registerSiteCopyTool(server: McpServer): void {
  server.registerTool(
    "site_copy",
    {
      title: "Copy Retail Site (headless)",
      description:
        "Create retail sites from a reference retail site without the GUI (WB01 cannot run headless). " +
        "Per site: copy the plant with its customizing (org_copy WERKS), set the site's name and street on T001W and " +
        "its plant profile row (RFM_SITE_C_WRF1), then SAP's standard site copy (RFM_SITE_COPY_FROM_REFSITE_RFC): " +
        "business partner and customer from the reference partner, site master data, site assortment; T001W then uses " +
        "the customer address and the copied plant address is deleted. Ends with a parity check: row counts of the " +
        "reference and the new site in every table keyed on KUNNR, WERKS, ASORT or BWKEY, with the expected " +
        "differences explained. DRY RUN by default. Each step runs only when still missing, so a call that runs out " +
        "of time is simply repeated. It also adds the merchandise categories of the reference's own assortment (WRS6), " +
        "which SAP's copy leaves out. Listings (WLK1) are not copied: use retail_listing.",
      inputSchema: {
        refSite:      z.string().describe("Reference retail site to copy from (T001W-VLFKZ set, with site master data WRF1)"),
        sites:        z.array(z.object({
          site:       z.string().describe("New site number (up to 4 letters or digits); must not exist yet, or be a site this action started"),
          name:       z.string().describe("Site name (T001W-NAME1, and the business partner's name)"),
          street:     z.string().optional().describe("Street (T001W-STRAS). Default: the reference's street with the reference site number replaced"),
          postalCode: z.string().optional().describe("Postal code (T001W-PSTLZ). Default: the reference's"),
          city:       z.string().optional().describe("City (T001W-ORT01). Default: the reference's"),
        })).describe("The sites to create, e.g. [{ site: \"2HLW\", name: \"George Eco Stop\" }]"),
        commit:          z.boolean().optional().describe("Actually create the sites (default: false = dry run)"),
        createTransport: z.boolean().optional().describe("Required on commit when a plant is copied: the entity copier creates its own Customizing request; the site data then records onto the same request"),
        transport:       z.string().optional().describe("Customizing request for the site data (T001W name, plant profile) when the plant exists already"),
        workItem:        z.string().optional().describe("Name of the piece of work (e.g. a ticket); keeps using the same transport for it"),
        showAllTransports: z.boolean().optional().describe("When asking for a transport, list everyone's open requests"),
        skipTables:      z.array(z.string()).optional().describe("Tables whose difference from the reference is expected (default: [\"T320\"], the WM warehouse assignment)"),
        autoDeploy:      z.boolean().optional().describe("Auto-deploy/update the engine class if missing or outdated (default: true; legacy-adt mode only)"),
        icfPath:         z.string().optional().describe("SICF path of the engine (default: /sap/bc/zmcp_cust)"),
        connectionId:    z.string().optional().describe("SAP system connection ID"),
      },
    },
    handleSiteCopy,
  )
}
