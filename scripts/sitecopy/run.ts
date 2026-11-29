/** Run customizing_write site_copy directly: run.ts '<json args>' (connection from connections.json). */
import { handleSiteCopy } from "../../src/tools/siteCopy"
handleSiteCopy(JSON.parse(process.argv[2])).then(r => { console.log(r.content[0].text); process.exit(0) })
  .catch(e => { console.error(String(e?.stack ?? e)); process.exit(1) })
