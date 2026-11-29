/** Run one retail handler: run.ts <check|assortment|merchcat|article|listing|build> '<json args>' */
import * as r from "../../src/tools/retail"
import { handleRetailListing } from "../../src/tools/customizingEngine"
import { handleRetailBuild } from "../../src/tools/retailBuild"
const [which, json] = process.argv.slice(2)
const args = JSON.parse(json)
const fn: Record<string, (a: never) => Promise<{ content: { text: string }[] }>> = {
  check: r.handleRetailCheck as never, assortment: r.handleRetailAssortment as never, merchcat: r.handleRetailMerchCat as never,
  article: r.handleRetailArticle as never, listing: handleRetailListing as never, build: handleRetailBuild as never,
}
const f = fn[which]
if (!f) { console.error(`unknown handler ${which}`); process.exit(2) }
f(args as never).then(o => { console.log(o.content[0].text); process.exit(0) }).catch(e => { console.error(String(e?.message ?? e)); process.exit(1) })
