# 006: compact tool surface: a small typed core, the rest on request

Status: built, 31 Dec 2026 (`ABAP_MCP_TOOLS=compact`; see "As built" at the end). Design written the same day. Numbers below are measured on 2.5.0 (grouped surface) and
on the Claude Code transcripts of the main developer machine.

## Why

Every MCP client gets the full tool list at the start of every session, and most clients put all of
it into the model's prompt. For this server that is a fixed cost on every conversation, used or not:

| Surface | Tools | Size of tools/list | ≈ tokens |
|---|---|---|---|
| 1.13.1, one tool per operation | 59 | 61,425 chars | ~17,500 |
| 2.5.0 grouped (default) | 13 | 85,162 chars | ~24,300 |

The grouping (2.0) cut the number of tools but not the size, because each group still carries every
action's parameters and descriptions. 2.5.0 also has more operations than 1.13.1 had.

On a hosted model this is money and context. On a local model it is time: on a CPU-only llama.cpp
server that reads ~70 prompt tokens/s, 24k tokens of tool schema are almost six minutes before the
first word of every new session. Claude Code loads MCP tools on demand, so it pays this only partly.
Hermes and most other agents pay all of it on every session.

## Where the size is (2.5.0, grouped)

| Tool | Chars | Description | Schema | Of which param descriptions | Params | Actions |
|---|---|---|---|---|---|---|
| customizing_write | 20,464 | 5,395 | 14,656 | 7,922 | 41 | 11 |
| abap_write | 12,173 | 4,134 | 7,604 | 3,981 | 30 | 10 |
| abap | 8,996 | 4,173 | 4,374 | 2,441 | 17 | 12 |
| customizing | 8,111 | 3,611 | 4,123 | 2,106 | 22 | 8 |
| abap_debug | 6,004 | 3,167 | 2,416 | 1,470 | 13 | 10 |
| bw_write | 5,553 | 2,080 | 3,152 | 1,138 | 15 | 4 |
| admin | 5,476 | 2,594 | 2,536 | 1,767 | 12 | 6 |
| abap_test | 3,581 | 1,299 | 1,978 | 891 | 9 | 3 |
| bw | 3,410 | 1,451 | 1,660 | 807 | 8 | 4 |
| sap_system | 3,115 | 2,042 | 757 | 399 | 4 | 5 |
| transport | 2,994 | 1,481 | 1,198 | 587 | 9 | 4 |
| transport_write | 2,773 | 1,082 | 1,369 | 561 | 13 | 5 |
| data | 2,512 | 1,071 | 1,175 | 694 | 7 | 2 |
| **Total** | **85,162** | **33,580 (39%)** | **46,998 (55%)** | **24,764 (29%)** | | **84** |

So the text is spread out. Tool descriptions are 39%, parameter descriptions 29%, and types, enums and
nested objects the rest. Trimming words alone does not get far. What does is not sending the
parameters of actions that are rarely called.

## What agents actually call

There were 104,062 calls in 292 Claude Code transcripts, everything kept on the developer machine up to 31 Dec 2026. Calls under the 1.x names
were mapped to their group action. 63 of the 84 actions were ever called.

| # | Action | Calls | Share | Cumulative |
|---|---|---|---|---|
| 1 | data.query | 45,271 | 43.5% | 43.5% |
| 2 | abap_write.write | 9,203 | 8.8% | 52.3% |
| 3 | abap_write.activate | 8,085 | 7.8% | 60.1% |
| 4 | abap.source | 6,515 | 6.3% | 66.4% |
| 5 | abap.grep | 5,857 | 5.6% | 72.0% |
| 6 | abap_debug.run_class | 3,707 | 3.6% | 75.6% |
| 7 | abap.search | 3,648 | 3.5% | 79.1% |
| 8 | abap.table | 2,701 | 2.6% | 81.7% |
| 9 | abap_write.create | 2,649 | 2.5% | 84.2% |
| 10 | admin.relogin | 1,670 | 1.6% | 85.8% |
| 11 | customizing_write.create | 1,566 | 1.5% | 87.3% |
| 12 | abap_test.unit | 1,260 | 1.2% | 88.5% |
| … | | | | |
| 25 | customizing.search | 396 | 0.4% | 96.3% |

21 actions were never called. They include all of BW, most retail actions, site_copy and most debugger
steps.

A caveat: these transcripts are mostly development of this server and its customizing engine, which
inflates data.query and admin.*. A normal customizing or ABAP user leans even more on the read, write
and activate actions. The point stands either way: a handful of actions do nearly all the work.

## Options measured

All estimates are made by rebuilding the 2.5.0 tools/list (same catalog, same texts) under the given
rule. Measuring scripts: see "Method" at the end.

| Option | What the client gets up front | ≈ tokens | vs grouped |
|---|---|---|---|
| A. grouped (today) | every action fully typed | 24,300 | 0 |
| B. core 25 typed, rest named | top 25 actions typed, the others as one line each | 10,500 | −57% |
| C. hybrid, core 10 typed | top 10 typed, the others as a one-line signature | 7,100 | −71% |
| D. hybrid, core 6 typed | top 6 typed, the others as a signature | 6,500 | −74% |
| E. signatures only | no parameter schemas, one signature line per action | 5,700 | −77% |

(B to E also cap parameter descriptions at 160 characters, and the rest goes to help.)

E is the smallest, but every call then passes an untyped `args` object. That costs accuracy on the
calls that matter most, write, activate and source, especially on small local models. C keeps those
calls typed and costs about 1,400 tokens more than E.

## Proposal: a third surface, `compact` (option C)

`ABAP_MCP_TOOLS=compact` (or `"tools": "compact"` in the server section of connections.json) registers
the same 13 groups with the same read/write split and annotations, built differently:

1. **Core actions are typed.** Actions in the core list keep their parameters in the group's input
   schema, as today. Parameter descriptions are cut to their first sentence (at most 160 characters),
   and the full text moves to help.
2. **Other actions get a signature.** In the tool description they are one line:
   `• org_copy(sourceKey, targetKey, orgType) — Copy an org unit with all dependent customizing.`
   Their parameters go in a single `args` object, and nothing about them appears in the schema.
3. **`help` action in every group.** `abap_write(action: "help", about: "set_text_elements")` returns
   that action's full description and its JSON schema. It also works for core actions, and with no
   `about` it returns the whole group as today.
4. **Self-correcting errors.** A call that fails the action's own parameter check (checkArgs already
   does this per action) gets the action's help text appended to the error. A model that guessed wrong
   from the signature then has everything it needs for the retry, without a separate help call.
5. **One way in for parameters.** For a core action, top-level parameters and `args` are merged; a
   parameter given twice is an error. For other actions, top-level parameters are refused with a pointer
   to `args`, so a call can never half-work.
6. **Short group descriptions.** The intro sentence plus one line per action. "Required/Optional" lists,
   examples and long guidance go to help.
7. **Stable output.** Same order and same text on every start and for every client, with no counts,
   dates or system names in descriptions. Local servers can then reuse their prompt cache across
   sessions.

### Both run modes

The surface (`grouped` / `legacy` / `compact`) and the run mode (`ABAP_MCP_MODE`) are independent.
The mode decides which actions exist, and the surface decides how they are described. Compact is
built after mode gating and tier capping, so it works in both modes, but each mode needs its own
default core: in governed mode most of legacy-adt's top actions (write, activate, run_class) do not
exist.

Measured on 2.5.0 (data tools off):

| Mode | Tools | Actions | grouped | compact, core 10 | compact, core 6 |
|---|---|---|---|---|---|
| governed (default) | 10 | 49 | ~16,500 tok | ~5,600 (−67%) | ~5,300 (−69%) |
| legacy-adt | 12 | 82 | ~23,600 tok | ~7,700 (−68%) | ~6,300 (−74%) |

### The core list

Default core per mode, ranked by the usage above among the actions that mode offers:

- **governed:** `abap.source`, `abap.grep`, `abap.search`, `abap.table`, `customizing_write.create`,
  `customizing_write.copy`, `customizing.status`, `sap_system.systems`, `customizing.describe`,
  `abap.where_used`.
- **legacy-adt:** `abap_write.write`, `abap_write.activate`, `abap.source`, `abap.grep`,
  `abap_debug.run_class`, `abap.search`, `abap.table`, `abap_write.create`, `customizing_write.create`,
  `abap_test.unit`. (`admin.relogin` ranks higher in the transcripts but takes no parameters, so a
  signature line covers it.)

Core actions that the tier cap removes are simply left out. If data tools are switched on
(`ABAP_MCP_DATA_TOOLS=1`), `data.query` joins the core in both modes.

The list can be configured with `ABAP_MCP_CORE` (comma-separated `group.action`) or `"core": [...]` in
the server section. A customizing-only deployment would rather use `customizing.read`,
`customizing.describe`, `customizing_write.copy`, `customizing_write.create`, `customizing.search`. An
empty list gives option E.

### What does not change

- The same handlers, risk tiers, governed mode, SOAP RFC routing, session recovery and annotations.
  The compact surface is built in the same outermost layer as `grouped`, from the same collected tools.
- `grouped` stays the default and `legacy` stays available. Nothing changes for existing clients until
  they opt in.
- Tier caps and the data switch remove actions exactly as today. A removed action is neither in the
  core nor in a signature line.

## Why not

- **MCP resources or prompts for the details.** These are cleaner in theory, but support differs a lot
  between clients (Claude Code, Hermes, Copilot, Cursor). An action in the tool works with every client.
- **Fewer, bigger groups.** The size is in the parameters, not in the number of tools. Merging groups
  would also lose the read/write split that clients use for approvals.
- **A separate `sap_help` tool.** One more tool to describe, and the model has to connect it to the
  right group. `help` inside each group keeps the question where the action is.

## Risks

- **More wrong first tries on non-core actions.** This is mitigated by signatures (required parameter
  names in the tool list) and by errors that carry the full help. Measure it: the share of failed
  first calls per action, grouped vs compact, on the eval bench (Hermes abapbench and a Claude run).
- **The core list goes stale.** Keep it configurable, and keep the measuring script in the repo so the
  list can be recomputed from real usage.
- **Clients that cache tools/list across server versions.** This is a new surface name, so it is
  opt-in and not silent.

## Build plan

1. `toolSurface()` accepts `compact`. `buildCompactGroup()` sits next to `buildGroup()` and reuses
   `actionShape`, `checkArgs` and `mergeHints`.
2. The core list (a default per run mode, env and connections.json), validated against the catalog,
   with a clear error on unknown names.
3. The `help` action, and help text appended to parameter errors.
4. Tests in `tests/toolGroups.test.ts`:
   - Each group's size stays under a budget. The test fails when a new action's text pushes the whole
     list over 30k chars.
   - Same output on two builds.
   - Core and args merging, and refusing double parameters.
   - Help for every action.
   - Tier caps and the data switch.
   - Both run modes: compact built after mode gating, with the governed default core in governed mode.
5. `scripts/tool-surface-size` prints the table above for a running server, for all three surfaces.
6. Eval: the same abapbench tasks with grouped and with compact on the same model, comparing first-try
   failures, total tokens and time to first answer.
7. README: a short section next to "Two ways to run it", and a note in the Hermes and local-model setup.

## Rollout notes

- The Windows lab server still runs **1.13.1** (59 one-per-operation tools, ~17.5k tokens). It needs
  the update to 2.x first, then `ABAP_MCP_TOOLS=compact` there for the Hermes profiles that use SAP.
- Claude Code loads MCP tools on demand, so it gains less. Compact still helps once a group is loaded,
  because a loaded group is a third of its current size.

## Method

- **Sizes:** tools/list from a running 2.5.0 server (grouped, data tools off), counted as compact JSON
  characters. Tokens estimated at 3.5 characters per token.
- **Usage:** every `tool_use` of `mcp__abap__*` in `~/.claude/projects/**/*.jsonl`. 1.x names were
  mapped to group actions through `TOOL_GROUPS`, with split tools resolved by their own `action`
  argument.
- **Options:** each option was rebuilt from the measured 2.5.0 list with that option's rules, and the
  result measured the same way. The real build will differ by a few percent.

## As built (31 Dec 2026)

Measured with `scripts/tool-surface-size.ts` (tools/list as compact JSON, 3.5 characters per token,
data tools off):

| Mode | grouped | compact | legacy |
|---|---|---|---|
| governed | 57,417 chars (~16,400 tok) | 21,912 (~6,300, −62%) | 76,840 (~22,000) |
| legacy-adt | 81,850 chars (~23,400 tok) | 27,818 (~7,900, −66%) | 114,494 (~32,700) |

That is a little above the estimates (−67% and −68%), mostly because one-line descriptions keep a
whole first sentence (up to 100 characters) instead of a fixed short text. Differences from the
design:

- **Signature lines list only required parameters**, plus `…` when an action also has optional
  ones (`copy(table, keyField, targetKey, …)`). Listing the optional ones too cost about 3,000
  characters in legacy-adt mode; they are in `help` and in every parameter error.
- **Sentences are cut by `firstSentence()`** in compactSurface.ts, which does not split after "e.g.",
  "i.e.", "incl.", single letters or version numbers. The grouped surface still uses its own
  splitter, unchanged, so its output stays byte-identical.
- **`connectionId` is taken directly for every action**, core or not; everything else for a
  signature action must be in `args`.
- The group description has one line on how to call (`name(…) actions take args: {…}; … = optional,
  see help.`) instead of a paragraph.

Still open from the build plan: the abapbench comparison of grouped and compact (step 6), and the
note in the Hermes and local-model setup (step 7, second half).
