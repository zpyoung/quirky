# Final message vs interim messages in native chat

This spec makes the answer an agent gives at the end of a turn easy to find, separate from the notes it writes while working. It's written for the owner, who signs it off and reads native chat all day, and for the agents that build it.

Today every assistant prose block in a desktop turn renders the same way (`components/chat/turn/Prose.tsx`), in journal order, between collapsed tool runs. Nothing marks which block is the answer, so you read every block to find where the answer starts. Desktop also drops reasoning rows entirely. Mobile folds every settled turn to its answer behind a "Worked for" row, using a rule desktop doesn't share.

## What changes for the owner

- Interim notes, reasoning and tool runs sit together on an indented work rail in the secondary chat color. The answer below them reads exactly like prose does today.
- Each turn ends with a footer: `Working · 14s` while it runs, then `Worked for 1m 42s · Copy`, or how it ended.
- The turn you just watched stays open. Older turns fold their rail into one summary row you can open in place.
- Turns that went wrong, or ended with no reply, never fold.
- Desktop shows reasoning for the first time, as a live two-line tail that collapses to `Thought for 6s`.
- Mobile follows the same rules.

## Conceptual model

Every turn reads top to bottom as work, then answer, then footer. Each block in a turn gets one of three places:

- **Rail.** What the agent did on the way: interim prose, reasoning, tool runs, and provider-marked progress updates. Indented on a left border. Rail prose uses `text-chat-foreground-faint` at `text-sm`, the styleguide's secondary-on-canvas color, so no new token is introduced.
- **Card.** File changes, the changes summary, test results, visuals, asks, plans, errors, agent rosters and background tasks. Cards never fold.
- **Answer.** The prose after the last rail block. It uses `text-chat-foreground` and renders exactly as prose does today.

Blocks keep journal order. A card that arrives between tool runs splits the rail into two segments, and both segments fold into one stub. Every turn ends with a **footer** row that carries its status.

## How data flows

Journal items reach each surface as they do today. Desktop's turn projection (`components/chat/chat-turns.ts`) additionally keeps reasoning rows, which it currently skips. Each surface converts its rows into the small row description the shared rule reads. `NativeChatTurnFoldRow` in `src/shared/native-chat-turn-fold.ts` already has that shape.

The shared turn-layout rule in `src/shared` is pure. Given one turn's rows and its lifecycle, it returns three things:

- each row's place: rail, card or answer
- how the turn ended: answer, no reply, stopped, failed, interrupted, or waiting for you
- whether the turn may fold

Each surface combines that with two facts it owns, which turn is latest and which stubs you opened, to decide what draws.

The change is render-only, with no journal, protocol or RPC change. Because both sides render from the same journal, a newer client on an older server renders correctly, and so does the reverse. Folder workspaces and worktrees are unaffected.

## Key decisions and why

- **Interim recedes, and the answer isn't decorated.** The answer keeps today's prose styling, so long markdown and code blocks don't get boxed. The footer marks where the turn ends.
- **While running, the newest prose is the answer.** Demotion happens mid-turn, while the agent is visibly working, so settling never restyles the text you're reading. Research flagged completion-time layout jumps and classify-at-completion bugs (Codex) as top complaints.
- **The latest turn stays open and older turns fold.** You can check the work you just watched, and long sessions stay short.
- **Turns that need diagnosing never fold.** That covers no reply, stopped, failed and interrupted turns. Hiding the work is worst exactly when something went wrong.
- **One shared rule for desktop and mobile**, so the two surfaces can't disagree about which block is the answer.

## Behavior and scenarios

1. **SC-1: a running turn demotes prose when work follows it**
   - **Given** a running turn whose newest block is prose
   - **When** a tool call, reasoning row or progress update arrives after it
   - **Then** that prose moves onto the rail with a color and indent transition of about 150ms, instant when the OS asks for reduced motion; the footer keeps reading `Working · Ns` with Stop
   - **Data before:** **Turn 3 (running)**: reasoning "Thought for 6s" on the rail; prose "Let me check the CI runner specs first." shown as the answer; footer `Working · 7s`
   - **Walkthrough:**
     1. The agent starts a tool call: Read pr.yml
     2. The prose block moves onto the rail above the new tool row
     3. The agent writes "CI runs on 2-core shared runners, so the event loop…", which shows as the answer
   - **Data after:** **Turn 3 (running)**: rail holds reasoning, "Let me check the CI runner specs first.", Read pr.yml; ✓ answer is "CI runs on 2-core shared runners…"; footer `Working · 14s`

2. **SC-2: provider-marked progress updates go straight to the rail**
   - **Given** a running turn
   - **When** the provider sends a block marked as a progress update
   - **Then** it renders on the rail even when it's the newest block, and never shows as the answer

3. **SC-3: reasoning streams as a tail, then collapses**
   - **Given** a running turn
   - **When** a reasoning row streams
   - **Then** the rail shows its last two lines in italics, updating live; once the row completes it collapses to `Thought for Ns`, which expands to the full text
   - **Screen states:**

     | Moment    | Rail shows                                                                    |
     | --------- | ----------------------------------------------------------------------------- |
     | Streaming | "…and whether vitest changes timer resolution under load" (two lines, italic) |
     | Complete  | `Thought for 6s` (expandable)                                                 |

4. **SC-4: a completed turn settles without reflow**
   - **Given** a running turn whose newest block is prose
   - **When** the turn completes
   - **Then** nothing reflows; the footer changes to `Worked for Ns · Copy`, and Copy puts the answer's markdown on the clipboard
   - **Data before:** **Turn 3**: answer "CI runs on 2-core shared runners…"; footer `Working · 18s`
   - **Data after:** **Turn 3**: ✓ answer unchanged in place; footer `Worked for 19s · Copy`

5. **SC-5: the previous turn folds when you send the next message**
   - **Given** a settled, completed turn that is the latest turn
   - **When** you send another message
   - **Then** that turn's rail segments are replaced by one stub at the first segment's position; its cards, answer and footer stay visible
   - **Data before:** **Turn 1 (latest)**: rail with 3 notes, reasoning 8s, 3 tool runs; **File change card** updater.test.ts +12 −4; answer "Fixed. The test raced a real 50ms timer…"; footer `Worked for 1m 42s · Copy`
   - **Walkthrough:**
     1. You send "Add a line to the changelog too."
     2. Turn 2 becomes the latest turn
     3. Turn 1's rail folds
   - **Data after:** **Turn 1**: ✓ stub `3 notes · thought 8s · 3 tool runs`; **File change card** still visible; answer and footer unchanged

6. **SC-6: opening a folded turn**
   - **Given** a folded turn
   - **When** you click or press Enter on its stub
   - **Then** the rail opens in place and the stub reports itself expanded to assistive tech; it stays open until you close it or the chat reloads

7. **SC-7: a completed turn with no closing prose**
   - **Given** a turn whose last block is a tool run or reasoning
   - **When** it completes
   - **Then** no block is shown as the answer, the rail never folds, even after later turns, and the footer reads `Worked for Ns · no reply` with no Copy
   - **Data before:** **Turn 4 (running)**: rail with "Updating package.json and reinstalling.", Edited package.json, ran pnpm install
   - **Data after:** **Turn 4**: ✗ no answer; rail open; footer `Worked for 58s · no reply`

8. **SC-8: stopped, failed and interrupted turns**
   - **Given** a turn that ends stopped, failed or interrupted
   - **When** it settles
   - **Then** the footer shows the outcome; the rail never folds, even on older turns; any trailing prose still shows as the answer
   - **Screen states:**

     | End         | Footer                                             |
     | ----------- | -------------------------------------------------- |
     | Stopped     | `Stopped after 34s · Copy`                         |
     | Failed      | `Failed after 1m 03s` in the destructive color     |
     | Interrupted | the existing interrupted notice in the footer slot |

9. **SC-9: the agent asks you something**
   - **Given** a running turn
   - **When** the agent raises an ask or a plan approval
   - **Then** the prose just before it shows as the answer, framing the question, and the footer reads `Waiting for you · Ns`; once you answer, work continues in the same turn and the footer returns to `Working`
   - **Data before:** **Turn 7**: answer "Two ways to fix this…"; **Ask card** Fake timers / Longer timeout; footer `Waiting for you · 22s`
   - **Walkthrough:**
     1. You pick Fake timers
     2. The agent starts editing, so the framing prose moves onto the rail
   - **Data after:** **Turn 7**: ✓ **Ask card** shows your pick; footer `Working · 0s`

10. **SC-10: mobile follows the same rules**
    - **Given** the mobile app on a version with this change
    - **When** it renders any of the turns in SC-1 to SC-9
    - **Then** it places blocks, folds and writes the footer the same way desktop does, replacing today's fold-every-settled-turn

## Screens

The signed-off mock is [mock/mock.html](mock/mock.html), with its inventory in [mock/screens.md](mock/screens.md) and review record in [mock/review.json](mock/review.json). It was signed off at v1 with no pins.

Acceptance, one item per screen and state:

- Desktop transcript, settled: matches mock
- Desktop transcript, running: matches mock, including each frame of Play the turn
- Edge-case turns, no reply: matches mock
- Edge-case turns, stopped: matches mock
- Edge-case turns, failed: matches mock
- Edge-case turns, waiting: matches mock
- Mobile transcript, settled: matches mock
- Mobile transcript, running: matches mock

Open questions from the inventory's gaps, which are mocked elements with no repo component yet:

- [ASK: The fold stub (fold-stub, m-fold-stub) is new. Should it extend Activity's details summary row or be a separate component?]
- [ASK: The work rail container (work-rail, latest-rail, open-rail) is new. Should Activity's border-l list become the rail, or should the rail wrap Activity?]
- [ASK: The desktop turn footer (turn-footer, latest-footer, no-reply-footer, stopped-footer, failed-footer, waiting-footer) is new. Should it absorb the stopped/failed lines and InterruptedRow that Turn.tsx renders today?]

## Scope and non-goals

**In:**

- desktop native chat (`components/chat/`)
- mobile native chat, replacing fold-every-settled-turn
- reasoning rows on desktop
- provider-marked progress updates on the rail

**Out:**

- a density setting
- an expand-all control
- terminal-mode agent panes
- any journal or protocol change

## Decisions Locked

**Scope**

- Desktop native chat: in scope
- Mobile parity: same rules, shared from `src/shared`
- Reasoning on desktop: in scope
- Provider progress updates: in scope, always on the rail (assumed from not being excluded)
- Out of scope: density setting, expand-all control, terminal-mode agents

**Styling**

- Direction: interim recedes
- Interim text: on the work rail, secondary color, normal size
- Answer marker: footer row with duration and Copy
- Reasoning: on the rail, live italic preview, collapses after

**While the turn is running**

- Live rule: the newest prose is the answer until a tool call, reasoning row or progress update follows it
- Footer slot: `Working · Ns` while running, then the settled text, in the same row
- Reasoning preview: a two-line tail
- Motion: about 150ms; instant under reduced motion

**Folding**

- Older settled turns fold; the latest stays open until the next message
- The toggle is a stub row where the rail was, opening in place
- Cards never fold
- An opened turn stays open until closed or reload

**Edge cases**

- No closing prose: no answer, rail stays open, footer says `no reply`
- Stopped, failed, interrupted: outcome in the footer; never folds
- Ask or plan approval: ends the visible turn; footer `Waiting for you`

**Success**

- Glance test: in any settled turn you can find where the answer starts without reading the interim text
- Nothing unreachable: every word the agent wrote is visible or one click away

**Approach and review**

- One shared turn-layout rule in `src/shared`, with an adapter per surface
- UX review: signed off at v1, no pins

## Industry Insights

- The pattern that ships in Codex and Cursor folds a completed turn's work into a "Worked for Ns" row with the answer below at full contrast. Neither product dims interim text or uses a rail. ([Codex #56041](https://github.com/openai/codex/issues/56041), [Cursor forum](https://forum.cursor.com/t/new-version-hides-agent-tool-call-details-in-defiance-of-setting/165292))
- Deciding the final message with a classifier at completion causes answers to vanish, get duplicated, or be replaced by a synthetic reply. ([Codex #42017](https://github.com/openai/codex/issues/42017), [#23221](https://github.com/openai/codex/issues/23221), [#34418](https://github.com/openai/codex/issues/34418))
- Turns that end in tool activity should stay expanded so earlier prose isn't presented as the answer. ([dahlia PR #828](https://github.com/dahlia-org/dahlia/pull/828))
- The top complaint about folding is hiding text the user needed, such as a numbered list or a draft. Users also report that interim messages look exactly like the final reply. ([Claude Code #90425](https://github.com/anthropics/claude-code/issues/90425), [#97507](https://github.com/anthropics/claude-code/issues/97507))
- When completion moves the text being read, users notice. ([parallelworks/foundation PR #459](https://github.com/parallelworks/foundation/pull/459))
- Dimmed secondary text fails contrast in several tools, which is why the rail uses the styleguide's secondary token rather than reduced opacity. ([Claude Code #111338](https://github.com/anthropics/claude-code/issues/111338), [#49839](https://github.com/anthropics/claude-code/issues/49839))
- Anthropic models can return interim notes as progress-update thinking blocks. ([Claude API docs](https://platform.claude.com/docs/en/build-with-claude/thinking))
- Option-validation research reused this session's findings and did not run a separate pass.

## Deferred Ideas

- [tech-spec] How a provider progress update is recognized in the journal.
- [tech-spec] Whether mobile's `MobileNativeChatTurnStatus` becomes its footer.
- [tech-spec] The API shape of the extended fold module.
- No scope-creep items came up; the discussion stayed within scope.

## Glossary

- **Turn**: one user message and everything the agent does until the turn lifecycle settles.
- **Settled**: the turn has an end state: completed, stopped, failed or interrupted.
- **Rail, rail segment**: the indented work region; a segment is a contiguous run of rail blocks.
- **Answer**: a turn's trailing prose. Provisional while the turn runs, final once it settles.
- **Stub**: the one-line summary row that replaces a folded turn's rail segments, such as `3 notes · thought 8s · 3 tool runs`.
- **Footer**: the status row that closes every turn.
- **Latest turn**: the most recent turn in the session; its rail stays open until you send another message.

## Status & amendments

**Status:** Approved 2026-11-30. Tech spec authored ([tech.md](tech.md)): the work crosses `src/shared`, the desktop renderer and mobile. It settles the three open questions under Screens: per-block frames instead of a rail container, a new stub component, and a footer that hosts the interrupted notice.

**Amendments:** none
