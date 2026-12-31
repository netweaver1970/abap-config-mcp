/**
 * Where a SAP system answers HTTP. A connection names it either the SAP way — application server
 * host + instance number (+ https) — or with a full URL, for a system reached through a web
 * dispatcher, load balancer or reverse proxy on another box. The URL wins when both are given.
 *
 * ICM default ports: HTTP 80<NN>, HTTPS 443<NN>, where NN is the instance (system) number.
 */

export interface Endpoint {
  url?: string
  host?: string
  /** Instance (system) number, "00".."99". */
  instance?: string
  https?: boolean
  /** Only when the ICM listens on a non-standard port. */
  port?: number
}

export function normalizeInstance(v: string | number | undefined): string | undefined {
  if (v === undefined || v === "") return undefined
  const s = String(v).trim()
  if (!/^\d{1,2}$/.test(s)) throw new Error(`instance number "${s}" must be 00-99`)
  return s.padStart(2, "0")
}

export function defaultPort(instance: string, https: boolean): number {
  const nn = Number(normalizeInstance(instance))
  return https ? 44300 + nn : 8000 + nn
}

/** The base URL of a connection, or an error that says which field is missing. */
export function endpointUrl(e: Endpoint, id = "connection"): string {
  if (e.url) return e.url.trim().replace(/\/+$/, "")
  if (!e.host) throw new Error(`${id}: give either "url", or "host" and "instance"`)
  const host = e.host.trim().replace(/^[a-z]+:\/\//i, "").replace(/[:/].*$/, "")
  const https = e.https ?? false
  if (e.port) return `${https ? "https" : "http"}://${host}:${e.port}`
  if (e.instance === undefined || e.instance === "") throw new Error(`${id}: "instance" (the system number, e.g. 00) is missing for host ${host}`)
  return `${https ? "https" : "http"}://${host}:${defaultPort(e.instance, https)}`
}

/**
 * The reverse, for migrating a URL-only connection: host + instance when the port is an ICM default
 * (80NN / 443NN on the matching scheme) and there is no path, otherwise the URL stays as it is.
 */
export function splitUrl(url: string): Endpoint {
  let u: URL
  try { u = new URL(url) } catch { return { url } }
  const https = u.protocol === "https:"
  const port = u.port ? Number(u.port) : (https ? 443 : 80)
  const path = u.pathname.replace(/\/+$/, "")
  const nn = https ? port - 44300 : port - 8000
  if (!path && !u.search && nn >= 0 && nn <= 99) return { host: u.hostname, instance: String(nn).padStart(2, "0"), https }
  return { url: url.replace(/\/+$/, "") }
}

/** One line for listings: "host, instance 00, https" or the URL. */
export function describeEndpoint(e: Endpoint): string {
  if (e.url) return e.url
  return `${e.host}, instance ${e.instance ?? "?"}${e.https ? ", https" : ""}${e.port ? `, port ${e.port}` : ""}`
}
