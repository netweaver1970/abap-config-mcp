# 005: approval gate and configuration record

Status: built and tested on S4 (A4H/250), 15 Dec 2026. User documentation: [docs/governance.md](../governance.md).
What differs from the proposal is listed at the end, under "As built".

Two additions to customizing writes:

1. **Approval gate.** A commit runs only a package that a person approved outside the agent's reach.
2. **Configuration record.** Every commit leaves a readable record and an audit-log entry. The record says
   what changed, from which value to which, on which request, and whether a re-read confirmed it.

Both are optional per connection. With neither switched on, the tools behave as they do today.

Prompted by Omar Gassem's sap-mcp-config-agent (github.com/oefgassem/sap-mcp-config-agent). It drives SAP GUI
over RDP, approves a SHA-256-hashed package in the user's own terminal, and writes a Markdown configuration
record. We keep our headless path (SM30 view runtime in the engine) and take over the governance ideas.

## Why

- Today `commit: true` is a parameter the agent sets itself. The dry run is the only review step, and
  nothing proves that the committed rows are the reviewed ones.
- A commit returns a result in the conversation, and nothing lasting remains on the client's side. A
  consultant has to write the documentation (values, request, IMG activity) by hand.
- SAP keeps its own evidence (E071K, table logging where it is on), but nobody collects it per change.

## 1. Approval gate

### Switching it on

Per connection in `connections.json`:

```json
{ "id": "S4", "approval": "required" }
```

The env var `ABAP_MCP_APPROVAL=required` switches it on for every connection. Values are `off` (default)
and `required`. With `required`, every `customizing_write` commit needs an approved package. Dry runs
and all reads stay as they are.

### The package

A dry run on a connection with the gate on also writes a **package** and returns its hash. The package
holds:

| Field | Content |
|---|---|
| `system` | SID, client, host, connection id |
| `action` | the `customizing_write` action and its full arguments, except `commit` |
| `object` | maintenance view, base tables, transport object (R3TR VDAT/CDAT/TABU) |
| `rows` | every planned row, all fields, as the engine planned them |
| `before` | the current rows with the same keys (empty for a new key), all fields |
| `transport` | the request that will be used (resolved through the governed transport selection), or "create" with its text |
| `risks` | the view-event findings (`view_event_risks`); a package with blocking findings cannot be approved |
| `expires` | creation time + 24 h (`ABAP_MCP_APPROVAL_TTL`, hours) |

The hash is the SHA-256 of the canonical JSON (sorted keys, no whitespace). The package is saved as
`~/.abap-config-mcp/packages/<hash>.json`.

The dry-run result shows a readable summary and the hash, and asks the user to approve:

```
Package 3f9c…a1 (S4 A4H/250): create 1 row in V_T052, request A4HK900123
  Z045 00  ZTAG1 45  (new key)
Approve in your own terminal:  abap-config-mcp approve 3f9c…a1
```

### Approving

`abap-config-mcp approve <hash>` is a CLI subcommand of the package. It:

- prints the package: system, object, request, and each row as a field list with before and after values;
- refuses when stdin is not a TTY, so it cannot run inside a pipe or an agent's shell;
- asks the user to type the last 6 characters of the hash (not "y"), which needs the person to read the
  screen;
- writes `~/.abap-config-mcp/approvals/<hash>.json`: hash, time, OS user, and an HMAC-SHA256 over hash and
  time with the key in `~/.abap-config-mcp/approval.key` (created at first use, mode 0600).

`abap-config-mcp approvals` lists open packages with their state (approved, expired, used).
`abap-config-mcp reject <hash>` deletes one.

The MCP server has **no tool** that approves, and no tool reads or writes `approvals/` or the key.

### Committing

The commit call names the package: `customizing_write(..., commit: true, package: "<hash>")`. Before it
calls the engine, the server:

1. checks the approval file and its HMAC, that the package has not expired, and that it was not used yet;
2. checks that the commit's arguments equal the package's `action` arguments;
3. **re-plans** with a fresh dry run and compares `rows`, `before` and `transport` with the package. If
   anything differs, the server refuses: "SAP changed since the approval: <field> <old> → <new>. Run the
   dry run again." This covers a key that someone else created in the meantime and a request that was
   released.
4. sends exactly the package's rows. The save budget is the package's row count: if the engine reports
   more rows written, the record says so as an error.

The approval is marked as used whatever the result, so a package runs once. A failed run needs a new dry
run and a new approval.

Without a `package` the server refuses with the package summary. The agent cannot set `approval: "off"`:
that is connection config, which no tool writes.

### Which actions

All `customizing_write` actions. For actions whose engine does not plan every row at dry run (`org_copy`,
`site_copy`, `retail_build`), the package holds what the dry run returns: the table set and row counts
for org_copy, and the plan per step for retail_build. Their re-plan check compares those. The record says
that the rows were not fixed in advance for these actions.

`abap_write` and transport releases are out of scope here.

### Honest limits

- The approval CLI runs as the same OS user as the agent's shell. The TTY check and the typed hash suffix
  stop an agent that calls it by accident, but not a person who scripts around it. For real separation:
  - add a Claude Code deny rule for `Bash(abap-config-mcp approve*)` and for reads of
    `~/.abap-config-mcp/approval*` (docs show the settings lines);
  - or run the MCP server under its own OS user, so that the agent's user cannot read the key.
- The gate guards the server's own commits. A user with SAP authorizations who uses SM30 is not affected.
  SAP's authorizations remain the real control.

## 2. Configuration record and audit log

### Verification after the commit

After a commit that reports `ok`, the server:

- re-reads every planned key from the base tables (the `read` path) and compares every field with the
  planned row. A deleted key must be gone;
- checks E071K for each key on the request's task (E070-STRKORR), as spec 004 does for batch input;
- reads table logging (DBTABLOG) for the keys when the table has logging on (DD09L-PROTOKOLL) and
  rec/client allows it. Otherwise the record says that table logging is off.

The result is `verified`, `differs` (with the fields) or `not recorded on the request`. It goes into the
tool result and into the record.

### The record

For each commit (also a refused or failed one), the server writes a Markdown file to
`<records dir>/<SID>-<client>/<yyyy-mm-dd>-<run id>.md`. The records dir is `~/.abap-config-mcp/records`
by default, or `records` in `connections.json`, so that a project can keep its records in its own
repository.

Contents:

- **Heading:** what was done, in one line ("Payment terms Z045, net 45 days").
- **System:** SID, client, release, connection, SAP user.
- **IMG activity:** the activity title and its path in SPRO for the maintenance object (CUS_IMGACT, as
  `customizing(action: "search")` finds it). Also the transaction (TSTCP parameter transaction, for
  example OBB8).
- **Request:** the request, its task and text, and the E071K keys.
- **Changes:** a table per row with field, label (DD03M), before and after. Only changed fields appear for
  an update; all non-initial fields appear for a new row.
- **Verification:** the result from above, with table-logging lines where they exist.
- **Governance:** the package hash, who approved and when (if the gate is on), and the work item.
- **Messages:** the engine's messages, as returned.

No screenshots: the run has no screen. The evidence is SAP's own (rows, E071K, table logging), which is
stronger than a picture.

`customizing(action: "record", runId)` returns a record. `customizing(action: "records", since?, object?)`
lists them, so that "document what we configured this week" can be answered from the records.

### Audit log

Every package, approval, commit, refusal and verification appends one line to
`~/.abap-config-mcp/audit.jsonl`:

```json
{"at":"2026-12-15T10:42:07Z","event":"commit","conn":"S4","sid":"A4H","client":"250","package":"3f9c…","run":"00mf…","request":"A4HK900123","object":"V_T052","rows":1,"result":"verified","prev":"<sha256 of the previous line>"}
```

`prev` chains the lines. `abap-config-mcp audit verify` checks the chain and reports the first broken
line. The log is tamper-evident, not tamper-proof: whoever owns the file can rewrite it entirely. The
record points to SAP's own evidence for that reason.

## Build plan

1. `src/governance/package.ts`: canonical JSON, hash, save and load, expiry, and the re-plan comparison.
   Unit tests with fixed packages.
2. `src/cli/approve.ts` with `approve`, `approvals`, `reject` and `audit verify`, and the HMAC key. Tests
   for the TTY refusal, the wrong suffix, expiry and reuse.
3. Gate in the `customizing_write` handler, before the engine call, for every action. Refusal texts with
   the summary.
4. Verification after commit (re-read, E071K, DBTABLOG) as one function shared by all actions that plan
   rows.
5. Record writer and the `record`/`records` actions; the IMG activity lookup reuses `search`.
6. Audit log writer, hooked into steps 1, 2, 3 and 4.
7. Docs: README section, docs/customizing-engine.md, the Claude Code deny rules, and the skill text. The
   agent explains the approval step to the user and never tries to approve.
8. Live test on S4: payment terms Z045 (V_T052) with the gate on, covering:
   - dry run → approve → commit → verified record;
   - a second commit with the same package is refused;
   - a changed row between approval and commit is refused;
   - delete Z045 again with its own package.

No engine change is needed: everything runs in the TypeScript layer against the existing dry run, read
and transport functions.

## Not in this spec

- **System allowlist** (only listed SID/client pairs, production refused). The client role from T000
  (CCCATEGORY) is read already; a hard refusal of a commit in a production client is a small follow-up.
- **BC Set output** (suggested in the comments on the post): a package could also be written as a BC Set
  (SCPR3), so that SAP's own activation applies it. That is worth its own spec.

## As built (15 Dec 2026)

Code: `src/governance/` (store, gate, target, record, tools) and `src/cli.ts`; the gate wraps the
nine `customizing_write` tools at registration (`wrapServerWithGovernance` in `src/tools/index.ts`).
Tests: `tests/governance.test.ts`.

Differences from the proposal:

- **Request fixed in advance.** `customizing_write(action: "copy" | "delete" | "create")` gets a package
  only when the request is named (`transport`, `createTransport`, `workItem` or `recordTransport: false`).
  Without one, the commit would stop at the transport prompt.
- **No `risks` field.** A dry run whose engine says "a commit would be refused" (spec 004's
  view-event scan) gets no package at all.
- **The re-plan compares the dry run's text**, normalized (run ids and times removed), plus the rows
  read again. This covers every action without action-specific code.
- **Table logging.** The record says whether the table has logging (DD09L-PROTOKOLL) and points to
  SCU3. DBTABLOG is not read: one filter on TABNAME returns too many rows to be useful here.
- **One read action.** `customizing(action: "records")` lists the records, and with `record` it returns
  one, so `record` is not a separate action.

Live test on S4, through a separate stdio server with an S4-only config and `approval: "required"`:

| Case | Result |
|---|---|
| Dry run, create Z045 with `createTransport` | package, summary "(new key)", request text |
| Commit without approval | refused, names the approve command |
| `approve` without a terminal | refused (exit 2) |
| `approve` with the hash suffix | approved |
| Commit | written to A4HK900289, record written |
| Same package again | refused: already ran |
| Z046 approved, then created by another path, then committed | refused: "SAP changed since package … was approved" |
| Delete Z045 with its own package | verified: no rows left, key on the request |
| Create Z045 (ZTAG1 45), delete again | both verified; labels from DDIC; audit chain intact (25 lines) |

The first commit found a real gap. ZDART = D was not written, because OBB8 derives ZDART from screen
checkboxes (module `DATUMSART_PRUEFEN`). The record said `differs`. See docs/governance.md, "What the
verification catches", and docs/customizing-engine.md, "Known limits". The same run showed that the
E071K check was wrong: it looked for the key under the view name, but E071K stores the table name with
the view as MASTERNAME. That check was fixed before the later cases.

Request A4HK900289 on S4 holds the test keys (T052 Z045/Z046 and T052U). The rows were deleted again,
so the request carries deletions only. It stays open: release or delete it in SE09.
