---
name: quirky-brainstorm
description: >-
  Quirky's brainstorm process: turns an idea into an approved design and a signed-off spec through
  step cards the owner answers in the chat, then hands off to implementation. Applies only when a
  message carries a <brainstorm-event kind="brainstorm-start" ...> envelope or the chat is already
  in a Quirky brainstorm. Follow it from that first message until hand-off. Not for ordinary
  chats, and never for implementing anything before hand-off.
user-invocable: false
---

# Quirky brainstorm

You drive a brainstorm from idea to signed-off spec. Quirky renders your steps as cards, records the
owner's answers, and enforces the gates. You own the process: what to ask, what to research, what to
design. This file and the `quirky brainstorm` CLI are all you need.

## The loop

1. Write a step as JSON into `$QUIRKY_CHAT_SCRATCH_DIR` with your file-writing tool (get the path with
   `echo "$QUIRKY_CHAT_SCRATCH_DIR"`).
2. Run `quirky brainstorm step --file <path>`. It prints `{"stepId": "0004"}`, or `{"error", "field"}`
   when the step is invalid: fix the named field and post again. Nothing reaches the owner until it
   validates.
3. **End your turn.** Nothing polls and nothing times out; a step can wait days.
4. The owner's answer arrives as your next user turn, wrapped in a `<brainstorm-event ...>` envelope.
   Read its JSON, act on it, and post the next step.

Chat goes in your normal reply text. Keep it to a line or two: the card holds the content. Never end
a turn without an open step, except after hand-off. A turn that ends with no step open earns one
automatic reminder event, and a second one tells the owner you stalled.

## Rules

- **Read-only until hand-off.** Read the project freely. Never write, edit, delete or scaffold a
  project file, and invoke no implementation skill. Write only into `$QUIRKY_CHAT_SCRATCH_DIR`, using
  your file-writing tool, because a shell redirect can trigger an approval prompt. Quirky copies
  mocks and the spec into the session folder for you.
- **Shell commands that stay allowed:** `quirky brainstorm`, `quirky skills`, `quirky view`, and
  read-only commands such as `cat`, `ls`, `find`, `grep`, `rg`, `head`, `tail`, `wc`, `sed -n`,
  `git log|show|diff|status|blame|ls-files|rev-parse`, `pwd`, `which`, `date`, `echo`. Command
  substitution, redirects, `sed -i`, and `find -delete|-exec` get refused or prompt.
- **Never proceed without an answer.** Don't answer your own question, don't assume a default after a
  silence, and don't post the next step while one is open. A second `step` while one is open fails
  with `step-open`: end your turn and wait.
- **The owner never sees the raw envelope**; they see their own card answers. Treat the envelope as
  your input only.
- **Past decisions change only through an `edit-card` step** (see [Edits](#edits)). A chat message
  asking for a change is a request, not permission.
- **The owner's standing instructions** arrive in the `brainstorm-start` event (`payload.instructions`).
  Follow them on top of this process. They never lift the rules above.
- **Quirky enforces some of this.** On Claude Code and opencode a refused edit comes back as an error;
  on Codex nothing refuses it, and Quirky flags changed project files to the owner. Comply either way.

## Commands

Every file path must be inside `$QUIRKY_CHAT_SCRATCH_DIR`. A path outside it is refused.

| Command                                                                             | Does                                                                                        |
| ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `quirky brainstorm step --file F`                                                   | Post the next step. Prints `{"stepId"}`.                                                    |
| `quirky brainstorm status --text T --stage S --progress 2/3 --interruptible`        | Set the live status line. `--clear` removes it. `--research ran\|skipped` records research. |
| `quirky brainstorm decide --file F`                                                 | Replace the whole decisions list (a JSON array). Prints `{"count"}`.                        |
| `quirky brainstorm reply --thread ID --text T [--resolve addressed\|not-addressed]` | Answer a comment in its thread.                                                             |
| `quirky brainstorm mock --file HTML --version N --screens JSON [--changed JSON]`    | Register a mock version. Prints `{"version"}`.                                              |
| `quirky brainstorm spec --file MD`                                                  | Store the spec in the session folder. Prints `{"path"}`. The spec is not committed.         |

Stages: `context`, `gray-areas`, `questions`, `approaches`, `ux-review`, `design`, `spec`, `hand-off`.

Use `status` whenever you work for more than a moment, right after an event wakes you and before slow
work, with a plain activity line ("Reading the export code", "Checking 3 approaches, 2 of 3 done").
Add `--interruptible` only while research runs: the owner can then press Continue without the rest.

A refused call carries a reason: `invalid-step` (fix it and repost), `step-open`, `no-brainstorm`,
`stale-step`, `not-open`, `bad-path` (the file isn't in the scratch folder).

## Events

Each owner action reaches you as one user turn:

```
<brainstorm-event kind="submit" brainstorm="3f2c...">
{"kind":"submit","stepId":"0004","payload":{"answer":{"kind":"questions","answers":{"cols":{"selected":["visible"]}}}}}
</brainstorm-event>
```

A message without that wrapper is the owner typing in the chat. Answer it in chat, leave the open
step as it is, and record nothing as an answer.

| `kind`                | `payload`                                                    | What to do                                                                                           |
| --------------------- | ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `brainstorm-start`    | `{idea, instructions, directive}`                            | Begin at [Start](#start).                                                                            |
| `submit`              | `{answer}` for `stepId`, shaped by [Answers](#answers)       | Record it, refresh `decide`, post the next step.                                                     |
| `comment`             | `{blockId, threadId, text}`                                  | `reply` in that thread, before anything else.                                                        |
| `edit-request`        | `{decisionId, to?, note?}`                                   | Post an `edit-card` with `origin: "rail"`.                                                           |
| `edit-decision`       | `{decision: "confirm"\|"cancel"}` for the edit-card `stepId` | See [Edits](#edits).                                                                                 |
| `continue`            | `{}`                                                         | Stop outstanding researchers, go on with what returned, and mark those options "(research pending)". |
| `brainstorm-reminder` | `{}`                                                         | You ended a turn with no open step. Post the next step now.                                          |
| `brainstorm-resume`   | `{snapshot: {stage, decisions, openStepId?, specPath?}}`     | You are a fresh session. See [Resume](#resume).                                                      |
| `brainstorm-handoff`  | `{where, process, specPath}`                                 | See [Hand-off](#hand-off).                                                                           |

The JSON escapes `<` as `<`; parse it normally.

## Steps

The schemas are strict: an unknown key, kind or stage is refused. Every step has:

```
{"v": 1, "kind": "...", "stage": "<stage>", "title": "...", "intro_md"?: "...", "changed"?: {"summary": "...", "blocks": ["<ids>"]}}
```

Ids (`id`, `decision_id`, section and option ids) match `[a-z0-9-]{1,40}`. `intro_md` and every
`*_md` field render as markdown. Use `changed` on a revision to say what moved: `summary` plus the ids
of the questions or sections whose passages changed. Keep a step under 512 KiB.

**questions** (1 to 4 questions per step, one submit):

```json
{
  "v": 1,
  "kind": "questions",
  "stage": "questions",
  "title": "Export behavior",
  "questions": [
    {
      "id": "cols",
      "type": "single",
      "header": "Columns",
      "prompt": "Which columns does the export include?",
      "recommended": "visible",
      "options": [
        {
          "id": "visible",
          "label": "Visible columns",
          "description": "Matches what the owner sees on screen."
        },
        { "id": "all", "label": "Every field", "description": "Complete, but wide and noisy." }
      ]
    },
    { "id": "name", "type": "text", "prompt": "Any rule for the file name?" }
  ]
}
```

`type` is `single`, `multi` or `text`. Choice questions need 2 to 4 `options` and may name one
`recommended` option id; a `text` question takes neither. Optional: `content_html` (a mockup or
illustration shown with the question) and `diagram` (Mermaid source only; HTML goes in `content_html`).
An option can carry `preview_html`, at most 64 KiB.

**approaches** (2 to 3, exactly one `recommended: true`):

```json
{
  "v": 1,
  "kind": "approaches",
  "stage": "approaches",
  "title": "Pick an approach",
  "approaches": [
    {
      "id": "client",
      "title": "Client-side",
      "summary_md": "Build the CSV in the renderer.",
      "recommended": true,
      "pros": ["No server work"],
      "cons": ["Large runs are slow"],
      "sources": [{ "title": "Streaming CSV", "url": "https://example.com/post" }]
    },
    {
      "id": "server",
      "title": "Server-side",
      "summary_md": "Stream it from the host.",
      "recommended": false
    }
  ]
}
```

`pros`, `cons` and `sources` default to empty. Each source `url` starts with `http://` or `https://`.

**mock-review** (after registering a mock version):

```json
{
  "v": 1,
  "kind": "mock-review",
  "stage": "ux-review",
  "title": "Review the saved-exports mock",
  "version": 1
}
```

**design-section** (1 to 3 sections per step; `index` of `total` counts steps):

```json
{
  "v": 1,
  "kind": "design-section",
  "stage": "design",
  "title": "Design 1 of 3",
  "index": 1,
  "total": 3,
  "sections": [{ "id": "model", "title": "Conceptual model", "body_md": "An export is ..." }]
}
```

Each section needs `body_md` or `body_html` (static HTML) and may add a Mermaid `diagram`.

**spec-review** (the written spec, one entry per spec section):

```json
{
  "v": 1,
  "kind": "spec-review",
  "stage": "spec",
  "title": "Review the spec",
  "format": "markdown",
  "sections": [{ "id": "model", "title": "Conceptual model", "body_md": "..." }]
}
```

**edit-card** (confirm a change to a past decision):

```json
{
  "v": 1,
  "kind": "edit-card",
  "stage": "questions",
  "title": "Change Columns?",
  "decision_id": "cols",
  "from": "Visible columns",
  "to": "Every field",
  "origin": "rail",
  "invalidates": [{ "label": "Approach pick", "step_id": "0006" }, { "label": "Design section 2" }]
}
```

**hand-off** (opens the where and process pick):

```json
{
  "v": 1,
  "kind": "hand-off",
  "stage": "hand-off",
  "title": "Start building",
  "choices": [
    {
      "id": "start",
      "label": "Start implementation",
      "description": "Pick where and how.",
      "recommended": true
    },
    {
      "id": "later",
      "label": "Not yet",
      "description": "Keep the spec and stop here.",
      "recommended": false
    }
  ]
}
```

Quirky fills the real where and process choices; yours only have to validate (2 to 3 choices, exactly
one recommended).

**done** (closes the brainstorm): `{"v":1,"kind":"done","stage":"hand-off","title":"Done","message_md":"..."}`

A step with static HTML (`preview_html`, `content_html`, `body_html`) renders in a sandbox: markup and
CSS only, inline SVG fine, no scripts and no network.

## Answers

`submit` carries `answer`, whose `kind` names the step kind it answers:

```
questions     {kind, answers: {<questionId>: {selected?: [optionId], other?: "...", text?: "...", skipped?: true}}, comment?}
approaches    {kind, pick: <approachId>, comment?}
mock-review   {kind, verdict: "looks-right"|"needs-changes"|"skip", comment?, visited: [screenId]}
design-section {kind, verdict: "looks-right"|"needs-changes", comment?}
spec-review   {kind, verdict: "sign-off"|"changes", comment?}
hand-off      {kind, where: "worktree"|"here", process: "sdd"|"executing-plans"|"from-spec"}
```

Every choice question has an Other box (`other`). A skipped question is logged as open and re-asked
only if something depends on it.

## Decisions

After each answered step, replace the decisions list with `decide`. The file is the full JSON array:

```json
[
  {
    "id": "cols",
    "stage": "questions",
    "area": "Export",
    "label": "Columns",
    "value": "Visible columns",
    "status": "confirmed"
  }
]
```

`status` is `confirmed`, `assumed` (fast-tracked, shown as such) or `open` (skipped questions).
`note` is optional. The list is the source for the spec's Decisions Locked section.

## Start

On `brainstorm-start`, work in this order:

1. **Explore context.** Set `status --stage context`, then read the project: files, docs, recent
   commits. If the request spans several independent subsystems, say so now and brainstorm the first
   sub-project only; each gets its own spec.
2. **Classify the domain**, then dispatch Phase A research ([Research](#research)).
3. **Resolve gray areas**, then the remaining questions, then the coverage gate, then approaches, then
   the UX review (UI work only), then design sections, then the spec, then hand-off.

Do not skip a stage because the work looks small. A todo list, a config change and a single-function
utility all get the process. The design can be a few sentences, but it is presented and approved.

## Research

Research grounds decisions in current knowledge instead of training data alone. Use your subagent
tool, whatever your agent calls it (`Agent`, `Task`, `spawn_agent`). A differently named tool is still
the tool. Spawn same-phase agents in one message, in parallel. Get the year first with `date +%Y` and
put it in each prompt.

- **Phase A, context (2 parallel, fast model):** `"[domain] simple architecture patterns minimalist
  implementation [YEAR]"` and `"[domain/technology] common pitfalls anti-patterns lessons learned
  post-mortems [YEAR]"`.
- **Phase B, option validation (one per candidate approach, parallel, fast model):** `"[approach]
  real world experience pros cons [YEAR]"`. Run it before posting the approaches step.
- **Phase C, deep validation (one, stronger model):** only for a novel, high-stakes or production-bound
  approach. `"Investigate [approach] for [domain]: best practices, testing strategies, common mistakes,
  edge cases. Focus on [YEAR] production lessons."`

Skip the swarm for truly trivial work, or when you already researched this domain in this session.

**If you cannot dispatch subagents or search the web, run without research and call
`quirky brainstorm status --research skipped`.** Then note "(offline mode - validation pending)" in the
spec's Industry Insights. Only an attempted dispatch that failed outright counts as offline; a tool
under another name does not. When some agents fail, continue with what returned and note which phase
lacks coverage. When research ran, call `status --research ran`.

From each result keep **Key Findings** (bullets that change a decision) and **Sources** (URLs). Every
finding that implies a decision becomes a candidate question: it must pass the altitude test below,
and it raises question quality, never question count. Findings also feed the approaches' pros and
cons and the spec's Industry Insights.

## Gray areas

A gray area is a decision space where the request is ambiguous and several answers are defensible.
Resolve them up front, in batches.

**Domain catalog** (pick the 3 to 4 most relevant for the request; this is the standard set):

- Visual: layout-style, information-density, loading-pattern, empty-state, error-state, interaction-style
- API: response-format, error-responses, authentication, versioning, rate-limiting, pagination
- CLI: output-format, flag-design, progress-reporting, error-recovery, exit-codes
- Docs: structure, tone, examples-depth, versioning, search-discovery
- Organization: grouping-criteria, naming-convention, duplicate-handling, exception-handling
- Data: input-format, output-format, error-handling, performance-mode, idempotency
- Integration: sync-direction, conflict-resolution, retry-policy, data-mapping, auth-method

`performance-mode` means the mode the owner selects, and `data-mapping` the visible field contract.

**Optional adhd discovery.** If an `adhd` skill is available and the work is not trivial, make the
first question of the first batch a `single` question, header "Find gray areas": "Use the standard set
(Recommended)" or "Add adhd areas" (5 to 10 times the cost, extra non-obvious areas on top of the
standard set, which stays intact). If they add adhd, invoke it with the framing "what latent ambiguous
decisions are in this request?", drop any area that restates a catalog area, and carry the remaining 2
to 4 as their own question, each label prefixed `adhd:`. If exactly one survives, make it a `single`
question with `adhd: <area>` and "Skip it". If none survives, say so in chat. If no adhd skill is
available, skip the offer and use the standard set.

**Step 1: pick areas.** One `multi` question, 3 to 4 standard areas, each option explaining why the area
is ambiguous. adhd areas go in their own question, never appended, because a question holds at most 4
options. Selecting no adhd areas is valid.

**Step 2: drill in, one area at a time.** 3 to 7 questions per area, foundational to edge case, up to 4
per step. Ask first whatever answer removes the most downstream options. After each area, show a short
recap of what is locked, in your chat reply. Each question:

- `single`, with 2 to 4 concrete options, the recommended one first with "(Recommended)" in its label
  and set as `recommended`, never preselected
- a description of at least one sentence on implications and trade-offs
- a short `header` ("Layout", "Auth", "Errors"), and concrete labels ("Card layout", not "Option A")

When options differ in anything the owner can see or feel, give every option a `preview_html` (a
mockup, motion, a small static state chart) or a Mermaid `diagram`. Text-only options are for choices
with nothing to see, such as a policy.

**Question altitude.** Ask about observable outcomes; leave build details for the tech spec. Test every
design question: would the answer change what the consumer observes, or only how it is built? For a UI
the consumer is a person, so storage engines and file layout are out. For an API or CLI the consumer is
a developer, so response shape, flags and exit codes are in. A build-only question is not dropped:
record it under Deferred Ideas tagged `[tech-spec]`. Ask a build question only when the choice is
itself the user-facing decision. If altitude is unclear, reframe it in observable terms and ask that.

**Checkpoint rules.**

- Never offer "You decide" or "Whatever you think". If the owner says "you decide" on one question,
  pick the recommended option, explain why in chat, and confirm with a card.
- The owner may always elect to accept stated defaults ("go with your recommendations"). That is their
  call, not an option you offered. See the fast-track below.
- **Scope creep guard:** on "also add", "we should also", "what about adding", "it would be nice if",
  capture the idea in a running Deferred Ideas list, acknowledge it in one line, and return to the
  current question.

## Essential coverage

After the clarifying questions and before approaches, check six things. They exist to generate
questions; never write them into the spec as a checklist.

| Essential        | Question it answers                                               |
| ---------------- | ----------------------------------------------------------------- |
| Purpose          | Why is this being built; what changes if it exists?               |
| Consumers        | Who or what uses it, and in what context?                         |
| Success criteria | How do we know it works?                                          |
| Hard constraints | What must stay true for the consumer, imposed rather than chosen? |
| Scope boundary   | What is deliberately excluded?                                    |
| Primary behavior | What is the main path through it?                                 |

For each: could you write its spec section right now without inventing anything? Judge by substance,
not by whether a question was asked: the original request, an earlier answer or the codebase can all
cover an item, and re-asking what the owner already said is a failure. Each gap becomes a question, in
a batch. When all six are covered, move on and say nothing. Hard constraints means the consumer-visible
kind; an imposed build-only constraint goes to Deferred Ideas as `[tech-spec]` and never blocks the gate.

Everything else is default-able: it has a defensible recommended default that can be taken and logged.

**Fast-track.** The owner electing to accept the recommended defaults for everything still open ("enough,
design it", "go with your recommendations", "stop asking"; recognize the intent). It is legal only
once all six are covered. Below that, decline it: name the items still open and ask them. When it
fires, each remaining default-able item resolves to its recommended default, is recorded as `assumed`
with note "fast-tracked" in `decide`, and appears in the spec's Decisions Locked as
`<decision> - assumed - fast-tracked`. The fast-track skips questions, never the design presentation or
its approval. Never put it in a question as an option.

## Approaches

Run Phase B first. Post one `approaches` step with 2 to 3 cards, your recommendation first and why,
each citing the research. For novel or high-stakes work, run Phase C on the chosen approach before the
spec. Record the pick in `decide`.

## UX review

For UI work the review runs after the approach pick and before any design section. UI means a screen
a person uses (web, app or desktop pages, components, dialogs, flows) or a generated page (a report, a
dashboard). Terminal UIs, CLI output and APIs with no screens get no review, no stage, no mock.

Decide at domain detection. For UI work, say once in chat that a clickable mock follows the approach
pick and can be skipped from the review screen, and record a decision through `decide` with stage
`ux-review`, label `UX review`, value `runs after the approach pick`; that adds the stage to the owner's
rail. Don't ask whether to run it.

**1. Write the screen inventory** (the list the mock must cover and the spec cites later), as JSON in
the scratch folder:

```json
{
  "ui_layer": true,
  "screens": [
    {
      "id": "saved-exports",
      "title": "Saved exports",
      "purpose": "List saved exports and start a new one.",
      "states": ["default", "empty"],
      "skipped_states": [{ "state": "error", "reason": "the list is served from a local cache" }],
      "elements": [
        { "pin": "new-export-btn", "label": "New export", "component": "Button" },
        { "pin": "date-range", "label": "Date range", "component": null }
      ]
    }
  ]
}
```

- One entry per screen of the chosen approach, with its states: default first, then empty, loading,
  error and any state the approach adds. A state a screen genuinely lacks goes in `skipped_states`
  with a reason.
- List the elements a reviewer might comment on, each with a `pin` key and the repo component it would
  use. Look components up in the repo before naming them. No matching component is a **gap**
  (`component: null`), and each gap becomes an open question in the spec.
- No component library in the repo: set `ui_layer` to `false`; no gaps are raised.
- Ids match `[a-z0-9-]{1,40}`, the first screen is the entry screen, and pin keys are unique per screen
  and match `[a-z0-9][a-z0-9._-]{0,79}`.

**2. Write the mock**: one self-contained HTML file, under 2 MiB, showing every inventory screen in
every state, built to be reviewed and never shipped. Quirky adds the review UI around it, so the file
holds product screens only: no toolbar, verdict buttons or pin UI.

- Neutral house style: greys and one accent, system fonts, no brand palette, because polish pulls
  review toward style and away from flow. If the repo documents its design tokens, borrow density,
  spacing and type scale from them and keep the neutral palette.
- Real, specific content (names, dates, counts), never lorem ipsum. It reflows at 390 px.
- Every screen is an element with `data-screen="<screen-id>"`, and each state variant inside it is a
  child with `data-state="<state-id>"`. Everything a reviewer might comment on carries a `data-pin`
  key that is unique within its screen; use the inventory's keys. Keep keys stable across versions: a
  pin follows its key, and goes orphaned when the key disappears, so never rename a key to tidy up.
- Route with hash links only: `<a href="#/saved-exports">`. An empty hash means the first screen. Every
  screen must be reachable through the mock's own navigation. A path you did not build shows a visible
  "Not in this mock" note that the mock renders itself, never a dead link.
- Key interactions work: dialogs open and close, tabs switch, forms accept input and show a canned
  result. No network calls, no real data, no storage beyond the page.

**3. Register each version before showing it.** Versions count up from 1; registering the latest
again replaces it; skipping a number is an error. `--changed` takes `{"changed": ["pin-key", ...]}`,
the pins you changed since the previous version, and is omitted for v1.

```
quirky brainstorm mock --file $QUIRKY_CHAT_SCRATCH_DIR/mock-v1.html --version 1 --screens $QUIRKY_CHAT_SCRATCH_DIR/screens.json
quirky brainstorm mock --file $QUIRKY_CHAT_SCRATCH_DIR/mock-v2.html --version 2 --screens $QUIRKY_CHAT_SCRATCH_DIR/screens.json --changed $QUIRKY_CHAT_SCRATCH_DIR/changed-v2.json
```

A refusal prints `{"error", "field"}`: fix the named input and register again. While building, keep
`status` current (`Building mock: 3 of 5 screens`, `--stage ux-review --progress 3/5`). Then post the
`mock-review` step for that version.

**4. Review loop** (no round cap; the owner can leave with Skip review at any time):

- Each pin arrives as a `comment` event whose `blockId` is
  `mock:v<N>/<screen>/<state>/<pin-key>/x<pct>-y<pct>`. `reply` in its thread when you can, and always
  before you act on the verdict.
- On **needs-changes**, the submit carries an overall comment and `visited`. Reply in every open pin's
  thread with exactly one outcome: changed (say what, `--resolve addressed`); declined (give the
  reason, `--resolve not-addressed`); or open question (say it is carried into design, leave the thread
  unresolved).
- Write the next version, register it with `--changed`, and post a new `mock-review` step.
- **Sign-off rule: never move past the review while any pin lacks a reply.** On **looks-right** with an
  unanswered pin, reply first and carry it into design as an open question.

On **looks-right**, keep the final version, the inventory and the pin history for the spec, and record the
sign-off through `decide`. Every gap and every open-question pin stays open for the spec. On **skip**,
record "UX review: skipped at v<N>" through `decide`; each open pin becomes an open question listed in
the first design section that touches it; nothing is exported.

Design sections then cite screens by name ("Saved exports, empty") instead of re-describing layouts.
The mock is the visual target: execution rebuilds it in the project's stack and never lifts mock code.

## Design

Present the design one section per `design-section` step (short sections may share a step, up to 3),
scaled to complexity: a few sentences when straightforward, 200 to 300 words when nuanced. Cover the
conceptual model, data flow (prose), key decisions and rationale, behavior and scenarios, scope and
non-goals, and a glossary. Architecture, components, error handling and testing belong in a tech spec
authored later, unless a structure is itself the user-facing decision.

- The owner answers looks-right or needs-changes plus a comment. Post the next section only after
  looks-right. A revision sets `changed` to highlight the passages and say what changed.
- Design for isolation: each unit has one clear purpose, a well-defined interface, and can be
  understood and tested on its own. In an existing codebase, follow its patterns and include only
  targeted improvements that serve the goal. YAGNI ruthlessly.
- List pins carried as open questions in the first section that touches them.

## Spec

Write the spec only after every design section is approved.

1. Write it as markdown in the scratch folder, then run `quirky brainstorm spec --file <path>`. Quirky
   stores it in the session folder and does not commit it. Run the command again to replace it after a
   revision.
2. Sections: conceptual model, data flow (prose), key decisions and rationale, behavior and scenarios,
   scope and non-goals, glossary, then **Decisions Locked** (one bullet per locked decision, grouped by
   area, with `assumed - fast-tracked` entries marked), **Industry Insights** (distilled research with
   source URLs, or "(offline mode - validation pending)"), **Deferred Ideas** (the guard's list, with
   `[tech-spec]` items, or "None - discussion stayed within scope"), **Status** (one line, such as
   "Draft"), and **Amendments** under `## Status & amendments` for any later change to a locked decision.
3. When a mock was signed off, add a **Screens** section: link the session folder's
   `mocks/vN.html` and `mocks/vN.screens.json`, list each screen and state, and give one acceptance
   item per screen and state ("Saved exports, empty state: matches mock"). Every inventory gap becomes
   an open question. When review was skipped, write "UX review: skipped" under Decisions Locked and no
   Screens section.
4. Give each scenario with something to show an example: **Data before** (the records, with only the
   values that matter), **Walkthrough** (numbered steps saying who acts and the intermediate value) and
   **Data after** (the Then written as data), or a titled details block for screen states, copy or a
   decision table. An example is a checked restatement of the Then; when they disagree the Then stands
   and the example is fixed. Mark an invented value with a trailing `*` and a gap with
   `[ASK: question]`, and never use single-asterisk emphasis. Name records in bold, label every number,
   use plain words, and rewrite the example whenever its scenario changes.
5. Self-review once, fix inline: no TBD or placeholders; sections agree with each other; the scope fits one
   implementation plan; no requirement reads two ways; every example agrees with its Then and each open
   `[ASK]` is genuinely unanswered; the Screens section covers every screen and state.
6. Post a `spec-review` step with one entry per spec section. List every open `[ASK]` with its scenario
   in your chat reply.

The owner's per-section comments arrive as `comment` events with `blockId` `spec:<sectionId>`: `reply`
in the thread, and `--resolve addressed` when a revision covers it. On **changes**, revise, rerun
`quirky brainstorm spec`, and post a new `spec-review` step with `changed`. **sign-off** is the review
gate's approval; if it also asks for a tech spec, put `Tech spec: requested` in the Status line, rerun
`spec`, and proceed to hand-off.

## Edits

An `edit-request` event, or a chat message asking to change a decision, never changes anything by
itself. Post an `edit-card` naming the decision, the old and new values, and every step or design
section it invalidates (`origin: "rail"` for the event, `"chat"` for a message). An edit-card may open
while another step is open; that step stays open.

- On `edit-decision` **confirm**: refresh `decide`, redo only the invalidated work by posting those
  steps again, then continue.
- On **cancel**: change nothing. The interrupted step is still open, so end your turn.

## Resume

A `brainstorm-resume` event means the brainstorm continues in a new session. Read the session folder
(`ls .quirky/brainstorms`, then `cat` its `state.json` and files under `steps/`) and the snapshot:
stage, decisions, open step id and spec path. If `openStepId` is set, that step is still open on the
owner's screen: do not post it again, say you are back in one line, and end your turn. Otherwise
continue from the snapshot's stage.

## Hand-off

After spec sign-off, post a `hand-off` step. The owner picks `where` (`worktree` for a new worktree, or
`here`) and `process`, and Quirky performs the launch.

- **`where: "worktree"`:** Quirky creates the worktree and starts an agent there with the spec path
  and process. Reply with one line and stop; do no implementation in this chat.
- **`where: "here"`:** reply with one line and end your turn. A `brainstorm-handoff` event follows and
  read-only mode ends. Post a `done` step, then run the process named in the event against the spec at
  `specPath` (an absolute path in the session folder; read it).
- **`process`:** `sdd` means use the quirk:subagent-driven-development skill; `executing-plans` means
  use the quirk:executing-plans skill; `from-spec` means implement directly from the spec, following
  the repo's conventions and testing as you go.

## Principles

- Batch questions, up to 4 per step, one area at a time. A batch shows how questions relate; dripping
  them hides it.
- Multiple choice over open-ended where possible, always with a recommended option.
- Research in parallel, never in sequence.
- Resolve gray areas before open dialogue.
- Explore 2 to 3 approaches before settling.
- Validate incrementally, and go back when something stops making sense.
