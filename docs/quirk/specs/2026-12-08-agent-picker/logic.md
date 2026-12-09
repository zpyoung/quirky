# Agent picker: one launch picker on Quirky's parts, used by every agent chooser

## Status & amendments

**Status:** Approved (2026-12-08). Tech spec: authored at execution if the lane needs one.

**Amendments:** none yet.

## What changes and why

This spec decides how upstream Orca's redesigned agent picker comes into Quirky, and which surfaces use it. It answers follow-up 5 of the 2026-12-08 upstream review proposal. It is written for the owner, who signs it off, and for the agents that run the `port-agent-picker` lane in Wave 2.

Quirky still runs Orca's v1.4.237 picker, `AgentCombobox`. It picks an agent and nothing else, and seven surfaces use it. Model and effort live in separate dropdowns on some surfaces (automations, Source Control) and nowhere on the others. Upstream's v1.4.299 picker puts agent, model, effort, Fast and permission into one popover, and uses it at every launch. Quirky gets the same picker, built on the pieces it already has for the chat model chip, so a launch and a chat look and behave alike.

## Conceptual model

- **Launch picker.** One popover that replaces `AgentCombobox` and every ad hoc agent menu. It has an agent rail on the left and a setup pane on the right.
- **Rail.** It lists, from top to bottom:
  - the Chat tile;
  - the enabled agents, with the default agent first and starred, then ready agents, then the rest;
  - Blank Terminal, where the surface allows it.

  Right-clicking an agent tile offers Set as default agent.

- **Agent tiles always open a terminal.** This keeps the [Chat provider spec](../2026-11-30-chat-provider/logic.md)'s rule. The **Chat tile** opens a Quirky chat. Its pane adds an Engine choice (Claude, Codex, pi) above model and effort, and the engine is fixed after the first message, as in that spec.
- **Setup pane.** From top to bottom:
  - a search box that searches every agent's models, with a refresh button;
  - the model list, with the newest model per family and the rest behind More models;
  - an effort row of segments from Low to Max, with Default outside them and a Fast toggle at the end;
  - a footer with the Mode button, Save as default, and Done.
- **Closed trigger.** It reads Agent · Model · Effort · Fast. The model always shows, as its resolved value when it's on Default. Effort and Fast show only when picked for this launch. When space runs short, parts drop from the right and the agent name always stays.
- **Default.** The value a launch gets when nothing is picked: the agent's default model and effort from Settings → Agents, or "Agent decides" when none is set.
- **Shared picker rules.** The rules the chat model chip already uses, from the [native picker spec](../2026-11-30-native-picker-redesign/logic.md). They cover the family top list, the segmented effort control (up to five levels, radio rows above that), effort carry-over on a model switch, and mode order. The launch picker uses the same rules and renders the same pieces. It differs from the chat chip in two deliberate ways: Fast sits at the end of the effort row, and the trigger shows "· Fast".
- **Saved surface.** A surface that stores its pick with itself, such as an automation, a Source Control recipe, a quick command, a loop or a workstream. One-off surfaces use the pick once.

The chat composer's chips (#753, #754, #756) stay separate. They change a live chat. The launch picker only decides how something starts.

## Data flow

**Agents.** The rail lists what the host's agent detection reports, filtered by the agents enabled in Settings. It is the same detection the combobox's callers use today, so it works on local, SSH and paired hosts. When no enabled agent is ready, the rail lists every agent. The pane then names what the selected agent is missing (Install, Sign in or Enable) and offers a button for it.

**Models.** The pane reads each host's model catalog, the same source the chat chip reads. The last known list, or the built-in seed on first run, shows at once with a quiet Refreshing note. New models slot in when the fresh list arrives. The refresh button forces a re-list.

**Default.** Settings → Agents gains a default model and effort per agent. Every launch's Default resolves to it, and the pane shows the resolved value marked "default". An agent with nothing set shows "Agent decides".

**Where a pick goes.**

- One-off launches use the pick once. These are the workspace composer, the + menu, the dashboard, floating terminal and setup checklist launches, session continuation and fork hand-off. Save as default writes the pick to Settings → Agents.
- Saved surfaces store the pick with themselves, in the shapes Quirky already saves. Agent launches use launch overrides. Source Control text tasks use the Source Control AI model and effort.
- If a saved model is no longer in the agent's list, it stays selected and is marked "no longer listed", and launches still pass it.

**Mixed versions.** Nothing changes on the wire for older clients.

- A paired host that can't list models, or can't take model and effort at launch, still lets you pick the agent. Model and effort are dimmed with "Update Quirky on <host> to pick models here". The launch carries only what that host understands.
- The new Settings defaults and the quick-command fields sit behind a capability, so an older host simply doesn't offer them.
- The phone's new row is gated the same way, and older phones keep today's list.

## Surfaces

Every agent chooser moves to the launch picker. Each surface shows only the parts that apply to it.

| Surface                                                                                | Chat tile                          | Blank Terminal            | Mode | Pick is stored                                                                               |
| -------------------------------------------------------------------------------------- | ---------------------------------- | ------------------------- | ---- | -------------------------------------------------------------------------------------------- |
| Workspace composer and its modal                                                       | ✓                                  | ✓                         | ✓    | once, or Save as default                                                                     |
| + menu New agent entry                                                                 | ✓                                  | ✓                         | ✓    | once, or Save as default                                                                     |
| Dashboard launch options, floating terminal controls, setup checklist                  | where the surface can start a chat | where it allows one today | ✓    | once                                                                                         |
| Session continuation, fork hand-off                                                    | ✗                                  | ✗                         | ✓    | once                                                                                         |
| Automations                                                                            | ✓ (automations in chat)            | ✗                         | ✓    | with the automation                                                                          |
| Terminal quick commands                                                                | ✗                                  | ✗                         | ✓    | with the command, which gains model and effort                                               |
| Loop setup, new workstream orchestrator                                                | ✗                                  | ✗                         | ✓    | with the loop or workstream                                                                  |
| Source Control AI action dialog, recipe rows                                           | ✗                                  | ✗                         | ✓    | with the recipe                                                                              |
| Source Control text generation (commit message, PR description, branch and chat names) | ✗                                  | ✗                         | ✗    | with the action. The first model row is Default, and a Custom command tile sits in the rail. |
| Settings → Agents                                                                      | n/a                                | n/a                       | n/a  | as the agent's default model and effort                                                      |

The + menu's customizable icon row is not part of this lane. The app-rail design owns it. This lane changes only the + menu's agent entry.

## Behavior and scenarios

### Picking and launching

1. **SC-1: Pick an agent, model and effort, and launch**
   - **Given** the workspace composer, with Claude as the default agent and Opus 5.5 at High as Claude's Settings default
   - **When** the owner opens the trigger, picks Sonnet 5.5 and the Max segment, and presses Done
   - **Then** the picker closes after three clicks, the trigger reads "Claude · Sonnet 5.5 · Max", and the workspace launches Claude in a terminal on Sonnet 5.5 at Max
   - **Data before:** **Composer agent field**: Claude, Default (Opus 5.5, High)  
     **Claude Settings default**: Opus 5.5, High
   - **Walkthrough:**
     1. The owner clicks the trigger. Claude's tile is selected and its pane shows Opus 5.5 checked and marked "default"
     2. The owner clicks Sonnet 5.5, then the Max segment
     3. The owner presses Done
   - **Data after:** **Composer agent field**: ✓ "Claude · Sonnet 5.5 · Max"  
     **Claude Settings default**: Opus 5.5, High (unchanged)  
     **Launched terminal**: ✓ Claude on Sonnet 5.5, effort Max

2. **SC-2: An untouched launch reads only what it changes**
   - **Given** Claude's Settings default is Opus 5.5 at High and nothing is picked
   - **When** the trigger renders
   - **Then** it reads "Claude · Opus 5.5", with the model resolved from Settings. Effort is left out because it is on Default, and the pane shows the High segment outlined with "default: High" in its header

3. **SC-3: Default effort with no Settings value**
   - **Given** pi has no default effort in Settings
   - **When** the owner selects pi in the rail
   - **Then** no segment is outlined, the effort header reads "Agent decides", and the launch passes no effort

4. **SC-4: Reset to default**
   - **Given** the owner picked Max for Claude in this launch
   - **When** the owner clicks Reset to default in the effort header
   - **Then** no segment is filled, High is outlined again, and the trigger drops "· Max"

### Search and the model list

5. **SC-5: Search across agents**
   - **Given** the picker is open on Claude
   - **When** the owner types "sol"
   - **Then** the pane lists matching models grouped by agent (Codex: gpt-5.6-sol; pi: gpt-5.6-sol). Agents with no match dim in the rail. Picking a result selects that agent and model and clears the search.
   - **Data before:** **Picker**: Claude selected, no query
   - **Walkthrough:**
     1. The owner types "sol"
     2. The pane shows Codex › gpt-5.6-sol and pi › gpt-5.6-sol. Claude and Gemini dim.
     3. The owner picks Codex › gpt-5.6-sol
   - **Data after:** **Picker**: ✓ Codex selected; ✓ model gpt-5.6-sol; query cleared

6. **SC-6: The top list shows the newest model per family**
   - **Given** Claude lists eleven models
   - **When** the owner opens Claude's pane
   - **Then** the list shows Opus 5.5, Fable 5.2, Sonnet 5.5 and Haiku 5.5, then "More models (7)", which expands in place. This is the native picker spec's SC-1 to SC-4, applied unchanged.

7. **SC-7: A saved older model joins the top list**
   - **Given** a loop saved Opus 4.8
   - **When** the owner opens its picker
   - **Then** Opus 4.8 shows checked at the end of the top list, and More models counts one fewer

### Effort and Fast

8. **SC-8: Effort carries over, or drops with a notice**
   - **Given** the owner picked Opus 5.5 at Max, and Haiku 5.5 offers Low, Medium and High
   - **When** the owner picks Haiku 5.5
   - **Then** effort becomes High, the highest level Haiku has that isn't above Max, and "Effort is High for Haiku 5.5" shows under the effort row until the owner picks an effort or closes the picker. An effort left on Default stays on Default.
   - **Data before:** **Picker**: Claude, Opus 5.5, effort Max
   - **Walkthrough:**
     1. The owner picks Haiku 5.5
     2. Max isn't offered, so the nearest lower level is High
   - **Data after:** **Picker**: ✓ Haiku 5.5, effort High; ✓ notice "Effort is High for Haiku 5.5"

9. **SC-9: Fast sits at the end of the effort row**
   - **Given** the selected model lists a fast speed
   - **When** the pane renders
   - **Then** a Fast toggle sits at the end of the effort row. Turning it on adds "· Fast" to the trigger. Models without a fast speed show no toggle.

10. **SC-10: Six levels or more**
    - **Given** an agent's model offers more than five effort levels, not counting Default
    - **When** the pane renders
    - **Then** effort shows as radio rows, by the shared rule, and Fast sits under them

### Mode

11. **SC-11: Mode follows the chat mode chip**
    - **Given** Claude offers Plan, Ask, Accept edits, Auto and Full access, and Claude's permission default in Settings is Ask
    - **When** the owner opens the Mode button in the footer
    - **Then** the modes are listed from least to most access, with Full access in the warning color. Ask is selected. The pick applies to this launch only, unless the surface saves it.

12. **SC-12: Text tasks have no mode**
    - **Given** the Source Control commit message picker
    - **When** it opens
    - **Then** there is no Mode button, no Chat tile and no Blank Terminal. A Custom command tile sits in the rail.

### Defaults

13. **SC-13: Save as default**
    - **Given** the owner picked Sonnet 5.5 at Max for Claude in the composer
    - **When** the owner clicks "Save as Claude's default"
    - **Then** Settings → Agents shows Claude's default as Sonnet 5.5, Max. This launch's pick returns to Default, which now resolves to Sonnet 5.5 at Max. The link disappears, and later launches resolve Default to the same values.
    - **Data before:** **Claude Settings default**: Opus 5.5, High  
      **Composer pick**: Sonnet 5.5, Max
    - **Walkthrough:**
      1. The owner clicks "Save as Claude's default"
      2. Settings is written with model and effort, and with Fast if it's on
    - **Data after:** **Claude Settings default**: ✓ Sonnet 5.5, Max  
      **Composer pick**: ✓ Default (Sonnet 5.5, Max)  
      **Composer trigger**: ✓ "Claude · Sonnet 5.5". Effort is on Default again, so it drops from the trigger.

14. **SC-14: A one-off pick doesn't stick**
    - **Given** the owner launched Claude on Haiku 5.5 from the + menu without saving
    - **When** the owner opens the + menu picker again
    - **Then** Claude's pane shows its Settings default again

15. **SC-15: Set the default agent from the rail**
    - **Given** Claude is the default agent
    - **When** the owner right-clicks Codex and picks Set as default agent
    - **Then** the star moves to Codex and Codex sorts first in the rail. The same default agent setting Settings uses is written.

16. **SC-16: Settings → Agents default model and effort**
    - **Given** Settings → Agents lists Claude, Codex and pi
    - **When** the owner opens Codex's default control
    - **Then** the picker's pane opens without the rail or Mode. Picking gpt-5.6-sol at Medium saves Codex's default, and an agent left unset reads "Agent decides".

### Saved surfaces

17. **SC-17: A saved model that's no longer listed**
    - **Given** the "Nightly dependency bump" automation saved Codex on gpt-5.4 at High, and Codex no longer lists gpt-5.4
    - **When** the owner opens the automation
    - **Then** the trigger still reads "Codex · gpt-5.4 · High". A warning reads "gpt-5.4 isn't listed by Codex anymore. Runs still pass it; pick another model if they fail.", and the pane shows gpt-5.4 checked and marked "no longer listed". The next run passes gpt-5.4.
    - **Data before:** **Automation "Nightly dependency bump"**: Codex, gpt-5.4, High  
      **Codex model list**: gpt-5.6-sol, gpt-5.6, gpt-5.6-mini, gpt-5.5, gpt-5.3-codex
    - **Walkthrough:**
      1. The owner opens the automation
      2. The picker sees gpt-5.4 missing from Codex's list
    - **Data after:** **Automation "Nightly dependency bump"**: ✓ unchanged, Codex, gpt-5.4, High; ✓ warning shown  
      **Next run**: ✓ passes gpt-5.4

18. **SC-18: Quick commands gain model and effort**
    - **Given** a terminal quick command that runs Codex with a prompt
    - **When** the owner edits it
    - **Then** its agent field is the launch picker with no Chat tile. A picked model and effort are saved with the command and used when it runs. On a host that predates this, the fields are dimmed with the update caption.

19. **SC-19: Automations in chat**
    - **Given** an automation's agent field
    - **When** the owner selects the Chat tile, the Claude engine and Opus 5.5
    - **Then** the automation is saved to run as a Quirky chat on Claude, Opus 5.5. Its runs start chats, not terminals.

### Unavailable and degraded

20. **SC-20: No ready agents**
    - **Given** no enabled agent is installed and signed in on this Mac
    - **When** the owner opens the composer picker
    - **Then** the rail lists every agent with a status dot, and the pane for Claude reads "Claude Code isn't installed on this Mac" with an Install Claude Code button and an Agents settings button. Blank Terminal still works.

21. **SC-21: Paired host on an older Quirky**
    - **Given** the workspace is on studio-mini, which runs a Quirky that can't list models or take model and effort at launch
    - **When** the owner opens the picker and picks Claude
    - **Then** the agent is pickable. Model and effort are dimmed under "Update Quirky on studio-mini to pick models here. Claude's own defaults apply." The launch carries only the agent and starts as it does today.

22. **SC-22: The Chat tile can't start a chat**
    - **Given** (a) a terminal-only surface such as a quick command, or (b) a host with no chat engine installed
    - **When** the picker opens
    - **Then** (a) there is no Chat tile, or (b) the Chat tile is disabled with "No chat engine installed here", the Chat provider spec's reason

23. **SC-23: Models are still loading**
    - **Given** Codex's list was last read yesterday and the host is re-listing
    - **When** the owner opens Codex's pane
    - **Then** yesterday's list is pickable at once, with "Refreshing…" in the list header and the refresh icon spinning. A new model appears in the list when the fresh list arrives, without moving the selection.

24. **SC-24: Narrow trigger**
    - **Given** the loop setup sidebar is 200px wide and the pick is Claude, Opus 5.5, Max, Fast
    - **When** the trigger renders
    - **Then** it reads "Claude · Opus 5.5". Fast drops first, then effort, and at 130px only "Claude" remains. Hovering shows the full summary with the mode: "Claude · Opus 5.5 · Max · Fast · Ask".
    - **Screen states:**

      | Trigger width | Reads                          |
      | ------------- | ------------------------------ |
      | 340px         | Claude · Opus 5.5 · Max · Fast |
      | 200px         | Claude · Opus 5.5              |
      | 130px         | Claude                         |

### Phone

25. **SC-25: The phone's launch row**
    - **Given** a phone app that supports the new row, connected to a host that supports it
    - **When** the owner picks Claude in the New tab sheet
    - **Then** a "Model & effort: Opus 5.5 · High" row appears under Claude, and it opens the drawer the chat chip already uses. On an older host, the row shows "Update Quirky on <host> to pick models", and an older phone shows today's list unchanged.

## Screens

The signed-off mock is [mock/mock.html](mock/mock.html), with the inventory in [mock/screens.md](mock/screens.md) and the review record in [mock/review.json](mock/review.json). The mock is the visual target in neutral colors. The build follows `docs/STYLEGUIDE.md` and the graphite tokens.

| Screen                         | State        | Acceptance                                                                                                               |
| ------------------------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------ |
| Launch picker                  | default      | Rail, search, family top list, effort segments with default outline, Fast, Mode, Save as default and Done match the mock |
| Launch picker                  | chat         | Chat tile selected; Engine choice above model and effort, as in the mock                                                 |
| Launch picker                  | search       | Results grouped by agent, non-matching agents dimmed, as in the mock                                                     |
| Launch picker                  | more-models  | Older models expanded in place with the saved Opus 4.8 checked, as in the mock                                           |
| Launch picker                  | carry-notice | Haiku 5.5 at High with the notice under the effort row, as in the mock                                                   |
| Launch picker                  | loading      | Cached list, Refreshing note and spinning refresh, as in the mock                                                        |
| Launch picker                  | no-ready     | Status dots on every tile and the install offer pane, as in the mock                                                     |
| Launch picker                  | old-host     | Agent pickable, model and effort dimmed under the update caption, as in the mock                                         |
| Set as default                 | default      | Right-click menu on a tile and the star on the default agent, as in the mock                                             |
| Closed triggers                | default      | Wide, untouched, narrow, quick command and tooltip triggers read as in the mock                                          |
| Source Control text generation | default      | No Chat tile, Blank Terminal or Mode; Default model row and Custom command tile, as in the mock                          |
| Automation                     | default      | Stale saved model kept, with the warning line, as in the mock                                                            |
| Settings → Agents              | default      | Per-agent default model and effort, "Agent decides" when unset, as in the mock                                           |
| Phone                          | default      | Model & effort row under the picked agent, as in the mock                                                                |
| Phone                          | drawer       | The chat chip's drawer with model list, effort segments and Fast, as in the mock                                         |
| Phone                          | old-host     | Update caption in place of the row, as in the mock                                                                       |

**Open questions from component gaps.** None of these elements has an existing component, so each is a new piece:

- The agent rail and its tiles' status dot.
- The Mode button and its menu in a launch context. The chat `ModeChip` list has to be extracted for reuse here.
- The Chat tile's Engine choice.
- The install or sign-in offer pane.
- The default agent's star on a rail tile.
- The Custom command tile for text tasks.
- The Settings → Agents default model and effort control, including its row layout.
- The phone's Model & effort row.

## Key decisions and why

1. **Rebuild on Quirky's parts, with upstream as the reference.**
   - Lifting upstream's picker drags in 110 to 150 files, about 14K to 19K lines. It also needs two migrations: launch choices and the Source Control recipe layout. And it would leave two rule sets beside the chat chip.
   - Rebuilding reuses about 60% of the logic Quirky already has: the shared picker rules, the host catalog snapshots, and the saved launch override and Source Control shapes.
   - This follows the [chat-engine spec](../2026-12-08-chat-engine-upstream/logic.md)'s rule: lift self-contained modules, rebuild woven ones. Upstream picker fixes port later as behavior, read from their PRs.
2. **Chat is a rail tile, not an Open in switch.** The Chat provider spec decided that an agent row always opens a terminal. A Chat tile gives upstream's "open in chat" without reversing that.
3. **One set of rules with the chat chip.** The model list, effort control, carry-over and mode order are the same everywhere, so the launch picker and the composer can't drift. Fast at the end of the effort row and "· Fast" on the trigger are the owner's deliberate differences.
4. **Default shows what it resolves to.** Research found hidden defaults and silent fallbacks to be the top trust problem with model pickers. Settings → Agents defaults give Default a real value to show.
5. **Picks don't stick unless saved.** A one-off experiment never changes later launches, and Save as default is one click.
6. **Stale saved models are kept and flagged.** Unattended automations keep running, and the owner can see why if a launch fails.
7. **The Default agent cleanup stays in the agent-runtime lane.** The picker reads and writes today's default agent setting, so nothing here waits on it.
8. **The customizable + menu belongs to the app-rail design.** It isn't coupled to the picker upstream either.

**Done when:**

- Every agent chooser uses the launch picker.
- Agent, model and effort can be set in three clicks or fewer and read on the trigger.
- The launch picker and the chat chip share one set of picker rules.

**Hard constraint:** older paired hosts and older phones keep launching agents as they do today.

## Scope and non-goals

**In scope (lane `port-agent-picker`)**

- The launch picker and every surface in [Surfaces](#surfaces).
- A default model and effort per agent in Settings → Agents.
- Model and effort for terminal quick commands.
- Model and effort for Source Control text generation, through the picker.
- Automations in chat, through the Chat tile.
- The phone's Model & effort row.

**Out of scope**

- The customizable + menu icon row, which the app-rail design owns.
- Upstream's v287 Default agent selector cleanup and refusing disabled agents at launch, which the agent-runtime lane owns.
- The chat composer's chips (#753, #754, #756).
- The full picker on the phone.
- Upstream's bots picker, since Quirky has no bots.
- Starred favorites.

## Decisions Locked

**Scope (from the review)**

- The redesign ports onto the v1.4.237 picker Quirky runs.
- The chat chips stay separate.
- The picker is restyled to graphite.
- The gray areas were the standard set, with no adhd.
- Every agent chooser moves to the picker, including Quirky-only ones: workstreams, loops, hand-off, the + menu, dashboard, floating terminal and setup checklist.
- The customizable + menu is owned by the app-rail design.

**Chat or terminal**

- Chat is its own rail tile with Engine, Model and Effort.
- Agent tiles always open a terminal. There is no Open in switch.

**Picker layout and effort control**

- Agent rail plus setup pane.
- Effort is a segmented control from Low to Max, by the chat chip's rule (segments up to five levels, radio rows above that).
- Default sits outside the segments. The level the agent will use is outlined and marked default, or the header reads "Agent decides". Picking a level shows Reset to default.
- Fast is a toggle at the end of the effort row, shown only for models with a fast speed. This was kept after the chat-chip consistency check.
- Search covers every agent's models, and a hit switches the rail.

**Closed trigger**

- The trigger reads Agent · Model · Effort · Fast. The model always shows, resolved when on Default. Effort and Fast show only when picked. "· Fast" stays, kept after the consistency check.
- On narrow surfaces, parts drop from the right, the agent name always stays, and the full summary is in a tooltip.
- Defaults show the resolved value marked as default.
- Right-clicking a rail tile offers Set as default. The default agent is starred and sorts first.

**Model lists while loading or stale**

- The cached or seed list shows at once with a quiet Refreshing note.
- The newest model per family is on top, with the rest behind More models (the chat chip's rule).
- A saved model that's no longer listed is kept and marked, and launches still pass it.
- A refresh button sits in the search box.

**Consistency with the chat chip**

- Effort carries over on a model switch, or drops to the nearest level with a notice. Default stays Default.
- The Mode row sits in the pane footer, with the chat mode chip's list, order and icons. Text-task surfaces hide it.

**No ready agents, old hosts, phone**

- With no ready agents, every agent is listed with its next step and a button for it.
- On an older host, agents stay pickable, and model and effort are dimmed with an update caption.
- The Chat tile is hidden on surfaces that can't chat. Where the host can't, it's disabled with a reason.
- The phone gets a capability-gated Model & effort row. The full phone picker comes later.

**Defaults and scope**

- Settings → Agents gains a default model and effort per agent.
- One-off picks are used once, and "Save as <agent>'s default" writes them to Settings. Saved surfaces keep their own pick.
- The Default agent cleanup stays in the agent-runtime lane.
- Done when: every agent chooser uses the picker; three clicks or fewer, readable on the trigger; one set of rules with the chat chip.
- Older hosts and phones keep working. This is a hard constraint, not a done-when item.

**Approach and review**

- Rebuild on Quirky's parts, with upstream PRs as the behavior reference.
- UX review signed off as Looks right at mock v1, with no pins.

## Industry Insights

- **Effort is shown only where the model supports it, and it is saved per model.** Copilot shows effort only on reasoning models and writes it into the picker label. Zed lists only a model's supported levels. Claude Code saves effort per model. Sources: [VS Code 1.113](https://code.visualstudio.com/updates/v1_113), [Zed agent settings](https://zed.dev/docs/ai/agent-settings), [Claude Code model config](https://code.claude.com/docs/en/model-config).
- **Fast is its own setting, with its cost visible.** Zed stores speed as a separate field. Codex bills Fast at a multiplier. Sources: [Zed agent settings](https://zed.dev/docs/ai/agent-settings), [OpenAI Help: Codex](https://help.openai.com/en/articles/20001275-chatgpt-work-and-codex).
- **One shared picker with search beats stacked dropdowns.** One project's three surfaces each rendered their own selector until it was replaced with one shared, searchable picker. Another issue calls provider, model and effort dropdowns "a config dump". Superconductor filters every agent at once as you type. Sources: [decafclaw #1441](https://github.com/lmorchard/decafclaw/issues/1441), [grouse #52](https://github.com/ccgauvin94/grouse/issues/52), [Superconductor agent picker](https://www.superconductor.com/blog/agent-picker).
- **Small named sets read better as segments than as a slider or dropdown.** The ARIA slider pattern needs `aria-valuetext` for named levels. Sources: [the small dropdown antipattern](https://blog.omgmog.net/post/the-small-dropdown-antipattern/), [APG slider](https://www.w3.org/WAI/ARIA/apg/patterns/slider/).
- **Silent fallbacks and hidden defaults destroy trust.** Users reported pickers that showed one model while another ran, and pickers that reset on every new chat. Sources: [AI UX Playground](https://aiuxplayground.com/pattern/model-selection-ui), [r/ClaudeAI PSA](https://www.reddit.com/r/ClaudeAI/comments/1v1taxh/psa_vs_code_users_with_max_or_teampremium_fable/).
- **Retired models confuse people when they vanish without notice.** Show their status inline. Source: [r/ChatGPT](https://www.reddit.com/r/ChatGPT/comments/1yboh5h/have_older_models_been_hidden_in_the_model_picker/).
- **Long-lived forks keep their custom layer and rebuild plumbing.** Large copy-in lifts become unauditable. Fork code should stay out of upstream's hot files. Sources: [t3code #416](https://github.com/tannerpolley/t3code/issues/416), [webForCore #61](https://github.com/xforcore/webForCore/issues/61), [securo #17](https://github.com/guifrrs/securo/pull/17), [Blockly unforking guide](https://docs.blockly.com/guides/programming/unforking_blockly/).
- **Code comparison: upstream's picker.** At v1.4.299 it is about 110 files in `components/agent` (about 12.7K non-test lines) plus 20 in `shared/agent-launch/picker` (about 2.4K). Upstream replaced its form-picker effort slider with a radio column in #60051, and dropped the Chat/Terminal text from its trigger in #60138. Quirky already has the shared picker rules, host catalog snapshots, launch overrides and Source Control model stores the rebuild uses.

## Deferred Ideas

- [tech-spec] How catalog data feeds the shared picker rules before a session exists. This is the adapter from host model options to the rules' input.
- [tech-spec] How Fast, service tier and permission mode map to each agent's option ids at launch.
- [tech-spec] The capability names for the Settings → Agents defaults, the quick-command fields and the phone row, and what each older-host path sends.
- [tech-spec] Whether the host model catalog cache is kept across restarts, so the "last known list" survives a relaunch.
- [tech-spec] Which dashboard, floating terminal and setup checklist launches can start a chat, which decides whether they show the Chat tile.
- A full picker on the phone, beyond the Model & effort row.
- Starred model-and-effort favorites, as in Superconductor.

## Glossary

- **Launch picker:** the popover this spec defines.
- **Chat chip:** the chat composer's model chip and mode chip.
- **Shared picker rules:** the model list, effort, carry-over and mode rules both use.
- **Default:** the agent's Settings → Agents value, or "Agent decides" when none is set.
- **Saved surface:** a surface that stores its pick with itself.
- **One-off surface:** a surface that uses its pick once.
- **Older host:** a paired host running a Quirky without the capabilities this lane adds.
