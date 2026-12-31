import { describe, it, expect, beforeEach, afterEach } from "vitest"
import * as fs from "fs"
import * as os from "os"
import * as path from "path"
import { endpointUrl, splitUrl, normalizeInstance } from "../src/systems/endpoint"
import { setSecretStoreForTests, setPromptForTests, accountFor, type SecretStore } from "../src/systems/credentials"
import { runSystems, type SystemsIo, type Net } from "../src/systems/cli"

// A memory credential store and a fake network: nothing here touches the OS keychain or SAP.
let secrets: Map<string, string>
const memStore = (): SecretStore => ({
  name: "test store",
  get: a => secrets.get(a),
  set: (a, s) => { secrets.set(a, s) },
  remove: a => secrets.delete(a),
})
let out: string[]
const io = (password = "s3cret", tty = true): SystemsIo => ({
  out: s => { out.push(s) },
  isTty: tty,
  askHidden: async () => password,
  readStdin: async () => password + "\n",
})
const net = (answers: Record<string, "ok" | "cert" | "none"> = {}, logon = "ok"): Net & { probed: string[] } => {
  const probed: string[] = []
  return { probed, probe: async u => { probed.push(u); return answers[u] ?? "none" }, logon: async () => logon }
}

let dir: string, file: string, home: string | undefined
beforeEach(() => {
  secrets = new Map(); out = []
  setSecretStoreForTests(memStore())
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "abap-systems-"))
  file = path.join(dir, "connections.json")
  home = process.env.HOME
  process.env.HOME = dir   // migrate scans ~/.claude.json, the launchd plist …: only the temp dir
})
afterEach(() => {
  setSecretStoreForTests(undefined); setPromptForTests(undefined)
  process.env.HOME = home
  fs.rmSync(dir, { recursive: true, force: true })
})
const read = () => JSON.parse(fs.readFileSync(file, "utf8"))

describe("endpoint", () => {
  it("builds the ICM default URL from host and instance", () => {
    expect(endpointUrl({ host: "sapdev", instance: "00" })).toBe("http://sapdev:8000")
    expect(endpointUrl({ host: "sapdev", instance: "1", https: true })).toBe("https://sapdev:44301")
    expect(endpointUrl({ host: "sapdev", instance: "00", https: true, port: 8443 })).toBe("https://sapdev:8443")
    expect(endpointUrl({ host: "x", instance: "00", url: "https://wd.example.com/" })).toBe("https://wd.example.com")   // url wins
  })
  it("names what is missing", () => {
    expect(() => endpointUrl({ host: "sapdev" }, "QAS")).toThrow(/QAS: "instance"/)
    expect(() => endpointUrl({}, "QAS")).toThrow(/url.*host/)
    expect(() => normalizeInstance("123")).toThrow(/00-99/)
  })
  it("splits only ICM default ports into host + instance", () => {
    expect(splitUrl("http://sapcar:8001")).toEqual({ host: "sapcar", instance: "01", https: false })
    expect(splitUrl("https://s4:44300/")).toEqual({ host: "s4", instance: "00", https: true })
    expect(splitUrl("http://s4hana2025:8088")).toEqual({ host: "s4hana2025", instance: "88", https: false })
    expect(splitUrl("https://wd.example.com")).toEqual({ url: "https://wd.example.com" })      // 443: a web dispatcher
    expect(splitUrl("http://proxy:8000/sap-dev")).toEqual({ url: "http://proxy:8000/sap-dev" }) // a path: keep the URL
  })
})

describe("systems add", () => {
  it("probes HTTPS then HTTP, keeps the password out of the file", async () => {
    const n = net({ "http://sapqas:8001": "ok" })
    const rc = await runSystems(["add", "qas", "--host", "sapqas", "--instance", "1", "--client", "200", "--user", "DEV1"], io(), n, file)
    expect(rc).toBe(0)
    expect(n.probed).toEqual(["https://sapqas:44301/sap/public/ping".replace("/sap/public/ping", ""), "http://sapqas:8001"])
    const c = read().connections[0]
    expect(c).toMatchObject({ id: "QAS", host: "sapqas", instance: "01", https: false, client: "200", username: "DEV1", credential: "os" })
    expect(c.password).toBeUndefined()
    expect(fs.readFileSync(file, "utf8")).not.toContain("s3cret")
    expect(secrets.get(accountFor("QAS", "DEV1"))).toBe("s3cret")
    expect(fs.statSync(file).mode & 0o077).toBe(0)
  })
  it("accepts a self-signed certificate it found on HTTPS", async () => {
    await runSystems(["add", "DEV", "--host", "sapdev", "--instance", "00", "--client", "100", "--user", "U"], io(), net({ "https://sapdev:44300": "cert" }), file)
    expect(read().connections[0]).toMatchObject({ https: true, allowSelfSigned: true })
  })
  it("takes a URL for a web dispatcher, without probing", async () => {
    const n = net()
    await runSystems(["add", "PRD", "--url", "https://sap.example.com/", "--client", "100", "--user", "READ"], io(), n, file)
    expect(n.probed).toEqual([])
    expect(read().connections[0]).toMatchObject({ id: "PRD", url: "https://sap.example.com" })
  })
  it("saves nothing when SAP refuses the logon", async () => {
    const rc = await runSystems(["add", "QAS", "--host", "h", "--instance", "00", "--http", "--user", "U"], io(), net({}, "denied"), file)
    expect(rc).toBe(1)
    expect(fs.existsSync(file)).toBe(false)
    expect(secrets.size).toBe(0)
  })
  it("asks the OS dialog when there is no terminal, and refuses an existing id without --replace", async () => {
    let asked = ""
    setPromptForTests(m => { asked = m; return "fromdialog" })
    await runSystems(["add", "QAS", "--host", "h", "--instance", "00", "--http", "--user", "U", "--client", "200"], io("x", false), net(), file)
    expect(asked).toBe("SAP password for U on QAS, client 200")
    expect(secrets.get("QAS/U")).toBe("fromdialog")
    expect(await runSystems(["add", "QAS", "--host", "h", "--instance", "00", "--http", "--user", "U"], io(), net(), file)).toBe(1)
  })
  it("lists systems with where each password is, never the password", async () => {
    fs.writeFileSync(file, JSON.stringify({ connections: [
      { id: "A", host: "h", instance: "00", username: "U", credential: "os" },
      { id: "B", url: "http://b:8000", username: "U", password: "plain" },
    ] }))
    secrets.set("A/U", "x")
    await runSystems(["list"], io(), net(), file)
    const txt = out.join("\n")
    expect(txt).toMatch(/A .*h, instance 00.*password: test store/)
    expect(txt).toMatch(/B .*http:\/\/b:8000.*in the file \(plain text\)/)
    expect(txt).not.toContain("plain\"")
  })
  it("removes a system and its stored password", async () => {
    fs.writeFileSync(file, JSON.stringify({ connections: [{ id: "A", host: "h", instance: "00", username: "U", credential: "os" }], defaultConnection: "A" }))
    secrets.set("A/U", "x")
    await runSystems(["remove", "a"], io(), net(), file)
    expect(read()).toEqual({ connections: [] })
    expect(secrets.size).toBe(0)
  })
})

describe("systems migrate", () => {
  const old = () => path.join(dir, "old", "connections.json")
  beforeEach(() => {
    fs.mkdirSync(path.dirname(old()))
    fs.writeFileSync(old(), JSON.stringify({
      connections: [
        { id: "CAR", url: "http://sapcar:8001", username: "BASIS", password: "pw1", client: "600" },
        { id: "WD", url: "https://wd.example.com", username: "U", password: "pw2", client: "100" },
        { id: "PU", url: "http://p:8000", logon: "per-user" },
      ],
      server: { port: 4999, mode: "legacy-adt", apiKey: "k" },
    }))
    fs.writeFileSync(path.join(dir, ".claude.json"), JSON.stringify({ mcpServers: { abap: { type: "http", url: "http://localhost:4999/mcp" }, other: { command: "x" } } }))
  })

  it("only shows the plan without --apply", async () => {
    await runSystems(["migrate", "--from", old()], io(), net(), file)
    expect(out.join("\n")).toMatch(/CAR: http:\/\/sapcar:8001 -> sapcar, instance 01/)
    expect(out.join("\n")).toMatch(/user MCP server "abap" in .*\.claude\.json \(--retire-http removes it\)/)
    expect(fs.existsSync(file)).toBe(false)
    expect(secrets.size).toBe(0)
  })

  it("moves passwords to the OS store, converts URLs, keeps a backup and the server section", async () => {
    expect(await runSystems(["migrate", "--from", old(), "--apply"], io(), net(), file)).toBe(0)
    const d = read()
    expect(d.connections.find((c: any) => c.id === "CAR")).toMatchObject({ host: "sapcar", instance: "01", https: false, credential: "os" })
    expect(d.connections.find((c: any) => c.id === "WD")).toMatchObject({ url: "https://wd.example.com", credential: "os" })
    expect(d.connections.find((c: any) => c.id === "PU")).toMatchObject({ logon: "per-user" })
    expect(JSON.stringify(d)).not.toMatch(/pw1|pw2/)
    expect(d.server).toEqual({ port: 4999, mode: "legacy-adt", apiKey: "k" })
    expect(secrets.get("CAR/BASIS")).toBe("pw1")
    expect(secrets.get("WD/U")).toBe("pw2")
    expect(fs.existsSync(old())).toBe(false)
    expect(fs.readdirSync(path.dirname(old())).some(f => f.includes("pre-migration"))).toBe(false)   // never next to the source
    const bdir = path.join(path.dirname(file), "backups")
    expect(fs.readdirSync(bdir).some(f => f.startsWith("connections.json.pre-migration-"))).toBe(true)
    expect(fs.statSync(bdir).mode & 0o777).toBe(0o700)
    expect(JSON.parse(fs.readFileSync(path.join(dir, ".claude.json"), "utf8")).mcpServers.abap).toBeDefined()   // only with --retire-http
  })

  it("--retire-http removes the old client entry, with a backup", async () => {
    await runSystems(["migrate", "--from", old(), "--apply", "--retire-http"], io(), net(), file)
    const j = JSON.parse(fs.readFileSync(path.join(dir, ".claude.json"), "utf8"))
    expect(j.mcpServers.abap).toBeUndefined()
    expect(j.mcpServers.other).toBeDefined()
    expect(fs.readdirSync(dir).some(f => f.startsWith(".claude.json.pre-migration-"))).toBe(true)
  })
})

describe("loadConfig with host/instance and the OS store", () => {
  it("builds the URL and reads the password from the store", async () => {
    fs.writeFileSync(file, JSON.stringify({ connections: [{ id: "QAS", host: "sapqas", instance: "01", https: true, username: "U", client: "200", credential: "os" }] }))
    secrets.set("QAS/U", "fromstore")
    const saved = { cfg: process.env.ABAP_MCP_CONFIG, url: process.env.SAP_URL }
    process.env.ABAP_MCP_CONFIG = file
    delete process.env.SAP_URL
    try {
      const { vi } = await import("vitest")
      vi.resetModules()
      const cred = await import("../src/systems/credentials")
      cred.setSecretStoreForTests(memStore())
      const { loadConfig } = await import("../src/config")
      const c = loadConfig().connections[0]
      expect(c.url).toBe("https://sapqas:44301")
      expect(c.password).toBe("fromstore")
    } finally {
      process.env.ABAP_MCP_CONFIG = saved.cfg
      if (saved.cfg === undefined) delete process.env.ABAP_MCP_CONFIG
      process.env.SAP_URL = saved.url
    }
  })
})
