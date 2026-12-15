/**
 * The user's side of the approval gate (spec 005), run in the user's own terminal:
 *
 *   abap-config-mcp approve <hash>   show a package and approve it (needs a terminal; type the hash's end)
 *   abap-config-mcp approvals        list packages and their state
 *   abap-config-mcp reject <hash>    delete a package
 *   abap-config-mcp audit verify     check the audit log's hash chain
 *
 * No MCP tool does any of this.
 */
import * as readline from "readline"
import {
  findPackage, listPackages, approvalState, writeApproval, deletePackage, audit, verifyAudit, auditPath, isUsed, type Package,
} from "./governance/store"

export const CLI_COMMANDS = new Set(["approve", "approvals", "reject", "audit"])

export interface CliIo {
  out: (s: string) => void
  isTty: boolean
  ask: (q: string) => Promise<string>
}

const stdIo = (): CliIo => ({
  out: s => process.stdout.write(s + "\n"),
  isTty: !!process.stdin.isTTY && !!process.stdout.isTTY,
  ask: q => new Promise(res => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
    rl.question(q, a => { rl.close(); res(a) })
  }),
})

function describe(hash: string, p: Package): string[] {
  const a = p.args
  const req = a.recordTransport === false ? "none (recordTransport: false)" : a.transport ? String(a.transport)
    : a.createTransport ? `a new request${a.transportText ? ` "${a.transportText}"` : ""}` : a.workItem ? `the request of work item ${a.workItem}` : "(named by the call)"
  const lines = [
    `Package   ${hash}`,
    `System    ${p.connection}  ${p.host}  client ${p.client}`,
    `Tool      ${p.tool}${a.action ? ` (${a.action})` : ""}`,
    `Request   ${req}`,
    `Created   ${p.created}`,
    `Expires   ${p.expires}`,
    "",
    "Arguments:",
    ...Object.entries(a).filter(([k]) => k !== "connectionId").map(([k, v]) => `  ${k}: ${typeof v === "object" ? JSON.stringify(v) : v}`),
  ]
  if (p.before) {
    lines.push("", `Rows in ${p.before.table} now (${p.before.rows.length}):`)
    if (!p.before.rows.length) lines.push("  none: every planned key is new")
    for (const r of p.before.rows.slice(0, 20)) lines.push("  " + Object.entries(r).filter(([, v]) => v !== "").map(([k, v]) => `${k}=${v}`).join(" "))
    if (p.before.rows.length > 20) lines.push(`  … ${p.before.rows.length - 20} more`)
  }
  lines.push("", "Dry run (what SAP will do):", ...p.plan.split("\n").map(l => "  " + l))
  return lines
}

export async function runCli(argv: string[], io: CliIo = stdIo()): Promise<number> {
  const [cmd, arg] = argv
  if (cmd === "approvals") {
    const all = listPackages()
    if (!all.length) { io.out("No packages."); return 0 }
    for (const { hash, pkg } of all) {
      const st = approvalState(hash, pkg)
      const state = st.ok ? "approved" : isUsed(hash) ? "used" : st.reason
      io.out(`${hash.slice(0, 16)}  ${state.padEnd(12)}  ${pkg.connection}/${pkg.client}  ${pkg.tool}${pkg.args.action ? `(${pkg.args.action})` : ""}  ${String(pkg.args.table ?? pkg.args.orgUnit ?? "")}  expires ${pkg.expires}`)
    }
    return 0
  }
  if (cmd === "audit") {
    if (arg !== "verify") { io.out("Usage: abap-config-mcp audit verify"); return 2 }
    const r = verifyAudit()
    io.out(r.broken ? `${auditPath()}: chain BROKEN at line ${r.broken} of ${r.lines}` : `${auditPath()}: ${r.lines} line(s), chain intact`)
    return r.broken ? 1 : 0
  }
  if (cmd === "reject") {
    const f = arg ? findPackage(arg) : undefined
    if (!f) { io.out(`No package ${arg ?? ""}.`); return 1 }
    deletePackage(f.hash)
    audit("rejected", { package: f.hash, conn: f.pkg.connection, tool: f.pkg.tool })
    io.out(`Package ${f.hash.slice(0, 12)}… deleted.`)
    return 0
  }
  if (cmd === "approve") {
    if (!io.isTty) { io.out("Refused: approve needs an interactive terminal. Run it yourself in your own terminal."); return 2 }
    const f = arg ? findPackage(arg) : undefined
    if (!f) { io.out(`No package ${arg ?? ""} (or its file was changed after the dry run).`); return 1 }
    const st = approvalState(f.hash, f.pkg)
    if (!st.ok && (st.reason === "used" || st.reason === "expired")) { io.out(`Package cannot be approved: ${st.reason}${st.detail ? ` (${st.detail})` : ""}.`); return 1 }
    if (st.ok) { io.out(`Already approved by ${st.approval.user} at ${st.approval.at}.`); return 0 }
    for (const l of describe(f.hash, f.pkg)) io.out(l)
    io.out("")
    const want = f.hash.slice(-6)
    const typed = (await io.ask(`To approve, type the last 6 characters of the package hash: `)).trim().toLowerCase()
    if (typed !== want) { io.out("Not approved: the characters do not match."); return 1 }
    const a = writeApproval(f.hash)
    audit("approved", { package: f.hash, conn: f.pkg.connection, tool: f.pkg.tool, user: a.user })
    io.out(`Approved by ${a.user} at ${a.at}. The agent can now commit it once, before ${f.pkg.expires}.`)
    return 0
  }
  io.out("Commands: approve <hash> | approvals | reject <hash> | audit verify")
  return 2
}
