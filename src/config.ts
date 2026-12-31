import * as fs from "fs"
import * as path from "path"
import * as os from "os"
import { endpointUrl, normalizeInstance } from "./systems/endpoint"
import { osStore, accountFor } from "./systems/credentials"

export interface ConnectionConfig {
  id: string
  /**
   * Base URL. In the file it may be left out for host + instance (+ https / port): loadConfig fills it
   * in. Give a URL when the system is reached through a web dispatcher or proxy on another box.
   */
  url: string
  /** Application server host, with `instance` (system number): the URL becomes http://host:80NN or https://host:443NN. */
  host?: string
  instance?: string
  https?: boolean
  /** Only for a non-standard ICM port. */
  port?: number
  /**
   * Where the password is: "os" = the OS credential store (Keychain / Credential Manager / Secret
   * Service, see src/systems/credentials.ts), set with `abap-config-mcp systems add|password`.
   * Without it, `password` in this file (the old way). SAP_PASSWORD_<ID> in the environment wins over both.
   */
  credential?: "os"
  /** Shared logon only. For a per-user connection the file's value is ignored and the client's header user is used. */
  username: string
  password: string
  /**
   * "shared" (default): every call logs on with username/password from this file.
   * "per-user": each MCP client sends its own SAP user in X-SAP-User / X-SAP-Password
   * headers (see src/logon.ts); username/password here are optional and ignored.
   */
  logon?: "shared" | "per-user"
  client?: string
  language?: string
  /** Accept self-signed / untrusted TLS certificates (common on SAP dev systems). */
  allowSelfSigned?: boolean
  /** Optional PEM CA certificate (string) to trust for HTTPS connections. */
  ca?: string
  /** Request timeout in milliseconds (default: library default). */
  timeout?: number
  /**
   * How the server talks to this system. "adt" (default): the ADT REST API.
   * "soap-rfc": SAP's SOAP RFC service (/sap/bc/soap/rfc) for releases without
   * ADT — read-only, a subset of the tools (see docs/soap-rfc-connections.md).
   */
  protocol?: "adt" | "soap-rfc"
  /**
   * Approval gate (spec 005): "required" = a customizing commit runs only a package that the user
   * approved with `abap-config-mcp approve <hash>`. Default "off". Env ABAP_MCP_APPROVAL overrides.
   */
  approval?: "required" | "off"
  /** A Markdown configuration record per commit (default: on when approval is required). Env ABAP_MCP_RECORD. */
  record?: boolean
  /** Directory for the records (default ~/.abap-config-mcp/records). Env ABAP_MCP_RECORDS. */
  records?: string
}

export interface ServerConfig {
  port?: number
  apiKey?: string
  /** "governed" (default) or "legacy-adt" ("direct" is the old name): see src/mode.ts. The ABAP_MCP_MODE environment variable wins. */
  mode?: "governed" | "legacy-adt" | "direct"
}

export interface Config {
  connections: ConnectionConfig[]
  /** Connection used when a tool call names none (default: the first one). Env ABAP_MCP_DEFAULT_CONNECTION overrides it. */
  defaultConnection?: string
  server?: ServerConfig
}

/** An env value, or undefined when blank or an unfilled `${user_config.x}` placeholder. */
function env(name: string): string | undefined {
  const v = process.env[name]?.trim()
  return v && !v.startsWith("${") ? v : undefined
}

/**
 * A single connection taken from SAP_* environment variables — how the Claude
 * Desktop extension passes the system entered in its install form. Used only
 * when no ABAP_MCP_CONFIG file is given.
 */
export function connectionFromEnv(): ConnectionConfig | null {
  const url = env("SAP_URL")
  if (!url) return null
  const username = env("SAP_USER")
  const password = env("SAP_PASSWORD")
  if (!username || !password) {
    console.error("SAP_URL is set but SAP_USER / SAP_PASSWORD are missing.")
    process.exit(1)
  }
  const timeout = parseInt(env("SAP_TIMEOUT_MS") ?? "", 10)
  return {
    id: env("SAP_ID") ?? "DEV",
    url: url.replace(/\/+$/, ""),
    username,
    password,
    client: env("SAP_CLIENT"),
    language: env("SAP_LANGUAGE") ?? "EN",
    allowSelfSigned: /^(1|true|yes)$/i.test(env("SAP_ALLOW_SELF_SIGNED") ?? ""),
    ...(timeout > 0 ? { timeout } : {}),
  }
}

/**
 * The file `abap-config-mcp systems` edits: ABAP_MCP_CONFIG, else the first existing file of the
 * usual places, else ~/.abap-mcp/connections.json (never the working directory, which for a plugin
 * is whatever project is open).
 */
export function systemsFilePath(): string {
  const explicit = env("ABAP_MCP_CONFIG")
  if (explicit) return explicit.replace(/^~(?=[\\/])/, os.homedir())
  const home = [path.join(os.homedir(), ".abap-mcp", "connections.json"), path.join(os.homedir(), ".config", "abap-mcp", "connections.json")]
  return home.find(p => fs.existsSync(p)) ?? home[0]
}

function resolveConfigPath(): string {
  const explicit = env("ABAP_MCP_CONFIG")
  if (explicit) return explicit.replace(/^~(?=\/)/, os.homedir())

  const candidates = [
    path.join(process.cwd(), "connections.json"),
    path.join(os.homedir(), ".abap-mcp", "connections.json"),
    path.join(os.homedir(), ".config", "abap-mcp", "connections.json"),
  ]

  for (const p of candidates) {
    if (fs.existsSync(p)) return p
  }

  return candidates[0]
}

let _config: Config | null = null

export function loadConfig(): Config {
  if (_config) return _config

  if (!env("ABAP_MCP_CONFIG")) {
    const fromEnv = connectionFromEnv()
    if (fromEnv) {
      _config = { connections: [fromEnv] }
      return _config
    }
  }

  const configPath = resolveConfigPath()

  if (!fs.existsSync(configPath)) {
    console.error(`No config file found. Create one at: ${configPath}`)
    console.error(`See connections.example.json for the format.`)
    process.exit(1)
  }

  const raw = fs.readFileSync(configPath, "utf-8")
  _config = JSON.parse(raw) as Config

  if (!_config.connections || _config.connections.length === 0) {
    console.error("No connections defined in config file.")
    process.exit(1)
  }

  // A mistyped protocol must not silently mean ADT: ADT logons would then go to a system without ADT.
  const badProtocol = _config.connections.find(c => c.protocol !== undefined && c.protocol !== "adt" && c.protocol !== "soap-rfc")
  if (badProtocol) {
    console.error(`Connection ${badProtocol.id}: unknown protocol ${JSON.stringify(badProtocol.protocol)} (use "adt" or "soap-rfc").`)
    process.exit(1)
  }

  // host + instance -> url; passwords from the OS store or the environment.
  for (const c of _config.connections) {
    try {
      if (c.instance !== undefined) c.instance = normalizeInstance(c.instance)
      c.url = endpointUrl(c, `Connection ${c.id}`)
    } catch (e) {
      console.error((e as Error).message)
      process.exit(1)
    }
    const fromEnv = env(`SAP_PASSWORD_${c.id.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`)
    if (fromEnv) c.password = fromEnv
    else if (c.credential === "os" && c.logon !== "per-user") {
      const store = osStore()
      const pw = store?.get(accountFor(c.id, c.username))
      if (pw === undefined) {
        console.error(`Connection ${c.id}: no password for ${c.username} in the ${store?.name ?? "OS credential store (none found on this machine)"}. ` +
          `Set it with: abap-config-mcp systems password ${c.id}`)
        process.exit(1)
      }
      c.password = pw
    }
  }

  // Shared connections log on with the file's user; a per-user one takes it from the client.
  for (const c of _config.connections) {
    if (c.logon !== undefined && c.logon !== "shared" && c.logon !== "per-user") {
      console.error(`Connection ${c.id}: unknown logon ${JSON.stringify(c.logon)} (use "shared" or "per-user").`)
      process.exit(1)
    }
    if (c.logon === "per-user") {
      c.username = ""   // ignored: the user comes from the client's headers
      c.password = ""
    } else if (!c.username || !c.password) {
      console.error(`Connection ${c.id}: username and password are required (or set "logon": "per-user" so each client sends its own).`)
      process.exit(1)
    }
  }

  return _config
}

export function getServerConfig(): ServerConfig {
  return loadConfig().server ?? {}
}
