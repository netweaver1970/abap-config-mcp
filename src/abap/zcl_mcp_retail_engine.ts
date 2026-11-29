/**
 * Optional ABAP class ZCL_MCP_RETAIL_ENGINE: the retail master data part of the engine.
 * ZCL_MCP_CUST_ENGINE hands every retail_* operation to it with a dynamic call. The retail
 * actions use it for the readiness check and for assortments, merchandise categories and
 * articles through SAP's BAPIs.
 */
import { readAbap } from "./loadSource"

export const RETAIL_ENGINE_CLASS_NAME = "ZCL_MCP_RETAIL_ENGINE"
export const RETAIL_ENGINE_CLASS_URL = `/sap/bc/adt/oo/classes/${RETAIL_ENGINE_CLASS_NAME.toLowerCase()}`

export function getRetailEngineSource(): string {
  return readAbap("zcl_mcp_retail_engine")
}
