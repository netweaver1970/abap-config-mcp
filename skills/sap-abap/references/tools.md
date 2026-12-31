# Tools: a dozen groups, each with an action

By default the server registers one tool per area, each with an `action` parameter; reads and
writes are separate tools, so a client can allow the read tools as a whole and still confirm every
write. A call names the action and that action's parameters, for example
`customizing(action: "read", objectName: "V_T001W", connectionId: "S4")`. The `action` list of each
tool shows only what this server offers: governed mode, a tier cap (`ABAP_MCP_MAX_TIER`) or the
data switch leave actions out, and a tool with none left is not registered. Each call is checked
against its action's own parameters.

`ABAP_MCP_TOOLS=legacy` (or `"tools": "legacy"` in the server section of `connections.json`)
registers the earlier surface instead: one tool per operation, under the names in the table and
in the reference below.

| Tool | Actions (operation name under ABAP_MCP_TOOLS=legacy) |
|---|---|
| `sap_system` | systems (`connected_systems`), adt_services (`adt_discovery`), dumps (`analyze_dump`), abap_memory (`abap_memory_report`), hana_memory (`hana_memory_report`) |
| `abap` | search (`search_abap_objects`), info (`get_abap_object_info`), source (`get_abap_object_lines`), sources (`get_abap_batch_lines`), grep (`search_abap_object_lines`), where_used (`where_used`), versions (`version_history`), package (`browse_package`), text_elements (`get_text_elements`), inactive (`check_inactive_objects`), table (`describe_database_table`), tables (`search_database_tables`) |
| `abap_write` | create (`create_abap_object`), write (`write_abap_object_source`), activate (`abap_activate`), activate_many (`abap_activate_multiple`), delete (`delete_abap_object`), lock (`lock_abap_object`), unlock (`unlock_abap_object`), create_package (`create_package`), create_test_include (`create_test_include`), set_text_elements (`set_text_elements`) |
| `abap_test` | syntax (`syntax_check`), unit (`run_unit_tests`), atc (`run_atc_analysis`) |
| `abap_debug` | run_class (`abap_run_class`), listen (`abap_debug_session`), detach (`abap_debug_session`), status (`abap_debug_session`), set_breakpoint (`abap_debug_set_breakpoint`), delete_breakpoint (`abap_debug_delete_breakpoint`), step (`abap_debug_step`), stack (`abap_debug_stack`), variable (`abap_debug_variable`), set_variable (`abap_debug_set_variable`) |
| `data` | query (`execute_data_query`), rows (`read_table_contents`) |
| `transport` | list (`list_all_transports`), mine (`manage_transport_requests`), details (`manage_transport_requests`), for_object (`get_transport_for_object`) |
| `transport_write` | create (`manage_transport_requests`), release (`manage_transport_requests`), delete (`manage_transport_requests`), change_owner (`manage_transport_requests`), move (`transport_move`) |
| `customizing` | search (`img_search`), describe (`customizing_describe`), read (`customizing_read`), diff (`customizing_diff`), plan (`customizing_plan_change`), status (`customizing_status`) |
| `customizing_write` | copy (`customizing_apply`), delete (`customizing_apply`), create (`customizing_create`), org_copy (`org_copy`), org_delete (`org_copy`), retail_listing (`retail_listing`) |
| `bw` | capabilities (`bw_capabilities`), list (`bw_list`), read (`bw_read`), where_used (`bw_where_used`) |
| `bw_write` | create (`bw_create`), change (`bw_change`), activate (`bw_activate`), delete (`bw_delete`) |
| `admin` | relogin (`force_relogin`), engine_ping (`customizing_engine_ping`), engine_install (`customizing_engine_bootstrap`), engine_deploy (`engine_deploy`), engine_selftest (`customizing_selftest`), engine_remove (`customizing_engine_cleanup`) |

## Operations — detailed reference

Each operation below is an action of the tool named in the table above (its own name is the tool
name under `ABAP_MCP_TOOLS=legacy`).

Two of them, `execute_data_query` and `read_table_contents`, are off unless `ABAP_MCP_DATA_TOOLS=1`; see [SAP's API Policy](#6-saps-api-policy-where-this-server-stands).

### Discovery

#### `connected_systems`
Lists all SAP systems configured in `connections.json`.
Useful as a first step to confirm which systems are available and what their IDs are.

```
→ Returns: id, url, client, language for each configured connection
```

#### `search_abap_objects`
Search for ABAP development objects by name or wildcard pattern, with optional type filtering.

```
Parameters:
  query       Pattern to search (wildcards * and + supported, e.g. "ZCAR_MM*")
  connection  System id (optional, uses first if omitted)
  maxResults  Max objects to return (default 100)
  objectType  Filter by type: "PROG", "CLAS", "FUGR", "TABL", "INTF", etc.

→ Returns: name, type, package, description for each match
```

#### `get_abap_object_info`
Get detailed metadata for a specific ABAP object: package, responsible developer, include structure, and the ADT URL needed for subsequent read/write operations.

```
Parameters:
  objectName  ABAP object name (e.g. "ZCL_MY_CLASS")
  objectType  Object type (e.g. "CLAS/OB")
  connection  System id

→ Returns: name, type, package, responsible, ADT URL, class includes (for classes)
```

#### `adt_discovery`
Discover which ADT services and features are available on the connected SAP system. Useful for checking compatibility before using advanced features.

```
→ Returns: list of service collections with their titles and endpoints
```

---

### Source reading

#### `get_abap_object_lines`
Read the full source code of any ABAP object — programs, classes, function modules, includes, interfaces, etc.

```
Parameters:
  objectUrl   ADT URL of the object (from get_abap_object_info or search)
  connection  System id

→ Returns: full source as text with line numbers
```

#### `search_abap_object_lines`
Grep-style search within an object's source. Finds all lines matching a pattern, returned with their line numbers.

```
Parameters:
  objectUrl   ADT URL of the object
  pattern     Text or pattern to search for
  connection  System id

→ Returns: matching lines with line numbers
```

#### `get_abap_batch_lines`
Read source code of multiple ABAP objects in a single call — efficient when analysing several related programs or classes at once.

```
Parameters:
  objects     Array of { objectUrl, connection } entries

→ Returns: source for each object, keyed by URL
```

#### `syntax_check`
Check ABAP source code syntax against the server without saving or activating. Useful for validating a proposed change before writing it.

```
Parameters:
  objectUrl   ADT URL of the object
  mainUrl     URL of the main object (for includes)
  source      Source code to check
  connection  System id

→ Returns: list of syntax errors/warnings with line, offset, severity, and message
```

---

### Write operations

#### `write_abap_object_source`
Write new source code to an ABAP object. Automatically locks the object before writing. The object remains locked after the write — call `abap_activate` to compile and unlock, or `unlock_abap_object` to discard.

```
Parameters:
  objectUrl   ADT URL of the object
  source      New source code (full replacement)
  sourcePath  Instead of source: absolute path of a local file under your home
              directory (UTF-8, max 5 MB), sent as it is — for large sources that
              should not pass through the conversation. Exactly one of the two.
  transport   Transport request number (required for transportable packages)
  connection  System id

→ Returns: confirmation; object stays locked awaiting activation
```

#### `lock_abap_object`
Explicitly lock an ABAP object for editing. Returns a lock handle required for write and activate operations. Use when you need the handle for a series of operations (e.g. creating a test include).

```
Parameters:
  objectUrl   ADT URL of the object
  connection  System id

→ Returns: lock handle (LOCK_HANDLE string)
```

#### `unlock_abap_object`
Unlock a locked object and discard any unsaved changes. Use this to roll back a write without activating.

```
Parameters:
  objectUrl   ADT URL of the object
  lockHandle  Lock handle from lock_abap_object
  connection  System id
```

#### `create_abap_object`
Create a new ABAP development object — program, class, interface, function group, table, data element, domain, and more.

```
Parameters:
  objectType    Type id (e.g. "PROG", "CLAS/OB", "FUGR", "TABL")
  objectName    Name for the new object
  parentName    Package name
  description   Short description
  parentPath    ADT path of the parent package
  responsible   Developer responsible (optional, defaults to current user)
  transport     Transport number (required for transportable packages)
  connection    System id

→ Returns: ADT URL of the newly created object
```

#### `delete_abap_object`
Delete an ABAP development object. The object is locked, then deleted. Requires a transport for transportable objects.

```
Parameters:
  objectUrl   ADT URL of the object
  transport   Transport number
  connection  System id
```

---

### Activation

#### `abap_activate`
Activate a single ABAP object — compiles it and makes it executable. Equivalent to pressing F8/Activate in SE80. The server automatically resolves includes so you only need to name the top-level object.

```
Parameters:
  objectName  Name of the object (e.g. "ZCL_MY_CLASS")
  objectUrl   ADT URL of the object
  preaudit    Run pre-activation ATC checks before activating (default false)
  connection  System id

→ Returns: success flag, any activation messages with line references
```

#### `abap_activate_multiple`
Activate several ABAP objects in one batch. Automatically queries the system for all currently inactive objects and activates the ones you specify — or all of them if no list is given.

```
Parameters:
  objectUrls  Array of ADT URLs to activate (omit to activate all inactive objects)
  preaudit    Run pre-activation ATC checks (default false)
  connection  System id

→ Returns: success flag, messages per object, list of still-inactive objects
```

---

### Quality

#### `run_atc_analysis`
Run ABAP Test Cockpit (ATC) checks on an object and return all findings with priority, check name, message text, and source location. Covers code style, performance, security, and correctness rules.

```
Parameters:
  objectUrl   ADT URL of the object
  connection  System id
  variant     ATC check variant (optional, uses system default)
  maxResults  Maximum number of findings (default 100)

→ Returns: findings sorted by priority, each with:
           priority (1=error, 2=warning, 3=info), checkId, checkTitle,
           messageTitle, source line number
```

#### `run_unit_tests`
Execute ABAP unit tests for an object and return full results: which tests passed, which failed, and the failure details with stack traces.

```
Parameters:
  objectUrl   ADT URL of the object
  connection  System id

→ Returns: per-class, per-method results with pass/fail, alert kind,
           severity, title, and detail lines for failures
```

#### `abap_run_class`
Run a class that implements `IF_OO_ADT_CLASSRUN` (ADT's "Run as ABAP Application (Console)") and return what it wrote to `out`. Each run gets a stateless SAP session of its own, so it always runs the current active version. The conversation's stateful session, which keeps running a class pool it has already loaded, is not used, and a slow run cannot leave that session stale. A run still going after `waitSeconds` keeps running in SAP and the answer carries a `runId`; call again with that `runId` to wait for it and get the output (the server waits for SAP up to 30 min, `ABAP_RUN_CLASS_TIMEOUT_MS`).

```
Parameters:
  className    Class to run (starts a run)
  runId        Instead of className: collect a run that was still going
  waitSeconds  How long this call waits (default 25, max 40)
  connectionId System id

→ Returns: the class's console output, or a runId while it is still running
```

#### `create_test_include`
Create a local test class include for an ABAP class (the `CCAU` include). The class must be locked before calling this. Returns the include URL for subsequent source writes.

```
Parameters:
  classUrl    ADT URL of the class
  lockHandle  Lock handle from lock_abap_object
  transport   Transport number
  connection  System id

→ Returns: ADT URL of the new test include
```

---

### Transports

#### `list_all_transports`
List open (or all) transport requests across **all users** in the SAP system. Shows each transport's owner, description, status, and every object it contains. Ideal for a pre-upgrade audit of what is in flight.

```
Parameters:
  status        "modifiable" (default — open/unreleased) | "released" | "all"
  connectionId  System id

→ Returns: transports grouped by user, each showing:
           transport number, status, description, owner,
           and all contained objects (PGMID / type / name)
```

#### `manage_transport_requests`
Full lifecycle management for individual transport requests.

```
Parameters:
  action          "list"         — open transports for one user
                  "details"      — full readable view: tasks, objects, owner, status
                  "create"       — new workbench transport
                  "release"      — export transport to import queue
                  "delete"       — permanently delete transport
                  "change_owner" — reassign transport to another user
  transportNumber Transport number for details/release/delete/change_owner (e.g. DEVK123456)
  username        Username for list action (defaults to current user)
  newOwner        New owner username for change_owner action
  objectUrl       Object ADT URL (create action)
  description     Description for new transport (create action)
  packageName     Package name for new transport (create action)
  connectionId    System id

Actions in detail:
  list         → Open workbench transports for one user
  details      → Owner, status, description, total object count,
                 all direct objects + per-task objects
  create       → Creates transport, returns new transport number
  release      → Releases transport, returns per-check status and messages
  delete        → Permanently removes transport (cannot be undone)
  change_owner → Reassigns ownership; confirms new owner in response
```

#### `get_transport_for_object`
Find out which transport request is needed to modify a specific ABAP object.

```
Parameters:
  objectUrl   ADT URL of the object
  packageName Package name of the object (optional)
  connectionId System id

→ Returns: PGMID, object type/name, dev class, operation type, transport text
```

---

#### `transport_move`
Move object entries from one request or task to another, or reassign a whole task to another request — with the checks a careful Basis colleague makes first. **Dry run by default.**

- **What moves:** name entries as `"R3TR CLAS ZCL_X"`, `"CLAS ZCL_X"`, `"ZCL_X"` or a wildcard `"ZCL_FOO*"`. An object's parts (methods, class sections, includes, a function group's modules) move with it unless `includeParts: false`. With a task as `from` and no objects, the whole task moves (`TR_REASSIGN_TASK`). Entries go into your own task in the target request when you have one there.
- **Stops before SAP is called** when a request is released, the kinds differ (Workbench vs Customizing), the clients differ, or a named object is not on the source. **Warns** when the target goes to another system, or when an object would be split over two requests. Entries the target already holds are left out.
- **Dependencies:** from the where-used index (`WBCROSSGT`, `CROSS`), what the moved objects use and what uses them, among objects on other open requests — and the release order that follows ("release ZTAB's request before or together with the target"; "release the target before the source, ZREPORT stays there and uses ZCL_X"). It follows ABAP code references, not DDIC structure, and only as far as the where-used index is current — on some systems a fresh activation is indexed later.
- **SAP checks it too:** the dry run calls SAP's own test move (`TR_MOVE_OBJECTS` test mode) through the in-system engine (v0.9.35+, deployed automatically). `commit: true` moves, then verifies in `E071` that every entry is on the target and gone from the source.

```
transport_move  from: "DEVK900123"  to: "DEVK900456"  objects: ["ZCL_ORDER_API"]
→ plan, stops/warnings, dependencies, release order, SAP test result
transport_move  … commit: true
→ moved, verified in E071
```

### Data

#### `search_database_tables`
Search for SAP database tables and views by **description keyword** — no need to know the technical name. Works for all installed tables: standard SAP, industry solutions (IS-Retail `WLK*`, IS-Automotive, IS-Mill, IS-Oil & Gas, etc.), and custom Z/Y tables. Searches the live system so it finds whatever is actually installed.

```
Parameters:
  keyword       Description to search for (e.g. "article listing", "vehicle order",
                "warehouse transfer", "purchase order header")
  maxResults    Maximum results per object type (default 50)
  connectionId  System id

→ Returns: table/view name, type (TABLE or VIEW), package, description
           with a hint to use describe_database_table and read_table_contents next
```

Example prompts:
- *"Find tables related to article listing"* → discovers `WLK1`, `WLK2`, `WLKA`, etc.
- *"What tables store transport requests?"* → discovers `E070`, `E071`, `E07T`
- *"Show me warehouse transfer order tables"* → discovers `LTAP`, `LTBK`, etc.

#### `describe_database_table`
Show the complete field list for a SAP table or view: field name, type, length, description, and which fields form the key. Fetches metadata only (0 rows) so it's instant.

```
Parameters:
  tableName     Table or view name (e.g. MARA, WLK1, EKKO, Z_MY_TABLE)
  connectionId  System id

→ Returns: all fields with type, length, description
           key fields marked with 🔑
           total field count and key field count
           example read_table_contents query at the bottom
```

#### `execute_data_query` (off unless `ABAP_MCP_DATA_TOOLS=1`)
Run a SELECT SQL query against SAP ABAP dictionary tables or CDS views. Read-only — INSERT, UPDATE, DELETE, DROP, ALTER, and other DML/DDL statements are blocked.

```
Parameters:
  sql           SELECT statement (e.g. "SELECT * FROM MARA WHERE MATNR LIKE 'Z%'")
  maxRows       Row limit (default 100)
  connectionId  System id

→ Returns: column headers + rows as a formatted table
```

#### `read_table_contents` (off unless `ABAP_MCP_DATA_TOOLS=1`)
Read the contents of an ABAP dictionary table or view by name, with an optional WHERE clause.

```
Parameters:
  tableName     Table or view name (e.g. "MARA", "EKKO", "WLK1")
  maxRows       Row limit (default 100)
  whereClause   Optional WHERE clause without the WHERE keyword (e.g. "MATNR LIKE 'Z%'")
  connectionId  System id

→ Returns: column headers + rows as a formatted table
```

> **Note — WHERE clause requires ADT Data Preview service**
>
> The `whereClause` parameter uses the `/sap/bc/adt/datapreview` ADT service
> (SAP_BASIS ≥ 7.40 SP08). If your system returns an error when using a WHERE
> clause, the service is either not installed or not active.
>
> **To activate:** transaction `SICF` → navigate to
> `default_host / sap / bc / adt / datapreview` → right-click → **Activate Service**.
>
> **If the node does not exist** (older SAP_BASIS), use `execute_data_query`
> with a full ABAP Open SQL statement instead:
> ```
> execute_data_query
>   sql: "SELECT * FROM MARA WHERE MATNR LIKE 'Z%' UP TO 10 ROWS"
> ```
> `execute_data_query` uses a different ADT endpoint and works on all
> supported SAP versions.

**Typical table query workflow:**
```
1. search_database_tables    — find the right table by description
2. describe_database_table   — see field names, types, and key fields
3. read_table_contents       — read rows (no filter needed for small tables)
   — or —
   execute_data_query        — "SELECT * FROM <table> WHERE <condition> UP TO 10 ROWS"
                               use this when WHERE clause filtering is needed
```

---

### Analysis

#### `where_used`
Find all places across the SAP system where an object or symbol is referenced — cross-reference analysis. Returns source locations with file, line number, and a code snippet.

```
Parameters:
  objectUrl   ADT URL of the object to look up
  connection  System id

→ Returns: list of usage locations, each with: object name, type, source URL,
           line number, and surrounding code snippet
```

#### `version_history`
List all previous versions of an ABAP object with timestamps and the developer who made each change. Useful for auditing changes or understanding how a program evolved.

```
Parameters:
  objectUrl   ADT URL of the object
  connection  System id

→ Returns: list of versions with: version id, date/time, author, version title
```

#### `analyze_dump`
List ABAP runtime short dumps (ST22) from the SAP system. Shows recent errors with their type, program, and timestamp — useful for diagnosing production issues without opening the SAP GUI.

```
Parameters:
  connection  System id
  maxResults  Maximum number of dumps (optional)

→ Returns: dumps with: id, type, title, timestamp, author (if available)
```

#### `check_inactive_objects`
List all currently inactive (not yet activated) ABAP objects in the system. Useful before a batch activation to see exactly what is pending.

```
Parameters:
  connection  System id

→ Returns: list of inactive objects with: name, type, ADT URL, owner,
           and whether they are pending deletion
```

---

### Text elements

> **What are text elements?** Every ABAP program has three pools of translatable texts stored separately from the source code: **selection texts** (labels shown next to `PARAMETERS` and `SELECT-OPTIONS` on the selection screen), **text symbols** (referenced as `TEXT-001` etc. in source), and **list headings** (short/medium/long titles shown in report output). These must be maintained separately from the source and are often forgotten when creating new programs.

#### `get_text_elements`
Read text elements for any ABAP program, class, or function group. Retrieves all three categories at once if no category is specified.

```
Parameters:
  objectType    ADT object type: "PROG/P", "CLAS/OC", "FUGR/F"
  objectName    Object name (e.g. "ZCAR_MM_ORDERS")
  category      "selections" | "symbols" | "headings" (optional — omit for all three)
  connectionId  System id

→ Returns: for each element: id, label text, max length (if set), DDIC reference (if set)

Categories:
  selections  Labels for PARAMETERS and SELECT-OPTIONS on the selection screen
  symbols     Text symbols referenced in source as TEXT-001, TEXT-002, etc.
  headings    Report headings: S (short), M (medium), L (long), H (column header)
```

#### `set_text_elements`
Write text elements for an ABAP object. Locks the object automatically and leaves it locked — call `abap_activate` afterwards to activate and unlock. Only the elements listed are updated; existing elements not in the list are left untouched.

```
Parameters:
  objectType    ADT object type: "PROG/P", "CLAS/OC", "FUGR/F"
  objectName    Object name (e.g. "ZCAR_MM_ORDERS")
  objectUrl     ADT object URL — used for locking (from get_abap_object_info)
  category      "selections" | "symbols" | "headings"
  elements      Array of { id, text } pairs:
                  selections → id is the parameter name: "P_PLANT", "S_WERKS"
                  symbols    → id is the 3-digit number: "001", "002"
                  headings   → id is "S" (short), "M" (medium), "L" (long), "H" (header)
  transport     Transport number (required for transportable packages)
  connectionId  System id

→ Returns: confirmation with element list and lock handle; activate to finalise
```

**Typical text element workflow:**
```
1. get_abap_object_info   — get the object URL
2. get_text_elements      — read existing texts to see current ids and gaps
3. set_text_elements      — write the new/updated texts (auto-locks)
4. abap_activate          — activate and unlock
```

---

### Packages

#### `browse_package`
List all development objects inside an ABAP package, grouped by object type. Sub-packages are marked with ▶ and can be expanded automatically.

```
Parameters:
  packageName         Package (development class) to browse, e.g. "ZCAR_MM" or "$TMP"
  includeSubPackages  Also fetch and display the contents of any sub-packages (default: false)
  connectionId        System id

→ Returns: objects grouped by type (PROG/P, CLAS/OC, FUGR/F, DEVC/K, etc.)
           each with name, description, and ▶ marker if it contains children
```

#### `create_package`
Create a new ABAP development package (development class). Packages are the containers that group related objects and control transport behaviour.

```
Parameters:
  name            Package name (e.g. ZCAR_MM_REPORTS)
  description     Short description
  parentPackage   Parent package this lives under (e.g. ZCAR_MM)
  packageType     "development" (default — contains objects)
                  "structure"   (grouping only, no objects directly)
                  "main"        (top-level package)
  swComponent     Software component (e.g. HOME, LOCAL). Leave empty for local packages.
  transportLayer  Transport layer (e.g. Z, SAP) — controls the transport route
  transport       Transport number — required when the parent package is transportable
  connectionId    System id

→ Returns: confirmation with all settings; hints to use create_abap_object next
```

---

### Debugging

> **How ABAP debugging works with AI:** Set a breakpoint, then trigger execution in SAP (run the report, call the BAPI, send the HTTP request). The AI calls `abap_debug_session` with action `listen`, which waits for the breakpoint to be hit, then gives you full control for stepping and inspection — all from the chat window.

#### `abap_debug_session`
Attach to an ABAP debugging session and wait for a breakpoint to be hit, check session status, or detach.

```
Parameters:
  action      "listen"  — block until a breakpoint is hit
              "status"  — check current debugger state
              "detach"  — end the debugging session
  connection  System id
  terminalId  Debug terminal id (generated if not provided)
  ideId       IDE session id (generated if not provided)

→ listen: returns call stack and variable snapshot when breakpoint is hit
→ status: returns current debugger state
```

#### `abap_debug_set_breakpoint`
Set a breakpoint at a specific line in an ABAP source file.

```
Parameters:
  sourceUrl   ADT URL of the source file
  line        Line number to break at
  connection  System id
  terminalId  Debug terminal id (must match the listen session)
  ideId       IDE session id

→ Returns: breakpoint id — store this to delete the breakpoint later
```

#### `abap_debug_delete_breakpoint`
Delete a breakpoint by its id (returned from `abap_debug_set_breakpoint`).

```
Parameters:
  breakpointId  Breakpoint id from abap_debug_set_breakpoint
  connection    System id
  terminalId    Debug terminal id
  ideId         IDE session id
```

#### `abap_debug_step`
Step through ABAP code in an active debug session.

```
Parameters:
  stepType    "stepInto"          — step into the next called method/function
              "stepOver"          — execute current line, skip into calls
              "stepReturn"        — run until current method returns to caller
              "stepContinue"      — continue to next breakpoint
              "terminateDebuggee" — stop the debugged program entirely
  connection  System id
  terminalId  Debug terminal id
  ideId       IDE session id

→ Returns: updated call stack and current source position after the step
```

#### `abap_debug_variable`
Inspect the current values of variables in an active debug session. Can drill into complex types (structures, internal tables, object instances).

```
Parameters:
  parents     Array of variable names or paths to inspect
  connection  System id
  terminalId  Debug terminal id
  ideId       IDE session id

→ Returns: for each variable: name, declared type, actual type, current value
```

#### `abap_debug_stack`
Get the current call stack in an active debug session — all active stack frames with program name, include, and line number.

```
Parameters:
  connection  System id
  terminalId  Debug terminal id
  ideId       IDE session id

→ Returns: ordered call stack frames with program, include, line, event type
```

#### `abap_debug_set_variable`
Change the value of a variable in an active debug session. Useful for injecting test values or bypassing a condition without modifying source.

```
Parameters:
  variableName  Name of the variable to change
  value         New value (as string)
  connection    System id
  terminalId    Debug terminal id
  ideId         IDE session id
```

### Customizing & IMG (in-system engine)

> These tools drive an **in-system customizing engine** (class `ZCL_MCP_CUST_ENGINE` behind a SICF node) so config changes run through the SM30/SM34 maintenance-view runtime — foreign-key checks, change documents and transport recording all happen exactly as a manual SPRO change would. Deploy/refresh it with `customizing_engine_bootstrap`. Full design, delivery-class rules and the governed-transport flow: **[docs/customizing-engine.md](docs/customizing-engine.md)**.
>
> **Governed transport selection:** a recorded write uses an explicit `transport` as-is; with none given it returns an interactive prompt listing your open requests (pass `showAllTransports: true` for everyone's) plus the create options, rather than silently minting one. A supplied request you have no task in gets a task created for you automatically.

#### `img_search`
Search the IMG / SPRO activity tree by keyword. Returns matching activities with their breadcrumb path and the customizing object/table behind each — the way in when you don't know the technical name.

```
Parameters:
  keyword       Keyword(s) to match in IMG activity titles
  namespace / inScopeOnly / language / maxRows   Optional scoping
  connectionId  System id
→ Returns: activities with breadcrumb path + linked customizing object/table
```

#### `customizing_read`
Read the rows of a customizing table/view for a given key (e.g. all config for POS profile `0001`), resolving the maintenance view the standard way.

```
Parameters:
  table, keyField, key   Customizing object + key to read
  connectionId           System id
→ Returns: the matching customizing rows
```

#### `customizing_describe`
Describe a customizing object before changing it: its maintenance object, delivery class, key fields, text table and transport object — so you know how a change will be recorded.

```
Parameters:
  table         Customizing table/view name
  connectionId  System id
→ Returns: maintenance object, delivery class, keys, text table, transport object
```

#### `customizing_diff`
Compare the customizing rows for two keys and report what differs — the basis for a "copy the gaps" plan.

```
Parameters:
  table, keyField, sourceKey, targetKey   What to compare
  connectionId                            System id
→ Returns: rows present in source but missing/different in target
```

#### `customizing_plan_change`
Dry-run a customizing copy/delete: returns the exact rows that would be written or removed, with nothing applied.

```
Parameters:
  table, keyField, sourceKey, targetKey   Planned change
  connectionId                            System id
→ Returns: planned rows (no changes made)
```

#### `customizing_apply`
Copy or delete customizing rows through the SM30 maintenance-view runtime (`VIEW_MAINTENANCE_SINGLE_ENTRY`). **Dry-run by default**; `commit: true` writes. Class C/G/E config records onto a Customizing request (governed transport selection); class-A application tables write direct with no transport.

```
Parameters:
  table, keyField, sourceKey, targetKey   Rows to copy (or targetKey to delete)
  action                                  "copy" (default) | "delete"
  values                                  Per-row field overrides after the key swap
  commit                                  true to write (default false = dry run)
  transport / createTransport / showAllTransports / recordTransport
  connectionId                            System id
→ Returns: rows planned/written, the transport recorded onto, messages
```

#### `org_copy`
Headless copy of an organizational unit and its EC01-style dependent customizing, through SAP's standard entity copier (the "org units in the dark" engine behind EC01/EC02/EC04…) — e.g. clone a plant or sales org with its dependent tables. The commit runs in a background job; the copier records onto a Customizing request it creates itself.

```
Parameters:
  orgUnit, sourceKey, targetKey   Org-key domain and units (e.g. WERKS 1000 → 1010)
  action                          "copy" (default) | "delete"
  commit, createTransport         commit: true copies; createTransport: true acknowledges the copier's own request
  retestScope                     true (default for a copy) | "customizing" | "application" | false (only the copier's set)
  connectionId                    System id
→ Returns: the copier's dependent tables, the retest scope (below), transport, run id / result
```

**Retest scope.** Copying the org unit is rarely what breaks; the entries keyed on it that sit *outside* the copier's set are. The new plant looks complete in SPRO, then the first goods movement or pricing run fails. So the dry run lists, with live row counts for the source and the target:

- **Copied** — the copier's dependent tables (from the copier itself).
- **Not copied — check these** — every customizing table (delivery class C, G or E; client-dependent, transparent) with a key field on the org-key domain (DD03L `DOMNAME` = `WERKS`, `BUKRS`, `VKORG`…) that the copier leaves alone. Those where the source has rows and the target has none come first: that is the retest list. Then tables where both have rows, and a count of tables with nothing for the source.
- **Not customizing** — application and master-data tables (class A) keyed on the domain where the source has rows, summarised (count and the largest few): created by business processes (material extension, postings…), not copied by design.

The counts run as `UNION ALL` statements of 40 tables, six at a time, customizing first, then the copier's own tables, then application data; a statement that fails is split until the table that breaks it is found and reported as unreadable. The probe stops starting new counts 30 s into the call (below the server's 45 s request watchdog) and says how many tables it did not count. Measured on a demo S/4HANA system:

| Org unit | Keyed tables | Copied by the copier | Not copied (C/G/E) | Time |
|---|---|---|---|---|
| Plant (`WERKS`) | ~1,800 | 385 | 363 | ~26 s, all counted |
| Sales org (`VKORG`) | ~620 | 120 | 144 | ~7 s, all counted |
| Company code (`BUKRS`) | ~6,600 | 1,587 | 1,573 | 30 s: customizing complete, application data partly |

A company code has too many keyed tables for one call. The first run always completes the customizing part (the retest list); re-run with `retestScope: "application"` to count the application tables on their own.

**Diff after the copy.** Run the same dry run again — same source and target — once the copy is committed: the copier does not object to an existing target on a dry run, so the three sections then compare the source with the new unit table by table (copier tables still empty on the target, non-copied tables to fill by hand). A commit also appends the scope when the copy finished with enough time left; otherwise it says to run the dry run. For row-level differences in one table, use `customizing_diff`.

#### `customizing_create`
Create new customizing rows from explicit field/value maps, with full (also composite) keys and distinct values per row, when there is no source row to copy. For example storage locations in `T001L` (key `WERKS` + `LGORT`), each with its own description. Rows go through the SM30 view runtime, so foreign-key checks, events, change documents and transport recording run the standard way. Dry run by default.

```
Parameters:
  table            Table name; its generated maintenance view is found automatically
  rows             [{ FIELD: value }, …], each including all key fields
  commit           true to write (default: dry run returning the planned rows)
  onlyMissing      Skip rows whose key exists (default true: idempotent)
  transport | createTransport | workItem   Transport selection, see Transport selection
  recordTransport  false for a direct, untransported sandbox write
  batchInput       true to write a view that needs a dialog by batch input of SM30 (below)
  connectionId     System id
→ Returns: the planned or written rows, and the transport they were recorded on
```

**Views that need a dialog (engine 0.14.0).** Some maintenance views show a popup in an event
and then end the program (V_TCURF, event 19), so the headless view runtime cannot write them.
The dry run names the event, and a commit is refused unless you set `batchInput: true`. Then
the writer job runs SM30 by batch input: it answers the popups with option 1, checks each entry
with Enter, saves it with the request (success means "Data was saved", SV 018), and records the
keys only when SM30 did not. Values go in the way a user types them, so conversion exits apply
(for example the inverted date of TCURF-GDATU). New entries only; updates and deletes of such
views stay manual. Details: [spec 004](docs/specs/004-view-batch-input-fallback.md).

#### `retail_listing`
List articles into retail assortments through SAP's standard listing engine (`EXECUTE_LISTING_ART_ASSORT_RFC`). Listing extends each article to the assortment's sites (plant and valuation segments) and writes the `WLK1` listing conditions; a general assortment propagates to all its assigned sites. Dry run by default. Before listing it checks two retail settings that make SAP's listing write nothing or stop without failing: with "Create listing conditions" (TWPA-LIKON, transaction WSS1) set, SAP writes no `WLK1`, so a commit stops and says so; an assortment without merchandise categories (WRS6) gets a warning, because a listing procedure that checks them stops with WM 589. With engine 0.13.0 it also shows the `retail_check` problems of each requested article and assortment pair (sales view, listing procedure, merchandise category in the assortment). After a commit it reports the number of `WLK1` rows actually written.

```
Parameters:
  items         [{ product, assortment, dateFrom?, dateTo? }, …]; dates default to today / 9999-12-31
  commit        true to execute (default: dry run returning the prepared items)
  connectionId  System id
→ Returns: the prepared or executed listing items with SAP's messages
```

#### `site_copy`
Create retail sites from a reference retail site without the GUI (WB01 cannot run headless, not even as a background batch-input job). Group action: `customizing_write(action: "site_copy")`. Per site, each step only when it is still missing, so a call that runs out of time is simply repeated:

1. the plant with its customizing, through `org_copy` WERKS (SAP's entity copier, EC02);
2. the site's name and street on T001W, and its plant profile row (`RFM_SITE_C_WRF1`, as in "Maintain Retail Site Parameters"), written directly with their keys recorded as R3TR TABU on the plant copy's request;
3. SAP's standard copy from the reference site, `RFM_SITE_COPY_FROM_REFSITE_RFC` (the "Manage Retail Sites" copy): business partner and customer (and for a distribution centre the supplier) from the reference partner (grouping and roles from the plant profile's customizing, TWRF2), site master data, site assortment. T001W then uses the customer's address, as with WB01, and the plant address the entity copier made is deleted;
4. the merchandise categories of the reference site's own assortment (WRS6), which SAP's copy leaves out, through `retail_assortment` with `refAssortment`;
5. a parity check: row counts of the reference and the new site in every table keyed on KUNNR, WERKS, ASORT or BWKEY, with the expected differences explained (WM warehouse T320, listings and assortment modules, the new site's sales area and plant profile row, WB01's material ledger record).

Needs one retail site to copy from (store or distribution centre), and the engine's optional class `ZCL_MCP_SITE_ENGINE` (engine 0.12.0; step 4 needs `ZCL_MCP_RETAIL_ENGINE`, 0.13.0). Listings are not copied: use `retail_listing`. Dry run by default. Tested on S/4HANA 2025: a store or a DC in about 25 seconds, parity equal to the reference except the expected tables.

```
Parameters:
  refSite          Reference retail site
  sites            [{ site, name, street?, postalCode?, city? }, …]
  commit           true to create (default: dry run)
  createTransport  required on commit when a plant is copied: the entity copier creates its own request
  transport        Customizing request for the site data when the plant exists already
  skipTables       expected differences (default ["T320"])
  connectionId     System id
→ Returns: per site the steps done or planned, SAP's messages and the parity check
```

#### Retail master data: `retail_check`, `retail_assortment`, `retail_merchcat`, `retail_article`, `retail_build`
Retail master data the standard way, headless, through the engine's optional class `ZCL_MCP_RETAIL_ENGINE` (engine 0.13.0). Spec and test record: [docs/specs/003-retail-automation.md](docs/specs/003-retail-automation.md).

- **`customizing(action: "retail_check")`**, read-only: what stops a retail flow, often without an error. System: the RFC server group DEFAULT (RZ12; without it SAP's listing writes nothing), listing conditions switched off (TWPA-LIKON), the article master's reference store and DC (TWPA-VLGFI/VLGVZ). Sites: customer, site master data, plant profile row, partner grouping, customer link and address, assortments, sales area. Assortments: users, merchandise categories, distribution chain. Articles: article category (a material without one cannot be listed or sold, and that cannot be fixed later), retail data, sales views. Each article in each given assortment: the sales view of its distribution chain (WM 028), the listing procedure (WM 006) and whether its profile or classification step finds the article's merchandise category in the assortment (WM 589), a price check (WM 127), and site data after listing. Each finding names its fix.
- **`customizing_write(action: "retail_assortment")`**: create an assortment or add merchandise categories (WRS6, with grade) and users (WRSZ) with SAP's `BAPI_ASSORTMENT_MAINTAINDATA`; `refAssortment` adds another assortment's categories. Only what is missing is sent.
- **`customizing_write(action: "retail_merchcat")`**: merchandise categories copied from a reference category, as SAP's ALE inbound creates them: the class of type 026 (`CLMA_CLASS_CREATE`), then T023/T023T with change documents (`MERCHANDISE_GROUP_MODIFY_ALE`).
- **`customizing_write(action: "retail_article")`**: retail articles copied from a reference article with `BAPI_MATERIAL_MAINTAINDATA_RT` (MM41's function): type and article category, basic and retail data, units, sales views and tax classification, each with its own name, merchandise category and EAN (GS1 check digit verified). Internal numbers unless given.
- **`customizing_write(action: "retail_build")`**: one plan of merchandise categories, sites, assortments, articles and listings, run in that order with the actions above and `site_copy`, ending with `retail_check`. Every step skips what exists, so a call that runs out of time is repeated with the same plan; articles need an EAN or a number for that.

All are dry runs unless `commit: true`. The assortment and article dry runs call SAP's BAPI and roll back, so they show SAP's own validation; the merchandise category function commits itself, so its dry run only plans. Master data is not recorded on transports (only `site_copy`'s plant copy is). Tested on S/4HANA 2025: one `retail_build` call created a merchandise category, a store, a general assortment, an article and its listing; the repeat skipped every step.

```
retail_build parameters:
  merchCats    [{ code, name, reference }]
  sites        [{ site, name, reference, street?, postalCode?, city? }]
  assortments  [{ assortment, name?, type? (store|dc|general), salesOrg?, distrChannel?, merchCats?, users?, refAssortment? }]
  articles     [{ key?, reference, name, ean? | number?, merchCat? }]
  listings     [{ article (key, name, EAN or number), assortment, dateFrom?, dateTo? }]
  commit, createTransport (when sites are copied), transport, workItem, connectionId
→ Returns: each step done, skipped or planned, SAP's messages, and the final retail_check
```

#### `customizing_status`
Poll a background write job started by `customizing_apply` / `org_copy` and return its result (rows written, E071K entries, messages) when it finishes.

```
Parameters:
  runId         The run id returned by a pending write
  connectionId  System id
→ Returns: job status, rows written, transport entries, messages
```

#### `customizing_selftest`
Run the engine's built-in self-test (read / plan / transport-resolution paths) against the connected system without changing config.

```
Parameters:
  connectionId  System id
→ Returns: per-check pass/fail with details
```

#### `customizing_engine_bootstrap`
Deploy or update the in-system engine class + SICF node from the version-controlled ABAP source. Run after pulling a new engine version.

```
Parameters:
  connectionId  System id
→ Returns: actions taken (class created/updated, node registered), engine version
```

#### `customizing_engine_cleanup`
Remove the engine's in-system artifacts (class, SICF node) — the uninstall counterpart of bootstrap.

```
Parameters:
  connectionId  System id
→ Returns: artifacts removed
```

#### `customizing_engine_ping`
Health-check the deployed engine: returns its version and the connected client's customizing settings (SCC4 category, recording mode).

```
Parameters:
  connectionId  System id
→ Returns: engine version, client customizing category + recording status
```

### Operations

#### `force_relogin`
Drop and re-establish the ADT session for a connection. Heals a degraded session (every ADT call returns HTTP 400/401/CSRF) without restarting the server. The old session's locks are unlocked and its SAP context is ended before the new login. Every other re-login (idle refresh, failed keep-alive) and a server shutdown do the same, so no lock is left behind in an orphaned context.

```
Parameters:
  connectionId  System id to re-login
→ Returns: confirmation the session was re-established
```

#### `hana_memory_report`
Report HANA memory usage (used / peak / allocation limit, top consumers) via the engine's ADBC access to the `SYS.M_*` views — a quick "is the box healthy" check.

```
Parameters:
  connectionId  System id
→ Returns: used/peak/limit GB and top memory consumers
```


#### `abap_memory_report`
Report the ABAP application server's memory and box-health profile parameters (`PHYS_MEMSIZE`, extended memory, heap and roll areas, buffer size, work-process counts). The companion to `hana_memory_report`: on a single-host appliance, read both and check that the HANA allocation limit plus ABAP working memory plus the OS fit in physical RAM.

```
Parameters:
  connectionId  System id
→ Returns: the profile parameters with their current values
```

#### `engine_deploy`
Install the server's in-system ABAP and choose per unit whether it is transportable (a Workbench Z package on a transport, released to production through CTS like any development) or local in `$TMP` (development only). Run without a unit to see the setup prompt or the current status; re-run to switch a unit. See [In-system ABAP: transported, not pushed](#5-in-system-abap-transported-not-pushed-engine_deploy).

```
Parameters:
  unit           diag (tier 0 read-only diagnostics) | cust (tier 1 customizing engine); omit for status
  transportable  true = Z package on a transport; false = $TMP
  package        Workbench Z package (for a transportable deploy)
  transport      Workbench request to record the objects on
  connectionId   System id
→ Returns: what was deployed where, and the SICF node to register after a transportable deploy
```

---
