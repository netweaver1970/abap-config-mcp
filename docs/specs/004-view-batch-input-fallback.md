# 004: batch-input fallback for maintenance views that are not headless-safe

Status: proposed, not built. Since engine 0.13.1, the engine refuses a commit to a view whose
maintenance events combine a popup with `LEAVE PROGRAM` (see docs/customizing-engine.md, "Known limits").
An example is V_TCURF event 19 `WARNING_TO_PREVENT_CHANGES`.

This spec is the fallback for those views: a batch input of the view's maintenance transaction
(`CALL TRANSACTION ... USING`, display mode N). It answers the popup the way a user would.

## The proven sequence (CAR/600, SAP_BASIS 757, 12 Dec 2026)

The sequence was proven by another session for OBBS (V_TCURF), run as BASIS from an `IF_OO_ADT_CLASSRUN`
class:

```
CALL TRANSACTION 'OBBS' WITH AUTHORITY-CHECK USING bdc
  OPTIONS FROM VALUE ctu_params( dismode = 'N' updmode = 'S' defsize = 'X' racommit = ' ' )
  MESSAGES INTO bdcmsgcoll.
```

| Step | Screen | Data | OK code |
|---|---|---|---|
| 1 | SAPLSPO1 **0600** (event 19 POPUP_TO_CONFIRM) | none | `=OPT1` (answer 1) |
| 2 | SAPL0SAP 0120 (TVDIR-LISTE) | none | `=NEWL` |
| 3 | SAPL0SAP 0120 | `V_TCURF-KURST(01)` … `-TFACT(01)` | `=SAVE` |
| 4 | SAPLSTRD 0300 (request prompt), optional | `KO008-TRKORR` | `=LOCK` (Continue) |

## Pitfalls found

- **Popup screen number.** Under batch input (sy-binpt = 'X'), a popup with a diagnosis text uses screen
  0600, or 0700 if the text runs past 16 lines (LSPO1F01). It does not use 0500. So the logon language
  matters.
  - The three screens share one PAI, where `OPT1` means answer 1.
  - Sending 0500 gives 00 344 "SAPLSPO1 0600 … 0500 expected".
  - Read the screen from the 344 message, or try 0600 first.
- **Field values in user format.** Dates must be in the user's format (WRITE). Inverted dates such as
  GDATU go through the conversion exit INVDT.
- **The request prompt may not come.** When the session already knows a request, SAPLSTRD 0300 is skipped.
  CALL TRANSACTION then ends with subrc 1001, with S SV 018 "Data was saved" and 00 344 for the step that
  was not needed.
  - Make step 4 optional.
  - Do not judge by subrc 0. Judge by SV 018, the row in the table, and the E071K key.
  - Check the request the key landed on (E071K-TRKORR → E070-STRKORR). Before saving, check which request
    is the user's default, so that a different default request cannot silently take the entry.
- **Dry run.** Step 3 with `/00` instead of `=SAVE`, and no step 4, runs the screen checks and writes
  nothing. Result: subrc 1001, S SV 005, and 00 344 naming SAPL0SAP 0120.
- **Screen fields.** Read them up front with `RPY_DYNPRO_READ` (fields_to_containers: NAME, PUSH_FCODE).
  Do not assume them.

## Design sketch

- Generic per view:
  - transaction: TSTCP parameter transaction for SM30 with the view, else `SM30` itself with
    `VIEWNAME`/`=UPD`;
  - list screen: TVDIR-LISTE in SAPL<area>;
  - field names: `<VIEW>-<FIELD>(01)` checked against RPY_DYNPRO_READ.
- Popups:
  - known SAPLSPO1 screens 0500/0600/0700 are answered with `=OPT1`;
  - the answer comes from the event scan, since the popup's default leads to LEAVE PROGRAM;
  - on a 00 344 the screen it names is used.
- It runs in the existing background job (ZMCP_CUST_WRITE), so the progress marker and the status
  diagnosis apply.
- The commit is only offered when the dry run (the `/00` variant) passes.
- The result reports what was verified: the row, the E071K key and its request.
