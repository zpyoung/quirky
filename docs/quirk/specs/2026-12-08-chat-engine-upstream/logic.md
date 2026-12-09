# Chat engine and upstream: keep Quirky's engine, port by feature

This spec decides how Quirky's chat engine and upstream Orca's chat engine come together. It answers follow-up 1 of the 2026-12-08 upstream review proposal. It is written for the owner, who signs it off and decides each review's ports, and for the agents that run those ports. The decision gates the Native chat port items, the chat-bound phone items, the new chat harnesses, chat performance, the chat side of account switching and host-level MCP, and it sets the starting point for the bots follow-up.

## The answer

Quirky keeps its own chat engine and brings upstream features over one at a time. It does not merge upstream's engine, adopt it, or run two engines.

There are two engines only in name. Quirky's chat runs on Orca's v1.4.237 engine plus Quirky's own layers, and that engine is now Quirky's to own. Upstream's v1.4.299 engine is a source of features. A git merge between them isn't workable, and re-platforming onto upstream's engine costs more than the owner's budget allows (see [Key decisions](#key-decisions-and-why)).

## Conceptual model

- **Quirky's engine.** Orca's v1.4.237 engine, mostly untouched: 53% of its files are byte-identical to v1.4.237, and another 18% differ only by the Orca-to-Quirky rename. On top of it sit about 306 Quirky files: brainstorm, consult, harness switch, shared skills, fork, `quirky view`, `@@` pings and the v1 journal items. They add 20 RPC methods, and a new chat view replaces Orca's. Workstreams, the avatar and Needs you all run on it.
- **Upstream's engine.** By v1.4.299 upstream had moved about 95% of the v1.4.237 engine paths into nested folders and split many files. It added a provider relay, journal schema 4, a second journal database, about 20 RPC methods and about 14 ACP harnesses. Its wire protocol stayed close to Quirky's: the same `agentSession` RPC family, the same protocol version numbers and the same capability gating.
- **A port.** One upstream feature brought into Quirky's engine as one work item, by lifting upstream's code or rebuilding it from upstream's PRs.
- **The feature list.** `docs/upstream-review/chat-engine-features.md` names every engine feature. Each entry says whether the feature is Quirky's own or ported, and which upstream PRs a ported one came from. Each review reads it to tell Quirky's features from drift. This file location is part of the decision, because the owner reads it at every review.
- **Two tracks.** The relay track ports upstream's provider relay. The feature track ports everything else, in five waves.

Where Quirky and upstream both built a feature (fork, plan mode, harness switch, question cards), Quirky's version stays. The port adds only the parts upstream's version has and Quirky's lacks.

## How a port flows

Each port runs through the same steps, in order.

1. **The review picks the feature.** The feature list says what Quirky already has, so the port item names only the missing part.
2. **Lift or rebuild.** Lift upstream's files when the feature is a self-contained module Quirky doesn't have yet, such as the file-rewind checkpoints or an ACP dialect file. A lift changes only imports and Orca naming. Rebuild from upstream's PRs when the feature runs through engine files Quirky also changed, such as the queue, Send all and the restart paths.
3. **Gate it.** Any new chat item or RPC gets a capability flag. An older Quirky phone shows "Update the app to see this" in place of the item. An older paired host shows the feature greyed out.
4. **Give the phone a row.** In the same change, the phone gets a simple row or action for every new item. Full phone UI is a separate port item.
5. **Check it.** PR checks pass, and the feature is checked once in the running app. If the port added a phone row, check that too. Any regression is fixed forward.
6. **Record it.** The port updates the feature list with the upstream PRs it took.

Two rules sit outside the waves:

- Invisible engine fixes and chat-speed work port only when Quirky shows the symptom. Examples are compressed tool output, the bounded reader and hidden chats that stop re-rendering.
- Orca surfaces that Quirky removed come up for reconsideration at each review. These are Orca's chat view, the PTY bridge view, thread goal and the message rail.

## Order of work

**The relay track starts on day one and runs alone.** It ports upstream's provider relay in upstream's order:

1. the daemon relay host, #47229
2. Codex, #47783
3. Claude, #47819
4. ACP, #47828
5. the after-update host restart, #51160
6. the macOS hardening fixes

Pooled shared servers, headless keep-alive, Pi, Antigravity and all Windows or Linux pieces stay out. The estimate is 4 to 6 weeks. Until it lands, an update still restarts a chat's agent, and today's resume flow covers that gap.

**The feature track runs alongside, in the owner's priority order:**

1. **Conversation control, the parts that lift.** Upstream's file-rewind checkpoints join Quirky's fork, with the fork and plan-mode deltas Quirky lacks. This wave lands in the first week and also creates the feature list.
2. **Conversation control, the queue.** Journal schema 4 moves queued messages into journal rows. Send all, per-message agent and options, held send, steering, reply to a message and `/btw` side chats are built on top. The wave is rebuilt from upstream's PRs, about 2 to 3 weeks.
3. **Cards and context.** PR and CI cards next to Quirky's Changes card. Question, plan and approval cards in the brainstorm card style. Attachments and image annotation, compaction markers, subagent views and the worker dock. Continuing a terminal conversation in chat.
4. **More agents and accounts.** Kimi Code and Copilot first, because they're small, then Cursor, Hermes and isolated Antigravity servers. Host-level MCP for chat engines, and the chat side of account switching.
5. **Phone chat.** Phone chat features, history and hand-off, and Needs you on the phone, beyond the rows earlier ports added.

The relay and wave 2 both change the engine's session code. When both are ready, the relay merges first and wave 2 rebases onto it.

### Where each gated item lands

| Upstream item                                         | Lands as                                                                   | Wave  |
| ----------------------------------------------------- | -------------------------------------------------------------------------- | ----- |
| Fork, rewind, /fork, /btw                             | Lift file rewind into Quirky's fork; rebuild /btw                          | 1, 2  |
| Plan mode                                             | Port the deltas onto Quirky's plan mode                                    | 1     |
| Queued messages, steering, Send all                   | Rebuild on schema 4                                                        | 2     |
| Reply to a message                                    | Rebuild (upstream #42650)                                                  | 2     |
| Usage-limited hand-off                                | Stays manual; port only what the manual switch lacks, such as full history | 2     |
| Resume after restart                                  | Relay track                                                                | relay |
| Changed-file, PR and CI cards                         | Rebuild next to the Changes card                                           | 3     |
| Question, plan and approval cards                     | Rebuild in the brainstorm card style                                       | 3     |
| Attachments, image annotation                         | Rebuild in Quirky's view                                                   | 3     |
| Compaction                                            | Rebuild the marker                                                         | 3     |
| Subagent views, worker dock                           | Rebuild on Quirky's dock                                                   | 3     |
| Continue terminal conversations in chat               | Rebuild                                                                    | 3     |
| Copilot, Kimi Code, Cursor, Hermes                    | Lift the dialect files, adding interface members one tier at a time        | 4     |
| Isolated Antigravity chat servers                     | Rebuild                                                                    | 4     |
| Host-level MCP; account switching, chat side          | Rebuild against Quirky's engine                                            | 4     |
| Phone chat, history, hand-off, Needs you on the phone | Rebuild on Quirky's phone app                                              | 5     |
| Naming and navigation polish                          | Case by case at each review                                                | any   |
| Engine reliability; chat performance                  | Only on a symptom Quirky shows                                             | any   |
| Bots behind the avatar                                | Its own brainstorm                                                         | none  |

## Key decisions and why

1. **Keep Quirky's engine.** A trial 3-way merge of upstream's 40 most-changed engine files conflicted in 19 of them, with 77 hunks. Nearly every conflict was in a file Quirky had touched. The clean files still need imports rewritten across about 1,900 moved files. Re-platforming onto v1.4.299 would mean re-landing Quirky's 306 files and 20 RPCs, and the owner's budget is a few days of groundwork.
2. **Port by hand at each review.** Upstream landed about 13,900 commits in seven weeks. Porting chosen features keeps the cost tied to what the owner picks, not to upstream's pace.
3. **Lift self-contained modules, rebuild woven ones.** Lifting reuses upstream's tested code where it doesn't collide with Quirky's changes. Rebuilding avoids dragging in upstream's restructure where it does.
4. **The relay is its own track.** It's about 14K lines across the daemon, the engine and three adapters. Upstream needed about 40 fixes and 4 reverts for it in three weeks. Restart survival matters because Quirky auto-releases four times a day, so it starts first. Its size means it can't be groundwork that blocks features.
5. **Schema 4 arrives with Send all.** Schema 4 is not a version stamp. It moves queued messages from their own table into journal rows, and Send all and per-message agents depend on that layout. Taking it with the first feature that needs it puts a feature behind the restructure.
6. **Quirky's version wins overlaps.** Nothing the owner uses today changes shape. Upstream's extras are added onto it.
7. **Usage-limit hand-off stays manual.** The owner kept the decision from the harness-switch spec.
8. **New items are gated, and phones get rows.** That keeps older phones and older paired hosts working, per the remote and mobile rules in `AGENTS.md`.
9. **One feature list.** Forks that kept a named list of their own features could tell features from drift at each sync (see Industry Insights).

## Behavior and scenarios

### Porting

1. **SC-1: A self-contained feature is lifted**
   - **Given** upstream's file-rewind checkpoints module, which Quirky doesn't have
   - **When** wave 1 ports file rewind
   - **Then** upstream's checkpoint files are copied with only imports and Orca naming changed, Quirky's fork and rewind call into them, and the feature list gains a "File rewind: ported" entry with its upstream PRs
   - **Data before:** **Feature list**: "Fork: Quirky (#792)"; no file rewind entry  
     **Quirky engine**: no checkpoints module
   - **Walkthrough:**
     1. The port agent copies upstream's checkpoints folder and fixes imports and names
     2. Quirky's rewind calls the checkpoint store to restore workspace files
     3. PR checks pass; the owner rewinds a chat once in the running app and sees the files restored
   - **Data after:** **Feature list**: "Fork: Quirky (#792)"; ✓ "File rewind: ported (upstream #57132 and follow-ups)"  
     **Quirky engine**: ✓ checkpoints module present

2. **SC-2: A woven feature is rebuilt**
   - **Given** upstream's Send all, which depends on the queue living in journal rows
   - **When** wave 2 ports it
   - **Then** Quirky's queue moves to journal rows, Send all is rebuilt against Quirky's tree from upstream's PRs, Quirky's own queued-message move keeps working, and the feature list records the PRs used

3. **SC-3: An overlapping feature keeps Quirky's shape**
   - **Given** Quirky's plan mode and upstream's plan mode, where upstream's has fixes Quirky's lacks
   - **When** wave 1 ports plan mode
   - **Then** Quirky's plan cards and flow are unchanged, only the missing fixes are added, and the feature list entry reads "Plan mode: Quirky, with upstream deltas"

4. **SC-4: A port isn't done until it's been checked in the app**
   - **Given** a port whose PR checks pass
   - **When** nobody has used the feature in the running app yet
   - **Then** the port stays open; it closes after one check in the running app, plus the phone row if one was added

5. **SC-5: Invisible fixes wait for a symptom**
   - **Given** upstream's compressed tool output with a 64 KiB cap
   - **When** a review considers it and Quirky shows no storage or speed problem
   - **Then** it is marked "on symptom" and not ported; it becomes a port item once a Quirky bug or measurement matches it

### Mixed versions and rollback

6. **SC-6: Older Quirky phone, newer host**
   - **Given** a host with a ported feature that adds a new chat item, and a phone app without that item's capability
   - **When** the phone opens the chat
   - **Then** the chat reads normally, the new item shows as "Update the app to see this", and actions the phone can't take aren't offered
   - **Screen states:**

     | Row                       | Newer phone             | Older phone                    |
     | ------------------------- | ----------------------- | ------------------------------ |
     | Message rows              | ✓ shown                 | ✓ shown                        |
     | New item, e.g. a CI card  | ✓ shown as a simple row | ✓ "Update the app to see this" |
     | Its action, e.g. Retry CI | ✓ offered               | ✗ not offered                  |

7. **SC-7: Newer desktop, older paired host**
   - **Given** a desktop with Send all and a paired remote host on an older Quirky build without it
   - **When** the owner opens a chat on that host
   - **Then** Send all is greyed out with a note that the host needs an update, and the rest of the chat works

8. **SC-8: The host takes schema 4**
   - **Given** a chat with two queued messages in the old queue table
   - **When** the wave 2 build opens the chat
   - **Then** both messages become journal queue rows in the same order, the desktop and the phone show the same two queued messages as before, and Send all is available
   - **Data before:** **Chat**: queue table holds "Run the tests"_, then "Open a PR"_
   - **Walkthrough:**
     1. The host opens the chat and finds queued messages in the old table
     2. It writes them as journal queue rows, keeping their order
     3. The phone asks for the queue over the wire and gets the same two cards
   - **Data after:** **Chat**: ✓ journal queue rows "Run the tests"_, then "Open a PR"_; phone and desktop show both; ✓ Send all offered

9. **SC-9: Rolling the host back after schema 4**
   - **Given** a host that has written schema 4 queue rows
   - **When** an older Quirky build opens those chats
   - **Then** the affected chats open read-only, and the wave 2 release notes say rollback past this release isn't supported

10. **SC-10: Update before and after the relay**
    - **Given** a Codex chat running a long turn
    - **When** Quirky auto-updates (a) before the relay track lands, (b) after it lands
    - **Then** (a) the agent restarts and today's resume flow offers to continue; (b) the agent keeps running under the daemon and the reopened chat shows the output produced while the app was closed. If the agent died anyway, today's resume flow is the fallback.

11. **SC-11: Orca clients**
    - **Given** an Orca phone app or an Orca host
    - **When** it tries to pair with Quirky
    - **Then** it can't pair (Quirky pairs over `quirky://`), and it's outside this spec's compatibility promise

### Reviews

12. **SC-12: A review uses the feature list**
    - **Given** a later upstream release that improves fork
    - **When** the review reads the feature list
    - **Then** it sees "Fork: Quirky (#792); file rewind: ported", proposes only what's new beyond that, and marks removed Orca surfaces for the owner to reconsider instead of skipping them automatically

## What the bots brainstorm can rely on

Bots get the same engine every other chat uses: the same journal, harnesses, capability gating and RPC family, plus Quirky's existing layers (consult, harness switch, skills, `@@` pings, Needs you). Once the relay track lands, bot sessions also survive app updates. Anything more is for the bots brainstorm to decide and add as port items through the same flow, such as standing sessions, connectors or headless keep-alive.

## In scope and out of scope

**This spec decides:**

- Quirky keeps its engine and ports by feature
- the lift-or-rebuild rule
- the relay track and its first-cut boundary
- schema 4 arriving with Send all
- the wave order and the item mapping
- the gate and phone-row rule for every port
- the done check
- the feature list and where it lives

**Out of scope:**

- porting or implementing anything; each wave is its own work item, and the tech spec says how
- merging upstream's engine, re-platforming onto it, or moving Quirky's files into upstream's folder layout
- automatic usage-limit continue
- pooled shared servers, headless keep-alive, Pi or Antigravity relay support, and any Windows or Linux code
- designing bots behind the avatar
- rebuilding removed Orca surfaces, which each review may reconsider

## Decisions Locked

**Keeping up with upstream**

- Cadence: port the features the owner picks, by hand, at each review
- Groundwork budget: a few days at most before features land, which rules out re-platforming
- Restart survival: high priority; the provider relay starts first as its own track (refined by the approach pick)
- Invisible fixes: port only when Quirky shows the symptom

**Phone and mixed versions**

- Older phone apps: an "Update the app to see this" row for new items
- Phone parity: a simple row or action in the same change; full phone UI is its own item
- On-disk changes: take journal schema 4, arriving with Send all in wave 2 (refined by the approach pick); the one-way door affects host rollback only
- Remote hosts: gate features by host capability

**Feature priority**

- After restart survival: conversation control first
- Overlaps: keep Quirky's version and add what upstream's has that Quirky's lacks
- Chat performance: measure Quirky's view first; port the ideas that match
- Bots: a separate brainstorm; this spec states only what bots can rely on

**What Quirky must keep**

- Usage-limit hand-off: stays manual
- Removed Orca surfaces: reconsidered at each review
- Fork feature list: one list, updated by every port, kept with the upstream review docs
- Done: PR checks plus one check in the running app (and the phone row when added); fix forward

**Approach and process**

- Approach: keep Quirky's engine; features now; the relay as its own track; schema 4 with Send all
- Gray areas: the standard set (no adhd)
- UX review: skipped (no screens in this design)

## Industry Insights

- **A full merge of a rewritten subsystem fails.** claudish's fork tried one, got 111 conflicted files, and rejected it. Only 1 of 12 simulated cherry-picks applied cleanly. [claudish #586](https://github.com/jsboige/claudish/issues/586)
- **A named feature list separates features from drift.** opencode-skein kept only the features in its manifest and treated everything else as drift. Accepted divergence fell from 67 to 35. [opencode-skein #13](https://github.com/androidand/opencode-skein/issues/13)
- **Small divergence compounds, and big gaps are slow to close.** Apache CloudStack's catch-ups took six months to a year, and its rule became "keep the gap under 100 commits". [Apache CloudStack: The Fork](https://blogsarchive.apache.org/foundation/entry/sponsor-success-at-apache-the); [Lessons from maintaining a fork](https://dev.to/bengreenberg/lessons-learned-from-maintaining-a-fork-48i8)
- **Each patch is ongoing upkeep.** Electron's guide asks every patch to record why it exists. [Electron patches](https://www.electronjs.org/docs/latest/development/patches)
- **Parallel rewrites stall.** Pusher stopped finishing a second dashboard and consolidated instead. [Pusher](https://pusher.com/blog/how-pusher-unified-the-product-dashboards/)
- **Wire changes need explicit versions.** A fork that keeps upstream's version numbers after changing the wire can pass a check it should fail. Quirky's separate `quirky://` pairing avoids this with Orca clients. [Metaplay protocol hash check](https://docs.metaplay.io/feature-cookbooks/game-updates-and-versioning/protocol-hash-check)
- **Code comparison (this session).** The engine figures in this spec come from comparing Quirky HEAD with Orca v1.4.237 and v1.4.299 in code. That covers file drift, a trial `git merge-file` on 40 files, the RPC method lists and the provider-relay and schema 4 dependency maps.

## Deferred Ideas

- [tech-spec] Whether wave 2's schema 4 port also needs upstream's "SQLite as source of truth for native chats" change (#39256) underneath
- [tech-spec] How Quirky's restart lease and reconcile code merges with upstream's kept-open reconciler in the relay track
- [tech-spec] Which ACP dialect interface members to add per harness tier, and the launch-spec shape for each
- [tech-spec] Whether upstream's checkpoints module depends on its restructured tree; spike before wave 1 commits to a lift
- [tech-spec] Reconciling Quirky's `queuedMessageMove` with upstream's queued-message move during wave 2
- Upstream harnesses the review didn't pick (Auggie, Goose, Cline, Kiro, Devin, CodeBuddy, DeepSeek, Qwen Code) are candidates for a later review

## Glossary

- **Engine:** the main-process chat runtime: adapters, the session host, the journal, the `agentSession` RPCs and capability gating
- **Journal:** the per-host SQLite store of every chat's rows, read by desktop and phone over the wire
- **Journal schema 4:** upstream's journal version in which queued messages are journal rows instead of a separate table. Builds that only know schema 3 open such chats read-only.
- **Provider relay:** upstream's design that runs a chat's agent under the terminal daemon, so it survives an app restart or update
- **Lift:** copy upstream's files into Quirky, changing only imports and naming
- **Rebuild:** re-implement a feature against Quirky's tree from upstream's PRs
- **Capability gate:** a flag a client or host declares, so a peer only sends items or offers features the other side supports
- **Feature list:** `docs/upstream-review/chat-engine-features.md`, the record of Quirky's own and ported engine features
- **Wave:** one ordered group of feature ports on the feature track

## Status & amendments

Status: Approved (2026-12-08), signed off in the brainstorm companion
