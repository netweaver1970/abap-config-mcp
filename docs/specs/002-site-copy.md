# 002: `site_copy`, a headless retail site copy

Status: backlog, 29 Nov 2026. Not started. Comes from a client project in which five retail sites were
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
