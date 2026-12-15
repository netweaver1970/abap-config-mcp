# Approval gate and configuration records

Two optional controls on the customizing writes (`customizing_write`, all actions), from
[spec 005](specs/005-approval-gate-and-config-record.md):

- **Approval gate.** A commit runs only a package that a person approved in their own terminal.
  The agent prepares the package, but it cannot approve it.
- **Configuration record.** After every commit, the server reads the rows back and checks them against
  the plan. It also checks that the keys are on the request, then writes a Markdown record and a line
  in a hash-chained audit log.

Both are off unless a connection or the environment switches them on. Nothing changes in SAP: the
writes still go through the engine and the SM30 view runtime, as before.

## Switching it on

Per connection in `connections.json`:

```json
{
  "id": "S4",
  "url": "http://s4host:8000",
  "approval": "required",
  "record": true,
  "records": "/Users/me/projects/acme/config-records"
}
```

| Setting | Env (wins, for every connection) | Default | Meaning |
|---|---|---|---|
| `approval` | `ABAP_MCP_APPROVAL=required` | `off` | Commits need an approved package |
| `record` | `ABAP_MCP_RECORD=on` / `off` | on when approval is required | A record per commit |
| `records` | `ABAP_MCP_RECORDS=<dir>` | `~/.abap-config-mcp/records` | Where records go; point it into a project repository to keep them with the project |
| | `ABAP_MCP_APPROVAL_TTL=<hours>` | 24 | How long a package can be approved and run |
| | `ABAP_MCP_HOME=<dir>` | `~/.abap-config-mcp` | Packages, approvals, key and audit log |

`record: true` without `approval` gives records and verification with no approval step.

## How a change runs

1. **Dry run.** The agent calls the write with `commit: false` (the default). The dry run also saves a
   **package**:
   - the call's arguments;
   - the dry run's plan;
   - the current rows for the planned keys;
   - the request, which must be named in advance (`transport`, `createTransport`, `workItem` or
     `recordTransport: false`).

   The result ends with the package's hash:

   ```
   🔐 Package 6a4d37b9812f… (S4 s4hana2025:8088/250): Create 1 entry in V_T052 (Define Terms of Payment): Z045
      Object: V_T052 — Define Terms of Payment
      Z045 00: ZTAG1 045  (new key)
      Request: A4HK900289
      Expires: 2026-12-16T19:56:05Z

   This connection requires approval. Ask the user to review it and run, in their own terminal:
      abap-config-mcp approve 6a4d37b9812fecd448fda1425fb169e84624658edb7d1fe2c8155b85084c7c0f
   ```

2. **Approval, by the user.** `abap-config-mcp approve <hash>` (a prefix of 8+ characters is enough):
   - shows the system, the arguments, the rows as they are now and SAP's dry run;
   - asks the user to type the last 6 characters of the hash;
   - refuses without an interactive terminal;
   - signs the approval with an HMAC key that only the CLI creates.

   No MCP tool approves.

3. **Commit.** The agent repeats the call with `commit: true, package: "<hash>"`. Before the engine is
   called, the server checks:
   - the approval's signature;
   - that the package has not expired and has not run yet;
   - that the arguments are the approved ones;
   - a **fresh dry run and a fresh read of the rows**. If SAP changed since the approval (someone created
     the key, a value changed), the commit is refused and nothing is written.

   A package runs once, whatever the outcome.

4. **Verification and record.** After the commit, the server:
   - reads the rows back and compares every planned field;
   - looks for the keys on the request and its tasks (E071K);
   - notes whether the table has table logging (SCU3).

   The result and the record path come back with the commit; the record is written to
   `<records>/<connection>-<client>/`.

## The CLI

```bash
abap-config-mcp approve <hash>     # review and approve a package
abap-config-mcp approvals          # packages and their state: not approved, approved, used, expired
abap-config-mcp reject <hash>      # delete a package
abap-config-mcp audit verify       # check the audit log's hash chain
```

With the npm package these run as `npx abap-config-mcp approve <hash>`. From a clone, use
`node dist/index.js approve <hash>`.

`customizing(action: "records")` lists the records, newest first, and reports whether the audit chain is
intact. Use `record: "<file name>"` to read one, and `since: "2026-12-01"` to filter by date.

## A record

From the live test on S4 (payment terms Z045, 15 Dec 2026):

```markdown
# Create 1 entry in V_T052 (Define Terms of Payment): Z045

- **When:** 2026-12-15T19:56:28.642Z
- **System:** connection S4, host s4hana2025:8088, client 250
- **Tool:** customizing_create
- **Result:** ok, verified
- **Maintenance object:** V_T052 (table T052)
- **IMG activity:** Define Terms of Payment
- **Maintained with:** SM30
- **Request:** A4HK900289 (tasks A4HK900290)
- **Work item:** Z045 demo

## Changes

### Z045 00 (new entry)

| Field | Label | Before | After |
|---|---|---|---|
| ZTERM | Terms of Payment Key |   | Z045 |
| ZTAG1 | Days from Baseline Date for Payment |   | 045 |

## Verification

- Z045 00: every planned field matches
- 1 key(s) of T052 (via V_T052) on A4HK900289 (E071K)
- table logging is on for T052: SCU3 shows the change with old and new values (if rec/client is set)

## Governance

- Package: `6a4d37b9812fecd448fda1425fb169e84624658edb7d1fe2c8155b85084c7c0f`
- Approved by geertsteyaert at 2026-12-15T19:56:05.260Z (abap-config-mcp approve, outside the agent)
```

The record has no screenshots, because nothing runs on a screen. The evidence is SAP's own: the rows read
back, the request keys and table logging.

## What the verification catches

The first live run asked for Z045 with `ZDART = D` (the baseline date default). SAP accepted the row, and
the commit reported `ok`. The re-read showed `ZDART` empty, so the record says **differs**.

The cause: in OBB8, ZDART is not entered directly. The screen derives it from four checkboxes
(`R052-XNODA/XBLDA/XBUDA/XCPDA`, PAI module `DATUMSART_PRUEFEN` in `SAPL0F30`). Those are screen fields
outside the view, so a headless write through the view runtime cannot set them, and the value passed is
replaced.

Without the re-read, this would have looked like a clean success. Fields like this need the
maintenance transaction itself; [spec 004](specs/004-view-batch-input-fallback.md)'s batch input can fill
the checkboxes.

## Limits

- **Same OS user.** The CLI runs as the same OS user as the agent's shell. The terminal check and the
  typed hash suffix stop an agent that calls it by accident, not one that works around them on
  purpose. For real separation:
  - deny the agent the command and the key. In Claude Code's settings:

    ```json
    { "permissions": { "deny": [
      "Bash(abap-config-mcp approve:*)", "Bash(npx abap-config-mcp approve:*)",
      "Bash(node dist/index.js approve:*)", "Read(~/.abap-config-mcp/approval.key)"
    ] } }
    ```

  - or run the MCP server under its own OS user, so that the agent's user cannot read the key.
- **SAP still decides.** The gate controls this server's commits. SAP's authorizations stay the real
  control. A user who maintains the table in SM30 is not affected.
- **Actions that don't name their rows.** `org_copy`, `site_copy` and the `retail_*` actions get a
  package, a re-plan check and an audit trail, but no row-level verification: their dry run does not list
  every row in advance. Their record holds the call and SAP's messages.
- **Tamper-evident, not tamper-proof.** The audit log is a local file. Anyone who owns it can rewrite all
  of it, and `audit verify` finds only edits that break the chain. SAP's own evidence (E071K, table
  logging) is what an auditor should rely on, and the record points to it.
- **Background writes.** A commit that returns `pending` (it runs on in a background job) gets a record
  without verification. Check it with `customizing(action: "status")`.
