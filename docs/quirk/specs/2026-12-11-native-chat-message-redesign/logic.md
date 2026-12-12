# Native chat message redesign

This spec covers a new look for the native chat transcript on desktop and phone: messages as bubbles, the agent's thinking and tool calls folded into hooked work runs, tasks and answered questions in the stream, and quiet time stamps, notices and an unread line. It's written for the owner, who signs it off, and for the agents that build it. The look comes from a reference chat the owner liked; [mock/mock.html](mock/mock.html) applies it to a real session (QRK-53).

## What changes for the owner

Today the live chat right-aligns the owner's messages in a bordered box, leaves the agent's prose flat, and folds tool calls into a plain "N tool calls" disclosure with status dots. Thinking is its own row, every turn opens with a "Turn N · time" hairline, and running tasks and open questions sit outside the transcript. Nothing marks where unread replies start, and the style guide's tool colors aren't used.

After this change every message is a bubble: the owner's on the right in a teal tint, the agent's on the left in gray. The agent's work between two bubbles is one hooked line ("Worked for 1m 12s · thought, ran 4 commands") that opens into a rail of steps, each with its tool glyph and color. A failed step always shows. Subagents and background tasks get a card where they started. Answered questions become bubbles with the pick highlighted. A time shows only after a pause, a wavy "New" line marks unread replies, and issue keys, PRs, commits and file paths in prose become chips. A Work detail setting picks whether finished runs start folded or open. The phone gets the same transcript.

## Conceptual model

1. **Bubble.** A message the owner sends (right, teal tint) or a block of the agent's prose (left, gray). Consecutive blocks stack as separate bubbles. A bubble holding code, a table, a diff or a visual widens to the column and gets a full-size button. An answered question is also a bubble.
2. **Work run.** The agent's thinking and tool calls between two bubbles or cards, drawn as one hooked row that opens into a rail of steps. A run is _live_ while its turn is working and _settled_ after.
3. **Step.** One item in a run, of one of four kinds:
   - _thought_: "Thought for 6s", opening to faint prose
   - _tool_: category glyph and hue, a description, the command in faint mono, a duration when known, and output in an inset panel
   - _used skill_: the skill's chip
   - _answered permission_: "Allowed · <command>" or "Denied · <command>"
4. **Run summary.** The collapsed run's line: a duration when known, then counts by kind ("Worked for 1m 12s · thought, ran 4 commands, edited 2 files"). A live run reads "Working · <elapsed>".
5. **Task card.** The subagents and background tasks one turn started, in the stream where they started, with live per-task state.
6. **Strip.** The running-tasks line above the composer, shown while any task runs.
7. **Attention band.** An open question or permission prompt above the composer.
8. **Notice.** A restart, harness switch or compaction, drawn as a faint centered row.
9. **Time stamp.** A centered time after a pause of 30 minutes or more, or at a new day.
10. **Unread line.** The wavy "New" divider above the first reply the owner hasn't seen.
11. **Chip.** An issue key, PR number, commit hash or file path in prose, drawn tinted with a glyph, that opens what it names.
12. **Work detail.** The Compact / Detailed setting that decides how settled runs start.

## How data flows

**Recording.** The host records each session as it does today. It also starts recording when each tool call starts and ends, for every engine, as an optional field. Codex already reports tool durations; Claude, pi and the ACP engines gain them.

**Grouping.** The existing shared grouping, which desktop and phone already both read, decides which items form a run and which keep their own row (a question, a task roster, a receipt).

**Shared rules.** A new shared rule layer turns that grouping into what each client draws: run membership and summary text, each step's tool category, which runs and steps start open, where time stamps and the unread line go, and which text in prose becomes a chip. Neither client decides any of these on its own.

**Drawing.** Desktop draws the rules as web components and the phone draws them natively, each from the same rule output.

**Open state.** Work detail is a chat appearance setting kept in step between desktop and phone. A run the owner opens or closes by hand stays that way while the chat is open on that client.

**Unread position.** The host already tracks what the owner has seen in a chat. The unread line sits above the first reply after that point, so a reply read on the phone doesn't show as new on desktop.

**Find.** Desktop find-in-chat searches the text of folded steps too. Jumping to a match opens its run and step.

**Mixed versions.** Every new field is optional. An older host without tool timing shows steps without durations; one without reasoning timing shows "Thought" without a duration. A newer host talking to an older client sends nothing that client must understand.

## Key decisions and why

1. **The new look replaces today's transcript.** One design for everyone; Work detail covers taste. A second layout would double every future chat change.
2. **Shared rules first, then four slices, each on desktop and phone together:** bubbles and time stamps; work runs; the task card and attention; chips, quoted replies, the unread line and the full-size viewer. Drift between two clients comes from duplicated logic, so the logic lives once.
3. **Every prose block is a bubble, so narration never folds into a run.** A bubble ends the run before it. Upstream users missed agent requests when narration was folded into "Ran N commands".
4. **Failed steps are never hidden.** In Compact, a run with a failure shows only the failed step plus "Show N more steps". Folded transcripts draw the most complaints when they hide errors.
5. **Open questions never scroll away.** They stay in the attention band until answered, then move into the stream.
6. **Durations are never guessed.** A missing timestamp means counts only, never an estimate.
7. **Thinking is a step in the run.** One place holds all the work in order. Thinking stays readable on its own because each thought opens to its full text.
8. **Teal for the owner's bubble.** It's Quirky's one accent; the reference's rust would add a second accent hue the style guide reserves for state.
9. **Tool hues follow the style guide.** Gold means the agent touched files; the cool hues recede. Hue always comes with a glyph.

## Behavior and scenarios

### Bubbles and time

1. **SC-1: Prose blocks become bubbles**
   - **Given** a turn where the agent writes a sentence, runs three commands, writes again, and ends with an answer
   - **When** the owner views the chat
   - **Then** ✓ three gray bubbles on the left with one work run between the first two and none between the last two; ✓ the owner's message is a teal bubble on the right; no "Turn N" hairline
   - **Screen states:**

     | Row | Shows                                                |
     | --- | ---------------------------------------------------- |
     | 1   | Owner bubble, right, teal                            |
     | 2   | Agent bubble "Reading how native chat ships skills…" |
     | 3   | Hooked run "Worked for 41s* · ran 3 commands"        |
     | 4   | Agent bubble "The map confirms…"                     |
     | 5   | Agent bubble with the answer                         |

2. **SC-2: Wide content widens the bubble**
   - **Given** an agent reply holding a 140-character* line of code
   - **When** the owner views it, then clicks the full-size button on the code block
   - **Then** ✓ the bubble takes the column width while short replies stay content-sized; ✓ a modal opens with the code at full size and a copy button; Esc ✓ closes it and focus returns to the button

3. **SC-3: Time stamps appear only after a pause**
   - **Given** turns at 3:31 PM, 3:40 PM, 4:20 PM and 12:20 AM the next day
   - **When** the owner views the chat
   - **Then** ✓ a stamp before 3:31 PM, ✓ one before 4:20 PM (a 40-minute pause), ✓ one before 12:20 AM (new day); ✗ no stamp before 3:40 PM
   - **Walkthrough:**
     1. 3:31 PM is the first turn: stamp "Dec 1 · 3:31 PM"
     2. 3:40 PM is 9 minutes later: no stamp
     3. 4:20 PM is 40 minutes later: stamp "4:20 PM"
     4. 12:20 AM is a new day: stamp "Dec 2 · 12:20 AM"

### Work runs

4. **SC-4: A finished run folds in Compact**
   - **Given** Work detail is Compact and a settled run with one thought (6s) and four commands, all successful, spanning 1m 12s
   - **When** the owner views it
   - **Then** ✓ one hooked line "Worked for 1m 12s · thought, ran 4 commands" with a category dot per tool kind; clicking it ✓ opens the rail with five steps in order

5. **SC-5: A failed step stays visible in Compact**
   - **Given** Work detail is Compact and a settled run of eight steps where the sixth command exited with code 1
   - **When** the owner views it
   - **Then** ✓ the run shows only the failed step, open, with its command and output and "exit 1" in red; ✓ "Show 7 more steps" under it reveals the rest
   - **Data before:** **Run**: 2 thoughts, 4 commands (1 failed), 2 used skills
   - **Data after:** **Run as drawn**: ✓ failed step open; ✓ 7 steps hidden behind "Show 7 more steps"

6. **SC-6: Detailed opens runs, not every output**
   - **Given** Work detail is Detailed and the run from SC-5
   - **When** the owner views it
   - **Then** ✓ the rail lists all eight steps; ✓ only the failed step's output is open; other outputs open on click

7. **SC-7: Clicking toggles one run only**
   - **Given** Work detail is Compact and three folded runs
   - **When** the owner opens the second
   - **Then** ✓ only the second opens; ✓ it stays open while the chat stays open on that client; Work detail stays Compact

8. **SC-8: Durations only when known**
   - **Given** (a) a run from an older host with no tool timing; (b) a thought with no end time; (c) a run on a current host for a Claude chat
   - **When** the owner views them
   - **Then** (a) ✓ the summary still shows "Worked for", since a run's start and end come from times every host records, and ✓ steps show no durations; (b) ✓ the step reads "Thought"; (c) ✓ each tool step shows its duration ("0.4s")

9. **SC-9: Narration ends a run**
   - **Given** the agent runs two commands, writes "This needs a permission I don't have; I'll ask", then runs one more command
   - **When** the owner views the turn
   - **Then** ✓ run, bubble, run: the sentence is its own bubble and ✗ never appears inside a run

### Live work

10. **SC-10: A live run shows the step in progress**
    - **Given** the agent has run three commands and is now thinking, 1m 04s into the run
    - **When** the owner watches
    - **Then** ✓ the run reads "Working · 1m 04s · ran 3 commands" with a spinner; ✓ under it only "Thinking…" with the last two lines of reasoning, faint, updating as they stream; the earlier steps are folded

11. **SC-11: Runs fold when the turn ends, except ones opened by hand**
    - **Given** two live runs; the owner opened the first by hand while it was live
    - **When** the turn finishes
    - **Then** ✓ the second folds to its summary right away; ✓ the first stays open; ✗ no delayed auto-collapse

12. **SC-12: Tasks get a card and the strip**
    - **Given** the agent starts five subagents (T1 to T5)
    - **When** T1 finishes, T3 asks for permission and the rest work on
    - **Then** ✓ a task card at the point they started reads "Build · 1 of 5 merged" with per-task state (merged, working, needs you); ✓ the strip above the composer reads "4 tasks running" with "1 needs you"; once all five finish ✓ the strip goes and the card keeps the final states

### Attention

13. **SC-13: A permission waits in the band, then becomes a step**
    - **Given** T3 asks to run `pnpm vitest run src/main/native-chat/shared-skills`
    - **When** the owner clicks Allow in the attention band
    - **Then** ✓ the band clears; ✓ the run that asked shows a step "Allowed · pnpm vitest run src/main/native-chat/shared-skills"

14. **SC-14: An answered question becomes a bubble**
    - **Given** the agent asks "What should unified skills mean?" with three options
    - **When** the owner picks "Library and picker" in the band
    - **Then** ✓ the band clears; ✓ the stream shows the question as an agent bubble with the three options numbered and "Library and picker" highlighted with a check

### Finding and reading

15. **SC-15: Find opens folded steps**
    - **Given** Work detail is Compact and "SkillFileSheet" appears only inside a folded edit step
    - **When** the owner searches "SkillFileSheet" on desktop
    - **Then** ✓ the count includes the folded matches ("1 of 3"); jumping to a match ✓ opens its run and step and highlights it

16. **SC-16: The unread line spans devices**
    - **Given** the agent sends four replies while the owner is away; the owner reads the first two on the phone
    - **When** the owner opens the chat on desktop
    - **Then** ✓ the wavy "New" line sits above the third reply; the next time the owner opens the chat ✓ the line is gone

17. **SC-17: Chips open what they name**
    - **Given** a reply mentioning QRK-38, PR #770, commit 411a6511d1 and `logic.md`
    - **When** the owner clicks each chip
    - **Then** ✓ QRK-38 opens the Quirky issue; ✓ PR #770 opens the PR view; ✓ the commit opens its diff; ✓ `logic.md` opens in the editor
    - **Chip rules:**

      | Text in prose            | Becomes     | Opens                  |
      | ------------------------ | ----------- | ---------------------- |
      | QRK-38                   | Issue chip  | The Quirky issue       |
      | PR #770 or #770          | PR chip     | The PR view            |
      | 411a6511d1 (7 to 40 hex) | Commit chip | The commit's diff      |
      | `logic.md`, `src/…/x.ts` | File chip   | The file in the editor |

    - [ASK: Should a bare #770 without "PR" become a chip, given it can also mean an issue number on GitHub?]

18. **SC-18: Replies carry a quote**
    - **Given** the owner replies to the agent's "Here's the mock. Five screens…" message
    - **When** the owner sends "looks right"
    - **Then** ✓ above the owner's bubble sits a clamped excerpt of that message, at most three lines, faint

### Phone and older versions

19. **SC-19: The phone draws the same transcript**
    - **Given** the session from SC-1 to SC-14 open on the phone
    - **When** the owner scrolls it
    - **Then** ✓ the same bubbles, runs, summaries, task card, stamps, chips, quotes and unread line as desktop, from the same rules; the phone has ✗ no find-in-chat

20. **SC-20: Work detail follows the owner**
    - **Given** the owner sets Work detail to Detailed on desktop
    - **When** they open a chat on the phone
    - **Then** ✓ settled runs start open there too

21. **SC-21: An older host still renders**
    - **Given** a current client paired with a host that predates this change
    - **When** the owner opens a chat
    - **Then** ✓ bubbles, runs, stamps and chips draw from the data the host already sends; ✓ steps show no durations; nothing errors

## Screens

The signed-off mock is [mock/mock.html](mock/mock.html) (v3), and its inventory is [mock/screens.md](mock/screens.md).

- **Desktop transcript, Finished · Compact:** matches mock.
- **Desktop transcript, Finished · Detailed:** matches mock.
- **Desktop transcript, Live:** matches mock (task card, live run with thinking tail, strip, attention band).
- **Desktop transcript, Find in chat:** matches mock (folded match opened and highlighted).
- **Chat appearance, default:** matches mock (Work detail setting beside text size, width and contrast).
- **Phone transcript, default:** matches mock (finished session and live session with a permission waiting).

## Open questions

1. **Time stamp on gaps:** no existing component; the tech spec names one.
2. **Unread line:** no existing component; the tech spec names one and confirms which host read signal it uses.
3. **Chips:** no existing component; the tech spec decides where in markdown rendering they're recognized.
4. **Bare #number chips:** see the [ASK] on SC-17.

## Scope and non-goals

**In scope**

- The native chat transcript on desktop and phone, for every engine (Claude, Codex, pi, ACP).
- Bubbles, wide-content widening and the full-size viewer.
- Work runs with all four step kinds, run summaries, live and settled states, and the failed-step rule.
- Tool category glyphs and hues from the style guide.
- The Work detail setting, kept in step between desktop and phone.
- The task card, the restyled strip, the attention band, and answered questions as bubbles.
- Time stamps on gaps, replacing the per-turn hairline.
- The unread line, chips, quoted reply previews and restyled notices.
- Desktop find-in-chat reaching folded steps.
- Hosts recording tool-call start and end for every engine, as an optional field.
- Updating chat e2e specs the new structure breaks, and CI screenshots of a long real-style session on both clients as the done check.

**Non-goals**

- Terminal-tab agents.
- A second layout or a toggle back to the old look.
- Find-in-chat on the phone.
- Composer changes beyond matching colors.
- Redesigning consult peer cards, debate rounds, review cards and the changes card; they take the new spacing only.
- A light-theme redesign; light is checked against the existing tokens, not redesigned.
- Agent-written run titles.

## Glossary

- **Bubble:** a message or prose block drawn as a filled rounded shape, right for the owner and left for the agent.
- **Work run:** the agent's thinking and tool calls between two bubbles or cards, drawn as one hooked row.
- **Step:** one item in a run: a thought, a tool call, a used skill or an answered permission.
- **Live / settled:** a run in a working turn / a run in a finished turn.
- **Run summary:** a collapsed run's one-line text.
- **Work detail:** the setting for whether settled runs start folded (Compact) or open (Detailed).
- **Task card:** the in-stream card listing the subagents and background tasks a turn started.
- **Strip:** the running-tasks line above the composer.
- **Attention band:** the open question or permission prompt above the composer.
- **Time stamp:** the centered time after a gap.
- **Unread line:** the wavy "New" divider.
- **Chip:** a tinted inline link for an issue, PR, commit or file.

## Decisions Locked

**Layout style**

- Every assistant prose block is a gray bubble, narration and answers alike.
- A bubble with code, a table, a diff or a visual widens to the column, with a button that opens the content in a full-size modal.
- The owner's bubble uses the teal tint.
- A time stamp appears only after a pause of 30 minutes or more or at a new day; the per-turn hairline goes.

**Information density**

- Settled runs start folded, but a run with a failed step shows that step open.
- Thinking is a step inside the run.
- The summary is duration plus counts, with the duration only when known.
- A Compact / Detailed Work detail setting; clicking a run toggles only that run.

**Live and loading states**

- A live run shows a spinner, "Working · elapsed" and only the step in progress.
- Streaming thinking shows a faint two-line tail.
- Runs fold when the turn ends, except runs opened by hand while live.
- Tasks get a card in the stream, and the strip above the composer stays while any run.

**Scope and rollout**

- The new look replaces the current transcript.
- The phone gets the same redesign in this project.
- In scope from the mock: inline chips, quoted reply previews, the unread line, tool glyphs and colors.
- Open questions and permissions stay in the band above the composer; answered questions become bubbles.
- Done means every mock element live on desktop and phone, checked with CI screenshots of a long real-style session, with existing chat e2e specs passing.
- Find-in-chat matches text in folded steps and opens the match.
- Per-step durations on every engine: the host records tool-call start and end as an optional field.

**Approach**

- Shared rules first, then four slices that each land on desktop and phone together.

**UX review**

- Signed off at mock v3.

## Industry Insights

- **Both extremes draw complaints.** Folding tool calls by default drew "AND NOW WE CODE BLIND?" in Cursor ([forum](https://forum.cursor.com/t/not-being-able-to-see-what-the-agent-is-doing-is-making-me-nervous/167226)); full-size tool blocks drew "a wall of low-signal noise" in Claude Code ([#73413](https://github.com/anthropics/claude-code/issues/73413)). Hence Compact with failures shown, plus Detailed.
- **Narration folded into tool groups hides requests.** Orca folded messages between tool calls into "Ran N commands", so a request to run a script was easy to miss ([orca #43610](https://github.com/stablyai/orca/issues/43610)). Hence every prose block is a bubble.
- **Persist the detail choice.** Desktop users reopen every group in every session when nothing is remembered ([claude-code #85248](https://github.com/anthropics/claude-code/issues/85248)); Cursor ships density levels ([3.4 changelog](https://cursor.com/changelog/3-4)).
- **Verb-first summaries and "Worked for".** Common across products: "Ran 7 commands", "Explored N tools", "Worked for …" ([May PR #356](https://github.com/May-Agent/may/pull/356)); failed steps stay visible and marked ([Setproduct](https://www.setproduct.com/blog/ai-agent-ui-design-patterns)).
- **Folded or virtualized text must stay findable.** Claude Code's VS Code chat matches only rendered text ([#98604](https://github.com/anthropics/claude-code/issues/98604)). Hence find reaches folded steps.
- **Bubbles for agents are uncommon.** Most agent UIs keep prose flat; cmux offers a Messages view as an option ([cmux #30065](https://github.com/manaflow-ai/cmux/pull/30065)). No user research favors either; the owner chose bubbles from the reference.
- **Share decisions, not rendering.** Teams keeping web and native clients in parity share logic and draw separately; drift came from duplicated logic ([Vellira](https://vellira.dev/blog/two-runtimes), [Bachellerie](https://loicb.tech/blog/2026/shared-web-mobile-codebase)). Hence the shared rule layer.
- **Ship redesigns in slices.** Successful redesigns shipped flagged parts rather than one switch ([Heap](https://www.heap.io/blog/redesigning-heap-without-a-feature-branch), [Quizlet](https://medium.com/tech-quizlet/launching-a-successful-redesign-for-20-million-students-2f4c4b518b6e)).

## Deferred Ideas

- `[tech-spec]` Which existing host read signal places the unread line, and whether it covers chats at rest.
- `[tech-spec]` Where in markdown rendering chips are recognized, so code spans and links aren't chipped.
- `[tech-spec]` The orphaned `native-chat-transcript-*` work-run and height-estimate modules: reuse them for the shared rules or remove them.
- `[tech-spec]` Whether the Chat appearance settings (text size, width, contrast) reach the live transcript today; the codebase map suggests they may not.

## Status & amendments

**Status:** Draft
