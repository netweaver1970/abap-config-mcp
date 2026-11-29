# 002: `site_copy`, a headless retail site copy

Status: built and tested on S4, 29 Nov 2026 (engine 0.12.0); see "As built" at the end. Comes from a client project in which five retail sites were
built on the S/4HANA demo box (A4H/250) from one reference site without any GUI; the ABAP used there
lives in that project, not here.

## Why

- WB01 cannot run headless, not even as a background batch-input job. After screens 0101, 2100 and
  0401 it reaches "Copy Customizing for plant" (`SAPLPLANT_DISPLAY_CUSTOMIZING` 1001, FORM
  `DISPLAY_GRID`). That screen creates `CL_GUI_CUSTOM_CONTAINER` without a batch branch, so the session
  stops with DC006 "GUI cannot be reached" and 00 341. SM35 background processing creates nothing either.
- Once the company code has the material ledger live, T001K-MLAST / TCKM2-MATLED on SAPMWBE3 0401 are no
  longer input fields (00 347), so a recorded WB01 session also fails there.
- docs/retail-master-data-playbook.md §2a assumed there is no headless site route. Once one retail site
  exists, copying from it works.

## The recipe that worked (by hand, $TMP classes on S4)

Input: reference site REF (VLFKZ A), new site number NEW, its name, a valid-from date for the site
assortment.

1. **Business partner / customer NEW**: `BAPI_BUPA_CREATE_FROM_DATA` (on the demo box grouping Z110,
   external number = site number) with roles FLCU00 and FLCU01; CVI creates KNA1 and its address.
   Prerequisite for the next steps: KNA1 NEW exists with an ADRNR.
2. **Plant customizing**: `customizing_write(action: "org_copy")`, object WERKS, REF to NEW, commit, with a
   transport (ECOP_ORG_UNITS_IN_THE_DARK in a background job). It copies 385 plant-keyed tables, including
   T001W (VLFKZ A, BWKEY = NEW), T001K (with the material-ledger fields), T134M and T001L, and creates a
   new plant address. Not copied: T320 (storage location to WM warehouse), which is right for a shop.
3. **Site master data, written directly** (each write touches only blank fields or missing rows, so it can
   run again; all or nothing per site):
   - T001W: NAME1, STRAS, KUNNR = NEW, ADRNR = KNA1-ADRNR (as WB01 does, the plant address becomes the
     customer's). The engine cannot write T001W through a maintenance view ("no generated maintenance for
     T001W; dry-run only"), hence a separate step.
   - KNA1-WERKS = NEW.
   - WRF1: the REF row with LOCNR = NEW; ERDAT/ERNAM now and the user; last-change fields cleared.
   - Site assortment ASORT = NEW: WRS1 and WRSZ copied from REF with ASORT (and WRSZ-LOCNR) = NEW and
     DATAB = valid-from; WRST with the new name. NEW also becomes a user (WRSZ, next LFDNR) of every other
     assortment REF uses, such as general assortments.
   - Generic swap: on every copied row, every CHAR component whose value equals REF becomes NEW. Loop over
     the flattened `cl_abap_structdescr->components`; `get_components( )` skips fields inside DDIC includes
     (for example WRF1 `.INCLU--AP` PRCTR). Report which components were swapped.
4. **Parity probe** (read-only): for every active transparent table outside delivery classes L and W with
   a key field on domain KUNNR, WERKS, ASORT or BWKEY (2,739 table/field pairs on S4), count the rows for
   REF and for NEW; also check ADRC for both T001W addresses, KNA1-ADRNR/WERKS and the classification
   (KSSK/AUSP). Result for the first site: NEW = REF everywhere except T320.
5. Out of scope here: listings (WLK1) belong to `retail_listing`; client-specific extra customers and
   POS DM store entries stay in the client project.

## Proposed action

`customizing_write(action: "site_copy")`:

| Parameter | Meaning |
|---|---|
| `connectionId` | required |
| `refSite` | reference retail site (VLFKZ A, with WRF1, WRS1, WRSZ) |
| `sites[]` | `{ site, name, validFrom? }`, several in one call |
| `createPartner` | default true: create the BP/customer when missing; grouping and roles taken from REF's customer |
| `skipTables` | default `["T320"]` |
| `commit` | default false: dry run listing every row and field it would write, swapped components included |
| `allowDirectMasterData` | must be true for step 3 (non-standard master-data writes; highest tier) |
| `transport`, `workItem`, `createTransport` | governed transport selection for the org copy, as everywhere else |

Engine flow per site:

1. Prerequisites, stopping on the first failure with the reason: REF is a retail site; NEW not in T001W
   (or only rerun-safe parts left); REF's valuation area and company code; the KNA1 address.
2. Business partner (optional).
3. Org copy WERKS through the existing engine path (background job, run_id polling).
4. Step 3 above in one LUW per site.
5. The parity probe; flag every difference outside `skipTables`.
6. Return the written keys, the transport, the swapped fields, the parity diff and leftovers.

## Open points

- **Probe the standard first.** With a retail site in place, `RFM_SITE_COPY_FROM_REFSITE_RFC` /
  `IF_RFM_SITE_MD~COPY_MASTER_DATA_BULK` may do steps 3 and 4 the standard way. Check that they exist,
  try them in a dry run, use the direct writes only when they are missing or fail, and report the route.
- **Orphan address.** The org copy creates a plant address that is orphaned once T001W-ADRNR points at the
  customer address (11073 to 11077 on the demo box). Delete it, or avoid creating it.
- **Tier and mode.** The direct writes go in the highest tier with explicit opt-in. In governed mode they
  are engine calls like the rest; decide whether governed mode offers them at all.
- Probe, don't hardcode: material-ledger state per company code, `DB_EXISTS_TABLE` before each dynamic
  count, every dynamic COUNT in TRY/CATCH.

## Done when

- A dry run on A4H/250 (REF 2BQE, a new test number) reports the expected writes.
- A real run creates a site whose parity probe matches REF except the skip tables, reproducing the first
  site's result.
- The playbook §2a says "headless once one retail site exists".

## As built (29 Nov 2026, engine 0.12.0)

SAP's standard copy works once the new plant has a plant profile row, so the action does not need
the direct master-data writes of the recipe above:

1. `org_copy` WERKS from the reference (unchanged engine path; the copier creates its own request).
2. T001W NAME1 and STRAS (street: the reference's with the reference number replaced, unless given),
   and the plant profile row `RFM_SITE_C_WRF1`: written directly through the engine's `create`
   operation, keys recorded as R3TR TABU on the plant copy's request. Without that row
   `RFM_SITE_COPY_FROM_REFSITE_RFC` stops with RFM_SITE_MASTER 001 "Maintain plant profile for the
   plant". The row is the reference's own one when it has one, else built from its WRF1 values.
   The maintenance view V_RFM_SITE_CUST2 exists, but it joins T001W, and the engine's view write
   refuses it (no delivery class on the view).
3. `site_copy_std` in the new optional class ZCL_MCP_SITE_ENGINE: `RFM_SITE_COPY_FROM_REFSITE_RFC`
   creates the partner and customer (grouping and roles from TWRF2 for the plant profile: S110 /
   S_CUST for ZSTO on S4, where the hand-made sites used Z110), KNA1-WERKS, WRF1, the site
   assortment (WRS1/WRST/WRSZ) and the user entries in the reference's other assortments. Then
   `RFM_SITE_ADDRESS_UPDATE` points T001W at the customer address, the copier's CA01 plant address
   is deleted through its only reference (ADDR_DELETE), and a T001W reference to the customer
   address is added (group BP, owner X), as SAP's own address BAdI does. That closes the orphan
   address point.
4. `site_parity`: the probe above. On S4 ZSC2 (from 2BQE) matches except T320 (skipped), WLK1
   (listings), KNVV/KNVP (SAP's copy gives the site customer the site's sales area; 2BQE's has none)
   and RFM_SITE_C_WRF1 (2BQE was made with WB01 and has no row). The same check reproduces the 2HLW
   result: equal to 2BQE except T320.

The direct-write fallback of the recipe was not built: the standard route exists on every release
with RFM sites, and where `RFM_SITE_COPY_FROM_REFSITE_RFC` is missing the action says so and stops.
Tier 1, like `org_copy`. Works the same in governed and legacy-adt mode.

Tested on A4H/250: ZSC1 step by step (the probe that found the profile row), ZSC2 and ZSC3 through
the action in one call of about 24 s each (ZSC3 with its own city and postal code, on the final
engine), a repeat run (every step skipped, parity only), a dry run of two sites in governed mode, and
a dry-run comparison of 2HLW. Test sites ZSC1, ZSC2 and ZSC3 stay on the demo box; their requests
are A4HK900275, A4HK900277 and A4HK900279 (not released).

On CAR (SAP_BASIS 757, no T001W: its ERP tables live in a separate schema) the class first failed at
run time: it compiled in the abapGit pull but the static SELECTs on T001W/KNA1/KSSK/AUSP made the
program unusable. Every ERP table is now read dynamically, the class activates and runs on CAR, and
site_* there answers that the system has no plants.
