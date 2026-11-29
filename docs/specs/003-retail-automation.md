# 003: retail master data, headless and the standard way

Status: built and tested on S4 (A4H/250), 29 Nov 2026, engine 0.13.0. Follows 002 (`site_copy`). The
aim: a retail structure (merchandise categories, sites, assortments, articles, listings) built from a
description without the GUI, with SAP's own functions, and a check that names what will stop it.

All of it runs in the optional engine class `ZCL_MCP_RETAIL_ENGINE` (operations `retail_*`), which
`ZCL_MCP_CUST_ENGINE` calls dynamically, so it works the same in governed and legacy-adt mode. Retail
tables, types and functions are named only dynamically: the class activates on CAR (no ERP tables) and
answers there that the system has no plants.

## 1. `customizing(action: "retail_check")`, read-only

Per system, site, assortment, article and article-in-assortment, each finding with level (blocking,
warning, information, passed) and the transaction or action that fixes it:

| Area | Check | Why |
|---|---|---|
| system | RFC server group DEFAULT (RZLLITAB) | SAP's listing updates WLK1 in parallel on it; without it the listing reports success and writes nothing |
| system | TWPA-LIKON | "create listing conditions = no": the listing writes no WLK1 and reports success |
| system | TWPA-WKZWA | merchandise categories need a merchandise category article |
| system | SAP's functions exist | the matching action is not available otherwise |
| site | T001W, VLFKZ, KUNNR, WRF1 | a plant is not a retail site; a site without customer has no site master data |
| site | RFM_SITE_C_WRF1 | sites made with WB01 have no plant profile row; SAP's copy and "Manage Retail Sites" stop on it |
| site | TWRF2-BP_GRP_SITE | copying sites with the profile cannot create partners |
| site | KNA1, KNA1-WERKS, shared address | WB01 and SAP's copy link the customer back and share one address |
| site | WRSZ | a site in no assortment gets nothing listed |
| site | KNVV for the site's sales area | store orders and POS sales need it |
| assortment | WRS1, WRST, WRSZ, WRS6, TVKOV | no users: a listing reaches no site; no merchandise categories: WM 589 |
| article | MARA, ATTYP, LVORM, T023, MAW1, MVKE | a material without article category cannot be listed or sold (MG 531), and that cannot be fixed later |
| article in assortment | MVKE of the assortment's distribution chain | WM 028 |
| article in assortment | listing procedure (MVKE/MAW1 LSTFL or LSTVZ for DCs), TWLV | WM 006 when blank |
| article in assortment | the procedure's steps P or K and the article's merchandise category in WRS6 | WM 589; proven on S4 that the profile step P alone (procedure Z1) also looks the category up |
| article in assortment | TWLV-VKP_CHECK | needs a sales price (WM 127) |
| article in assortment | listed (WLK1) but no MARC for the assortment's sites | stock, replenishment and POS outbound need the site data |

`retail_listing` now runs the check for the requested article/assortment pairs and shows the problems
before it lists.

## 2. `customizing_write(action: "retail_assortment")`

`BAPI_ASSORTMENT_MAINTAINDATA` (WSOA1/WSOA2's function): a new assortment (name, type store/dc/general,
distribution chain, valid from; status 1, listing conditions on, as the existing ones), merchandise
categories (WRS6, with assortment grade) and users (WRSZ: site customer, next sequence number,
store or DC by T001W-VLFKZ, division 00). Only what is missing is sent, so a repeat changes nothing.
A dry run calls the BAPI and rolls back (verified: nothing persists), so it shows SAP's validation.

Tested: WRS6 0101 and 520901 (grade 2) for ZSC2; new general assortment ZT_GEN1 (ZA04/10) with
520901 and users ZSC2, ZSC3: WRS1/WRST/WRS6/WRSZ match the hand-made ones; repeat: "nothing to change".

## 3. `customizing_write(action: "retail_merchcat")`

WG21's function `MERCHANDISE_GROUP_MODIFY` reads its TABLES header lines, which a class cannot fill
(it wrote nothing and raised nothing). The category goes in the way SAP's ALE inbound creates one:

1. its class of type 026 with the reference's merchandise category flag: `CLMA_CLASS_CREATE`, then
   `COMMIT WORK` at once. The class is booked by `PERFORM BUCHEN ON COMMIT` from the class buffer, and
   the next function reads classes in the same function group, which replaces that buffer: committing
   only after it saves no class (seen on S4: T023 written, no KLAH row). WG21 also commits right after
   the class create.
2. `MERCHANDISE_GROUP_MODIFY_ALE` ('009') with the reference's T023 row (new key, the reference's
   merchandise category articles WWGDA/WWGPA cleared) and T023T in every language of the reference,
   with change documents; it commits.

That function commits itself, so the dry run only plans. Rerun-safe: a category with its class is
left alone; one without class gets it. Tested: ZMCT1 (after the first attempt left T023 without class)
and ZMCT2 from 520901: KLAH 026 WWSKZ 1, PRAUS X, status 1, SWOR text, as the reference.

## 4. `customizing_write(action: "retail_article")`

`BAPI_MATERIAL_MAINTAINDATA_RT` (MM41's function), filled from a reference article: header (type,
article category, merchandise category, basic and sales views), MARA and MAW1 field by field through
their data elements (a data element used twice in the source is skipped), MAKT per language of the
reference with the new name, MARM per unit, MVKE per distribution chain, MLAN mapped TAXMn to
TAX_TYPE_n/TAXCLASS_n with the country's tax types (TSTL). The reference's EANs are not copied; the
new EAN goes on the base unit and MEAN (GS1 check digit verified first). Numbers come from
`BAPI_MATERIAL_GETINTNUMBERRET` unless given. A dry run calls the BAPI and rolls back.

The playbook (§2b) had it that the BAPI has no slot for MARA-TAKLV and MAW1-WLADG. It has both
(`CLIENTDATA-TAX_CLASS`, `ADDNLCLIENTDATA-LOADINGGRP`); the client project created its articles this
way, and copying the reference fills them.

Tested: dry run from V100000 (number 261 taken, nothing persisted), then article 262 "Test article
copy 1", merchandise category ZMCT1, EAN 2000000001012: MARA, MAW1 (loading group 0001), two MVKE
(ZA04/10, ZA04/11 with LSTFL Z1, LSTVZ 01, item category NORM, the listing dates) as the reference;
SAP set the EAN category IE itself (in-store number).

End to end on S4: listing 262 into ZT_GEN1 first stopped with WM 589 (ZMCT1 not in WRS6, procedure
Z1 = P), which retail_check now predicts; after `retail_assortment` added ZMCT1, SAP's listing wrote
the WLK1 row. MARC was not created for the assortment's sites; the articles listed before on this box
have none either, and retail_check reports it.

## 5. `site_copy` for distribution centres and the site's assortment

`site_copy` already passed the supplier flags for a DC (T001W-VLFKZ B). Tested now with the DC ANDC
(BE01, profile ZDC) to ZDC1: grouping S100, roles S_CUVN; the partner has BPSITE, FLCU00/01 and
FLVN00/01 like ANDC, supplier ZDC1 (LFA1 account group 0100, WERKS ZDC1), one shared address.

The parity check found what SAP's copy leaves out: the merchandise categories of the reference's own
assortment (WRS6 ANDC 5, ZDC1 0; the copy takes the site's merchandise categories, WRF6, not the
assortment's). `site_copy` has a new step 4 for it: `retail_assortment` for the new site's
assortment with the reference site's assortment as `ref_assortment` (also a new parameter,
`refAssortment`, of the action), which adds the missing categories with their grades; a dry run
validates it. After it, ZDC1 matches ANDC with no unexpected difference. Newly explained:
WSOF (assortment modules, which a listing creates) and CKMLV/CKMLV_LOG (the material ledger record
WB01 writes only when its material ledger fields are filled; 2BQE, made with WB01 without them, has
none either). Plant request A4HK900283 (not released).

The site's POS and replenishment settings live in WRF1 and its dependent site data, which SAP's copy
takes over from the reference; nothing more was needed there.

## 6. `customizing_write(action: "retail_build")`

One plan, in dependency order: merchandise categories → sites (site_copy) → assortments → articles →
listings → retail_check over everything in it. Every step skips what exists (a category with its
class, a complete retail site via site_check, assortment entries, an article by its EAN or number, a
pair that is listed already), so a call that runs out of its 50 s is repeated with the same plan.
That is why the plan refuses an article without EAN or number. Listings name an article by its key,
name, EAN or number. A dry run validates each step with SAP where its prerequisites exist, and says
"validated at commit" where they are only planned.

Tested on S4: a plan with category ZMCT3 (from 520901), store ZSC4 (from 2BQE), general assortment
ZT_GEN2 (ZA04/10, ZMCT3, users ZSC4 and ZSC2), article "Build test cola" (from 262, EAN 2000000001029,
ZMCT3) and its listing into ZT_GEN2: dry run planned and deferred correctly; the commit built all of
it in one call (article 263, plant request A4HK900285, ZSC4 parity with 2BQE without unexpected
difference, one WLK1 row); the repeat skipped every step and ended "Done." in 8 s.

## Open: site data (MARC) from a listing

No listing on S4 creates site data (MARC) for the assortment's sites, also not those made before.
TWPA-VLGFI and VLGVZ (the reference store and DC of the article master) are blank there; SAP's
listing extends an article to the sites with the data it has at those reference sites, so this is
the likely reason. retail_check reports both (system finding REFERENCE_SITES, and per listed pair
SITE_SEGMENTS). Not changed on S4: it is a client-wide setting, and the articles would also need
site data at the reference sites (retail_article could add PLANTDATA for them).

## Left on S4

ZMCT1, ZMCT2, ZMCT3, articles 262 and 263, assortments ZT_GEN1 and ZT_GEN2, WRS6 entries on ZSC2; DC ZDC1
(request A4HK900283), store ZSC4 (request A4HK900285).
Master data, no transport, except the plant copy.
