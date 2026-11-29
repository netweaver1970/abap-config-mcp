/** Call one engine operation on a connection and print the JSON: engine.ts <conn> '<json request>' */
import { callEngine } from "../../src/tools/customizingEngine"
const [conn, json] = process.argv.slice(2)
callEngine(conn, JSON.parse(json)).then(r => {
  const out: Record<string, unknown> = { ...r }
  if (typeof r.DATA_JSON === "string") { try { out.DATA_JSON = JSON.parse(r.DATA_JSON) } catch { /* raw */ } }
  console.log(JSON.stringify(out, null, 1)); process.exit(0)
}).catch(e => { console.error(String(e?.message ?? e)); process.exit(1) })
