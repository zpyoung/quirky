# Native brainstorm: a Quirky-owned brainstorm in every native chat

The owner can start a brainstorm in any native chat. The steps arrive as cards in the chat stream, and a side panel shows the stage and the decisions so far. Every step can be answered from the desktop or the phone, and the brainstorm ends with a signed-off spec and a hand-off to implementation.

## What changes for the owner

- **No more localhost tab.** Brainstorms run in the chat where the agent and the code already are. quirk's own brainstorming skill still works as before, but Quirky no longer needs it.
- **Answer from the phone.** A long brainstorm no longer stalls because the owner is away from the desk.

## Conceptual model

A **brainstorm** is a Quirky session attached to one native chat. It holds:

- the idea
- the current **stage**: context, gray areas, questions, approaches, UX review, design, spec, hand-off
- the ordered **steps** the agent posted, each with the owner's answer
- the **decisions** list
- **threads** pinned to blocks
- half-typed **drafts**
- the live **status line**
- the registered **mock versions**
- the **spec**

Quirky owns all of that state. The agent owns the process.

The feature has three parts, each with one job:

- **The brainstorm skill** is the process the agent follows. It is quirk's full brainstorming process ported into Quirky and owned by Quirky from now on: gray areas with the optional adhd discovery, research swarms, approaches, UX review, design sections, spec and hand-off.
  - Quirky loads the skill into every native chat (Claude Code, Codex, opencode), the way chat visuals are loaded today, and appends the owner's **Brainstorm instructions** to it.
  - quirk's own skill is not changed and keeps running on its own.
- **The session** is the record, plus the rules Quirky can check without trusting the agent:
  - the agent can't change project files until hand-off
  - nothing moves on without the owner's answer
  - every decision change goes through a confirmation card

  The session lives in the workspace's **session folder**, `.quirky/brainstorms/<slug>/`, next to the spec. The folder is local and untracked, and it works the same way in git worktrees, folder workspaces and SSH workspaces.

- **The surfaces** are how the owner sees and answers a brainstorm:
  - step cards in the chat stream, with the side panel holding the stage rail and decisions
  - wide views for the UX review and spec review
  - phone equivalents of each

The agent talks to the session only through `quirky brainstorm …` commands, using the companion's vocabulary: step, status, decide, say, reply, mock and spec. Any agent that can run a shell command can drive a brainstorm.

## How data flows

1. **Starting.** The owner types `/brainstorm <idea>` in a native chat, or picks New brainstorm. Quirky then:
   1. creates the session folder
   2. puts the chat's agent in read-only mode
   3. loads the skill and the owner's instructions
   4. sends the idea as the first turn
2. **Agent to owner.** The agent reads the project and reports progress with `quirky brainstorm status`. That progress becomes the live status line, which offers Continue without the rest while research runs. The agent then posts a step with `quirky brainstorm step`.
   - Quirky validates the step. An invalid step goes back to the agent as an error, and the owner sees nothing.
   - A valid step is recorded and rendered as a card, and the chat is marked _needs you_: the same toast and mobile push as any agent that needs the owner.
   - The agent's turn then ends. Nothing polls and nothing times out.
3. **Owner to agent.** When the owner submits a card, Quirky records the answers, collapses the card and sends the agent a new turn carrying the answers. Thread comments, chat messages and decision changes reach the agent the same way, as tagged turns. A phone answer takes this path too, so it reaches an agent running on the desktop or on a remote host through the session, never through a page.
4. **Files.** The agent never writes into the project during a brainstorm. Mocks and the spec go through `quirky brainstorm mock` and `quirky brainstorm spec`, and Quirky writes them into the session folder.
5. **Hand-off.** The owner picks two things:
   - **where:** a new worktree, or continue in this chat
   - **what process:** SDD or executing-plans when the agent has quirk installed; otherwise "implement from the spec"

   Read-only mode then ends. For a new worktree, Quirky creates it and starts an agent there with the spec path and the chosen process.

## Key decisions and why

- **Answers arrive as a new chat turn, not a poll.** Codex and opencode have no background wake-up the way Claude Code does. A turn is the one thing every native-chat agent already handles, and it lets a step wait for days at no cost.
- **Quirky enforces the gates instead of trusting the prompt.** The gates are read-only until hand-off, no progress without an answer, and a confirmation card for every decision change. Research found that gates checked from state help whatever model is running, while written rules are only partly followed.
- **The whole process stays in the agent's context.** In the one controlled comparison found, a full in-context procedure failed less often than stage-by-stage orchestration. Quirky renders and records, but it doesn't choose the next question.
- **The step and event vocabulary is the companion's.** Porting the process becomes translation, not redesign, and the companion's validation rules carry over.
- **Session state lives with the workspace.** Keeping it in `.quirky/brainstorms/<slug>/` makes Resume with another agent, reopening exactly where the owner left off, and SSH workspaces work without new sync machinery.
- **Phones get interactive mock frames for the UX review, behind a capability.** Phone visuals are sealed today, but a mock review needs clicks. A phone that declares the capability renders the mock in the same no-network sandbox as the desktop. An older phone shows "Open on desktop" for that one step and can still answer every other step.

## Behavior and scenarios

### Starting

1. **SC-1: /brainstorm turns a native chat into a brainstorm**
   - **Given** an open Claude Code chat on a git worktree
   - **When** the owner sends `/brainstorm CSV export for test results`
   - **Then** a session folder is created, the chat header shows the brainstorm title and a "Read-only until hand-off" chip, the side panel shows the stage rail at Context, and the agent starts reading the project with a live status line
   - **Data before:** **Chat**: Claude Code, no brainstorm; **Workspace**: quirky · main
   - **Walkthrough:**
     1. The owner sends `/brainstorm CSV export for test results`.
     2. Quirky creates `.quirky/brainstorms/csv-export*/` and puts the agent in read-only mode.
     3. Quirky sends the idea to the agent with the skill and the owner's instructions.
   - **Data after:** **Brainstorm**: ✓ stage Context; 0 steps; 0 decisions; **Chat**: ✓ read-only chip shown; **Session folder**: [ASK: Is the session folder named from the idea alone (csv-export) or with the date (2026-11-30-csv-export)?]

2. **SC-2: New brainstorm starts an empty brainstorm with a chosen agent**
   - **Given** Claude Code, Codex and opencode are available
   - **When** the owner picks New brainstorm from the new-chat menu and chooses Codex
   - **Then** a new chat opens in the brainstorm's empty state, asking what to brainstorm, with Codex as the agent; the brainstorm starts when the owner sends the idea

### Answering steps

3. **SC-3: A step card waits for the owner, then collapses**
   - **Given** a brainstorm whose agent posts a three-question batch
   - **When** the owner answers two questions, skips one and submits
   - **Then** the card collapses to a one-line summary, the answers go to the agent as a new turn, the two answers appear in the decisions list as confirmed and the skipped one as open, and the rail moves on when the agent posts the next step
   - **Data before:** **Step 2 (questions)**: open; Columns, Empty runs, Filename unanswered
   - **Walkthrough:**
     1. The owner picks Visible columns and Disabled with a reason, and skips Filename.
     2. The owner presses Submit. Quirky records the answers and collapses the card.
     3. Quirky sends the agent a turn carrying the three answers.
   - **Data after:** **Step 2**: ✓ answered, collapsed; **Decisions**: ✓ Columns = Visible columns (confirmed); ✓ Empty runs = Disabled with a reason (confirmed); Filename (open)

4. **SC-4: An unanswered step never times out**
   - **Given** a step has been open for two days
   - **When** nothing happens
   - **Then** the step is still open, the worktree still shows needs you, and no answer is assumed

5. **SC-5: Typing in the composer talks to the agent and leaves the card open**
   - **Given** a step card is open
   - **When** the owner types "why not Parquet?" in the composer
   - **Then** the agent replies in the chat, the card stays open with its drafts, and nothing is recorded as an answer

6. **SC-6: Comments are threads pinned to a block**
   - **Given** a design section is shown
   - **When** the owner comments on it
   - **Then** a thread opens on that section, the agent replies in the thread, and when a revision covers the comment the thread is marked addressed; threads survive a restart

7. **SC-7: Changing a decision needs a confirmation that lists what it redoes**
   - **Given** Columns = Visible columns, an approach is picked, and design section 2 is approved
   - **When** the owner presses Change on Columns, picks Every field and confirms
   - **Then** the confirmation card lists the approach pick and design section 2 as redone; on Confirm only those are redone; on Cancel nothing changes and the interrupted step returns
   - **Data before:** **Decisions**: Columns = Visible columns; Approach = Client-side; **Design section 2**: approved
   - **Walkthrough:**
     1. The owner presses Change on Columns and picks Every field.
     2. Quirky shows the confirmation card listing Approach pick and Design section 2.
     3. The owner confirms.
   - **Data after:** **Decisions**: ✓ Columns = Every field; Approach (open, to redo); **Design section 2**: ✓ to redo
   - **Screen states:**

     | Element             | Shown                                                           |
     | ------------------- | --------------------------------------------------------------- |
     | Confirmation card   | ✓ "Change Columns?" with old value struck through and new value |
     | Redo list           | ✓ Approach pick (step 4); Design section 2                      |
     | Decisions panel row | ✓ "changing" until confirmed or cancelled                       |

8. **SC-8: A chat message that changes a decision becomes a confirmation card**
   - **Given** Columns = Visible columns
   - **When** the owner writes "actually export every field" in the composer
   - **Then** the agent sends the same confirmation card as SC-7 instead of changing the decision itself

### UX review and spec

9. **SC-9: UI work gets a clickable mock review**
   - **Given** a brainstorm about a screen, after the approach pick
   - **When** the agent registers a mock
   - **Then** a UX review card appears in the chat with a thumbnail, screen and pin counts and component gaps. Open review shows the wide review view with the screen list, the mock, the pins list and the verdict bar (Skip review, Needs changes, Looks right). Pins become threads, and Needs changes leads to a new mock version with Show changes.

10. **SC-10: Spec review ends with Sign off**
    - **Given** all design sections are approved
    - **When** the agent writes the spec through `quirky brainstorm spec`
    - **Then** Quirky writes it to the session folder, the spec review view shows it with per-section threads, and Sign off moves to hand-off; the spec file is not tracked by git

### Hand-off

11. **SC-11: Hand-off picks where and what**
    - **Given** a signed-off spec in a git worktree whose agent has quirk installed
    - **When** the owner picks New worktree and SDD and presses Start implementation
    - **Then** Quirky creates a worktree, starts an agent there with the spec path and SDD, read-only mode ends, and the brainstorm chat shows a Handed off card linking to the worktree
    - **Screen states:**

      | Agent and workspace                  | Where options                          | Process options                        |
      | ------------------------------------ | -------------------------------------- | -------------------------------------- |
      | Claude Code with quirk, git worktree | ✓ New worktree; ✓ Continue here        | ✓ SDD (recommended); ✓ executing-plans |
      | Codex without quirk, git worktree    | ✓ New worktree; ✓ Continue here        | ✓ Implement from the spec              |
      | Any agent, folder workspace          | ✗ New worktree hidden; ✓ Continue here | as above, by agent                     |

### When things go wrong

12. **SC-12: An agent that stops pauses the brainstorm**
    - **Given** the agent hits a usage limit at the approaches step with a half-written answer
    - **When** the limit hits
    - **Then** the chat shows Paused with the reason, Resume and Resume with another agent; the decisions, threads and draft are kept; resuming starts a fresh agent session with the skill, the owner's instructions and the session record, and it continues at the open step

13. **SC-13: Reopening shows the brainstorm exactly as it was**
    - **Given** the owner quit Quirky with a step open and a draft typed
    - **When** the owner reopens the chat days later
    - **Then** the same step, draft, threads and decisions are shown, and the agent starts again only when the owner next submits or types

14. **SC-14: Invalid steps and missing steps don't reach the owner as broken cards**
    - **Given** a brainstorm in progress
    - **When** (a) the agent posts an invalid step; (b) the agent ends a turn with prose and no step
    - **Then** (a) the error goes back to the agent and nothing is shown; (b) Quirky sends one automatic reminder, and if the agent still posts nothing the chat shows "The agent didn't post a step" with Remind again

15. **SC-15: Read-only mode refuses project edits**
    - **Given** a brainstorm before hand-off
    - **When** the agent tries to edit a project file
    - **Then** the edit is refused; `quirky brainstorm` commands still work

16. **SC-16: An agent without research tools runs without research and says so**
    - **Given** an opencode chat without web search
    - **When** the brainstorm reaches a research phase
    - **Then** the brainstorm continues, the side panel shows "Research: skipped (no web search)", and the spec's Industry Insights section says research was skipped

### Phone

17. **SC-17: Every step can be answered from the phone**
    - **Given** a brainstorm running on the desktop, and a paired phone
    - **When** the owner opens it on the phone
    - **Then** the open step can be answered there, the decisions open in a sheet and can be changed with the same confirmation, and the answer reaches the agent as a turn
    - **Screen states:**

      | Step kind                                     | Phone with the interactive-frame capability | Older phone         |
      | --------------------------------------------- | ------------------------------------------- | ------------------- |
      | Questions, approaches, design, spec, hand-off | ✓ answerable                                | ✓ answerable        |
      | UX review                                     | ✓ interactive mock, tap and hold to pin     | ✗ "Open on desktop" |

### Settings

18. **SC-18: Brainstorm instructions are added to every brainstorm**
    - **Given** the owner saved "Always ask how the feature behaves on Quirky Mobile." in Brainstorm instructions
    - **When** any brainstorm starts, with any agent in any project
    - **Then** the agent receives the instruction on top of the built-in process

## Screens

The signed-off mock is [mock/mock.html](mock/mock.html) (v2), with the inventory in [mock/screens.md](mock/screens.md) and the review record in [mock/review.json](mock/review.json). Each item below must match the mock.

- **Starting a brainstorm**
  - [ ] Default (new-chat menu with New brainstorm): matches mock
  - [ ] Slash (/brainstorm in the composer's menu): matches mock
- **Brainstorm chat**
  - [ ] Default (open question step, collapsed step, thread, side panel): matches mock
  - [ ] Loading (research status line, Continue without the rest): matches mock
  - [ ] Approaches: matches mock
  - [ ] Design (section with thread and verdict): matches mock
  - [ ] Edit-confirm (change confirmation card): matches mock
  - [ ] Paused (Resume, Resume with another agent): matches mock
  - [ ] Empty (new brainstorm awaiting the idea): matches mock
- **UX review**
  - [ ] Chat card: matches mock
  - [ ] Interact: matches mock
  - [ ] Comment (pins and threads): matches mock
  - [ ] Changes (new version, Show changes, addressed pins): matches mock
  - [ ] Phone: matches mock
- **Spec review**
  - [ ] Default (sections with threads, Sign off): matches mock
  - [ ] Signed: matches mock
- **Hand-off**
  - [ ] Default: matches mock, plus the process choice from SC-11, which v2 predates
  - [ ] Started (Handed off card): matches mock
- **Mobile brainstorm**
  - [ ] Default (step card): matches mock
  - [ ] Decisions (sheet): matches mock
- **Brainstorm instructions**
  - [ ] Default: matches mock
  - [ ] Empty: matches mock

These mocked elements have no component in the repo yet, so each is an open question for the build:

- [ASK: Which component do comment threads use? This covers threads on blocks, spec sections and mock pins. Today's diff comments are in-memory only.]
- [ASK: Which component do the stage rail and decisions list use? None exists, though the view-spec steps node is a candidate.]
- [ASK: Which mobile components do the decisions button and sheet use? None exist yet.]
- [ASK: Which components do the UX review's screen list, pin markers and pins list use? None exist yet.]

## In scope and out of scope

In scope:

- `/brainstorm` and New brainstorm in every native chat (Claude Code, Codex, opencode).
- The full ported process, including adhd, research swarms and the UX review.
- Every screen in the signed-off mock on desktop, and the phone equivalents, including the interactive mock review behind a capability.
- The Brainstorm instructions setting.
- The read-only gate.
- Pause and resume, including resuming with another agent.
- Reopening exactly where the owner left off.
- Local specs in `.quirky/brainstorms/<slug>/`.
- The hand-off card, which picks where (new worktree or this chat) and what (SDD or executing-plans when quirk is installed, otherwise implement from the spec).

Out of scope:

- **Changing quirk's own brainstorming skill.** It keeps running independently, companion tab included.
- **Committing specs, or a Copy into repo action.** Specs stay local and untracked.
- **Per-project instructions.** Instructions are per owner only.
- **Agents in plain terminal panes.** Native chats only.
- **Porting SDD into Quirky, and a native SDD run view.** After hand-off, implementation shows as an ordinary worktree or chat.
- **Sharing a brainstorm with someone else.**
- **Starting brainstorms from the future brain chat.** The session being a Quirky capability makes this possible later.

**Success:** the owner's next real feature is brainstormed end to end in Quirky, from `/brainstorm` to a signed-off spec and hand-off. Some steps are answered on the phone, the companion tab is never opened, and nothing is lost across a Quirky restart.

## Decisions Locked

**Scope**

- What gets built: a Quirky feature. Quirky owns the brainstorm flow, prompts and UI, and quirk's skill stops being the source.
- Agents: every native-chat agent (Claude Code, Codex, opencode).
- Why: one place to work, with no localhost tab, and answering from the phone.
- Success: a real feature brainstormed end to end in Quirky, as described above.

**Layout**

- Where it lives: cards in the chat stream, plus a brainstorm side panel with the stage rail and decisions.
- Entry point: `/brainstorm` in any native chat, plus New brainstorm in the new-chat menu.
- Card size: the open step is full size, and answered steps collapse to one line.
- Spec location: a file in the project's `.quirky/` folder.

**Interaction**

- Composer: talks to the agent while the card stays open, and decision changes come as a confirmation card.
- Comments: threads pinned to a block, kept with the session and marked addressed.
- Changing a decision: Change in the decisions panel, then confirm a card listing what it redoes.
- Mobile: every step can be answered on Quirky Mobile.

**Sync direction**

- quirk's own brainstorm: both run independently.
- Process: quirk's full process, including adhd, research swarms and the UX-review mock.
- Customizing: per-owner instructions added on top of the built-in process.
- Spec in git: local only, untracked.

**Error state**

- Unanswered step: waits indefinitely with no default, and the chat shows needs you.
- Agent crash or limit: Paused, with Resume and Resume with another agent.
- Reopening: exactly where the owner left off, drafts included.
- No code before sign-off: Quirky enforces read-only mode until hand-off.

**Approach, hand-off and research**

- Approach: the agent drives the brainstorm through `quirky brainstorm`. Quirky renders native cards, keeps the session state and enforces the gates.
- Hand-off where: a new worktree with an agent started on the spec, or continue in this chat.
- Hand-off what: quirk's SDD or executing-plans where the agent has quirk; otherwise implement from the spec.
- Run view: implementation shows as an ordinary worktree or chat.
- Agents without research: run without research, marked as skipped.

**Process of this brainstorm**

- Gray-area discovery: the standard set, without adhd. All four areas were clarified.
- UX review: Looks right at mock v2, with no pins.

## Industry Insights

- **Question UIs that time out or drop answers let agents run ahead.** Cursor users reported timed-out plan questions letting the agent write code, and Claude Code issues report questions auto-submitting empty answers. Claude Code made auto-continue opt-in in v2.1.200. This finding is why steps never time out. ([Cursor forum](https://forum.cursor.com/t/while-planning-agent-questions-timing-out-resulted-in-agent-writing-code-without-permission/151337), [claude-code #73393](https://github.com/anthropics/claude-code/issues/73393))
- **A full in-context procedure beat graph orchestration** in a 200-conversation comparison: 11.5% vs 24% failures on travel booking, and 5% vs 17% on insurance claims. ([Dennis et al.](https://arxiv.org/abs/2604.27891))
- **State-checkable gates help in proportion to need, not obedience.** A gate refusing state-violating actions raised one agent's pass rate from 0.39 to 0.54. ([Zhang et al.](https://arxiv.org/abs/2609.25686))
- **Written workflow rules are followed only partly.** Gated Claude Code workflows still leaked undeclared changes in 11 of 247 checks. ([Abdo & Brom](https://arxiv.org/abs/2611.05094), [Böckeler](https://martinfowler.com/articles/exploring-gen-ai/sdd-3-tools.html))
- **Question tools hit flat-schema walls.** They have no threads, no history and no revisiting, and people build separate review windows to get line comments. ([MCP elicitation](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation), [r/ClaudeCode](https://www.reddit.com/r/ClaudeCode/comments/1xe8l86/))
- **Some agents ask in prose instead of calling the question tool.** Codex did so in 5 of 5 runs without preset options. This finding is why Quirky sends a reminder when a turn ends without a step. ([mcode PR #2173](https://github.com/Mzeey-Empire/mcode/pull/2173))
- **Generative-UI protocols break on malformed agent output and on mobile.** A2UI saw missing UI tags and schema contradictions. MCP Apps widgets were silently dropped on ChatGPT iOS, and 68 of 869 registry servers shipped broken UIs. ([A2UI #3259](https://github.com/a2ui-project/a2ui/issues/3259), [OpenAI forum](https://community.openai.com/t/bug-chatgpt-mobile-app-fails-to-render-mcp-app-widget-when-the-widget-linked-tool-is-called-after-another-tool-in-the-same-assistant-turn-regression-july-10/1387449), [mcpscore audit](https://dev.to/mcpscore/mcp-apps-in-the-registry-869-servers-and-the-five-ways-their-uis-break-1kb8))
- **Spec workflows feel heavy and drift.** Kiro specs go rigid, Spec Kit is criticized as "reinvented waterfall", and specs don't update themselves. Kiro's Markdown Review, with passage comments sent in one batch, is the closest analogue to spec review. ([Kiro specs](https://kiro.dev/docs/specs/), [AWS builders](https://dev.to/aws-builders/what-i-learned-using-specification-driven-development-with-kiro-pdj), [codemyspec](https://codemyspec.com/blog/spec-driven-development))
- **Question fatigue and missed intent are the mirror failures.** Users reported both too many questions and fixed options that miss what they meant. Shipping each question with a recommended answer and a free-text box helps. ([Cursor forum](https://forum.cursor.com/t/total-non-starter-cursor-is-asking-me-questions-on-every-turn/167453), [r/codex](https://www.reddit.com/r/codex/comments/1rgeeou/do_you_find_plan_mode_that_useful/), [dev.to](https://dev.to/abdullahsaad5/the-hard-part-of-my-ai-agent-wasnt-doing-the-work-it-was-planning-it-n0k))

## Deferred Ideas

- Port SDD into Quirky as a built-in process, with a native run view in the brainstorm panel. This needs its own brainstorm.
- quirk's skill handing off to Quirky's brainstorm when it runs inside a Quirky chat. This was considered and not chosen, since the two coexist for now.
- Per-project brainstorm instructions in `quirky.yaml`.
- A Copy into repo action for local specs.
- The agent offering to switch a normal chat into a brainstorm.
- [tech-spec] Read-only mode must still let the agent run `quirky brainstorm` commands. Claude Code's plan mode blocks Bash, so each agent needs its own permission setup.
- [tech-spec] How the skill is loaded for each agent. Claude Code uses `--plugin-dir` and Codex uses a skill root, as chat visuals do today, but opencode's mechanism isn't settled.
- [tech-spec] The session folder format and its locking when a desktop and a phone write at once, plus the capability names for the new chat items and the interactive phone frames.
- [tech-spec] Older desktop and phone clients need a readable fallback for brainstorm chat items, and a remote host on a different version than the client needs one too.

## Glossary

- **Brainstorm:** the session attached to a native chat, from `/brainstorm` to hand-off.
- **Stage:** one of context, gray areas, questions, approaches, UX review, design, spec and hand-off. The stage rail shows them.
- **Step:** one card the agent posts and the owner answers. A step is a question batch, approaches, a mock review, a design section, a spec review, a change confirmation or the hand-off.
- **Decision:** a recorded answer in the side panel, marked confirmed, assumed (fast-tracked) or open.
- **Thread:** a comment conversation pinned to a block: a question, design section, spec section or mock pin.
- **Mock version:** one registered revision of the agent's clickable mock.
- **Pin:** a comment dropped on a spot in a mock.
- **Read-only mode:** the agent can read the project and talk to the brainstorm, but can't change project files until hand-off.
- **Session folder:** `.quirky/brainstorms/<slug>/`, which holds the record, mocks and spec. It is local and untracked.
- **Brainstorm skill:** Quirky's built-in copy of the brainstorming process.
- **Brainstorm instructions:** the owner's own guidance, added to the skill in every brainstorm.
- **Companion:** quirk's localhost browser page for brainstorms, which this feature replaces inside Quirky.

## Status & amendments

Status: Approved (2026-11-30), signed off with the SC-1 session-folder naming question and the four component gaps open for the build. Tech spec: written ([tech.md](tech.md)); gate fired because the work crosses the engine, desktop, CLI and phone.

**Amendments:**

- 2026-11-30: Three feasibility findings from the tech spec survey. The owner was away, so each takes the recommended resolution and is listed in the PR for review.
  - Codex has no read-only sandbox in Quirky's policy, so the read-only gate is enforced for Claude Code and opencode only. During a Codex brainstorm, Quirky flags project files changed in a turn with a status row instead of refusing them (the "Allowed, but flagged" fallback from the error-state questions). SC-15 holds for Claude Code and opencode.
  - SC-1's open question is settled as: the session folder is named from the idea alone (`csv-export`), with `-2`, `-3` on a collision.
  - A new worktree doesn't contain the local, untracked spec, so the hand-off prompt names the spec by its absolute path in the original session folder.
