/**
 * Optional ABAP class ZCL_MCP_SITE_ENGINE: the retail site part of the engine. ZCL_MCP_CUST_ENGINE
 * hands every site_* operation to it with a dynamic call. customizing_write(action: "site_copy")
 * uses it to check a reference site, run SAP's standard site copy and compare the new site with
 * the reference.
 */
import { readAbap } from "./loadSource"

export const SITE_ENGINE_CLASS_NAME = "ZCL_MCP_SITE_ENGINE"
export const SITE_ENGINE_CLASS_URL = `/sap/bc/adt/oo/classes/${SITE_ENGINE_CLASS_NAME.toLowerCase()}`

export function getSiteEngineSource(): string {
  return readAbap("zcl_mcp_site_engine")
}
