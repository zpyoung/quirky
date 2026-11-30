# Native chat picker redesign: logic spec

## Status & amendments

**Status:** Approved. Tech spec: authored at SDD preflight ([tech.md](tech.md)), gate fired on the desktop / mobile / shared boundary.

**Amendments:** none yet.

## What changes and why

The native chat composer has one settings chip today. It opens a single scrolling popover with a Plan switch, every model as a radio row, then effort, then permission mode, then agent extras. With Claude's eleven models, effort and mode sit below the fold, and the plain radio rows read as unfinished.

This redesign splits that chip in two so effort is one click under the models and the permission mode is always visible. It applies to the desktop and mobile native chat composers, including terminal-backed chats that use the same composer.

## Conceptual model

The composer toolbar carries two pickers:

- **Model chip** (`Opus 5.5 · High`) opens the model popover: the model list, effort, then agent extras (Fast mode, service tier, thinking). Terminal-backed chats also get the agent's command rows at the end.
- **Mode chip** (`✋ Ask`) opens the mode popover, listing the agent's permission modes from least to most access: Plan, Ask, Accept edits, Auto, Full access. Plan stops being a separate switch.

Both pickers read one set of picker rules shared by desktop and mobile. The rules decide which models make the top list, how effort carries across a model switch, which modes appear and in what order, and what each chip says. Desktop renders them as popovers. Mobile renders them as pills that open the bottom drawer.

Every option still comes from the agent's reported settings. The rules only arrange and label them, so an agent with fewer modes or no effort shows less. A chip is hidden when its picker would be empty.

## Data flow

The agent reports its settings: models, effort levels, modes and extras, each with a current value, whether it can change now, and whether the value is confirmed. That report doesn't change.

The shared picker rules turn the report into what the pickers show: the top model list and the More group, the effort levels for the current model, the mode list in order, and the two chip labels. Desktop and mobile each render that result in their own components.

A pick goes back as an ordinary settings write, as today. A model switch that carries effort is two writes in a row: the model, then the carried or nearest effort. The pickers always show the agent's next report, so if the host refuses the effort write, the popover shows the effort the agent actually has and the notice says so. The carried effort is also saved as that model's remembered effort, so the next chat on that model starts where you left off.

Nothing changes on the host or in saved settings, so a newer client works against an older host and the reverse.

## Behavior & scenarios

### Model list

1. **SC-1: The top list shows the newest model per family**
   - **Given** Claude reports eleven models and the session runs Opus 5.5
   - **When** the user opens the model chip
   - **Then** the top list shows the first model of each family in the agent's order, and the rest sit behind a "More models (n)" row
   - **Data before:** **Model report**: Opus 5.5, Fable 5.2, Sonnet 5.5, Haiku 5.5, Fable 5.1, Haiku 4.5, Sonnet 5, Opus 5, Fable 5, Opus 4.8, Opus 4.7
   - **Walkthrough:**
     1. The user clicks the model chip
     2. The picker takes the first model of each family: Opus 5.5, Fable 5.2, Sonnet 5.5, Haiku 5.5
   - **Data after:** **Model popover**: ✓ top list Opus 5.5 (checked), Fable 5.2, Sonnet 5.5, Haiku 5.5; ✓ "More models (7)"

2. **SC-2: An older running model joins the top list**
   - **Given** the session runs Opus 4.8
   - **When** the user opens the model chip
   - **Then** Opus 4.8 appears checked at the end of the top list, and More models counts one fewer
   - **Data after:** **Model popover**: ✓ top list Opus 5.5, Fable 5.2, Sonnet 5.5, Haiku 5.5, Opus 4.8 (checked); ✓ "More models (6)"

3. **SC-3: More models expands in place**
   - **Given** the model popover is open with "More models (7)"
   - **When** the user clicks the row
   - **Then** the older models unfold below it inside the same popover, which scrolls, and the row becomes "Fewer models"

4. **SC-4: Short or ungroupable lists show everything**
   - **Given** an agent reports six or fewer models, or model names that don't group into families
   - **When** the user opens the model chip
   - **Then** every model shows and there is no More models row

5. **SC-5: Model descriptions are tooltips**
   - **Given** the agent sends a description for a model
   - **When** the user hovers or focuses that row
   - **Then** the description shows as a tooltip, and the row stays one line

### Effort

6. **SC-6: Effort is a segmented control**
   - **Given** the current model offers five or fewer effort levels
   - **When** the model popover is open
   - **Then** effort shows as one segmented row with short labels (Low, Med, High, XHigh, Max) and full names in tooltips; with more than five levels it shows as radio rows instead

7. **SC-7: Effort carries over to a model that has it**
   - **Given** the session runs Opus 5.5 at High, and Sonnet 5.5 last ran at Low
   - **When** the user picks Sonnet 5.5
   - **Then** effort stays High, no notice shows, and High becomes Sonnet 5.5's remembered effort
   - **Data before:** **Session**: Opus 5.5, effort High; **Sonnet 5.5 remembered effort**: Low
   - **Walkthrough:**
     1. The user picks Sonnet 5.5
     2. The client writes model Sonnet 5.5, then effort High
   - **Data after:** **Session**: ✓ Sonnet 5.5, effort High; **Sonnet 5.5 remembered effort**: ✓ High; notice ✗ none

8. **SC-8: Effort drops to the nearest level, with a notice**
   - **Given** the session runs Opus 5.5 at Max, and Haiku 5.5 tops out at High
   - **When** the user picks Haiku 5.5
   - **Then** effort becomes the highest level the new model has that isn't above the old one (or its lowest level if all are above), here High, and the popover shows "Effort is High for Haiku 5.5" under the effort control
   - **Data before:** **Session**: Opus 5.5, effort Max; **Haiku 5.5 levels**: Low, Medium, High
   - **Walkthrough:**
     1. The user picks Haiku 5.5
     2. Max isn't offered, so the nearest level is High
     3. The client writes model Haiku 5.5, then effort High
   - **Data after:** **Session**: ✓ Haiku 5.5, effort High; notice ✓ "Effort is High for Haiku 5.5"

9. **SC-9: The notice clears**
   - **Given** the carry-over notice is showing
   - **When** the user picks an effort or closes the popover
   - **Then** the notice disappears

10. **SC-10: A refused effort write is shown truthfully**
    - **Given** the user switches models and the host accepts the model but refuses the effort write
    - **When** the agent's next report arrives
    - **Then** the effort control shows the effort the agent reports, and the notice names that effort
    - **Data before:** **Session**: Opus 5.5, effort Max
    - **Walkthrough:**
      1. The user picks Sonnet 5.5
      2. The client writes model Sonnet 5.5 ✓ accepted, then effort Max ✗ refused
      3. The agent reports Sonnet 5.5 at Medium*
    - **Data after:** **Session**: ✓ Sonnet 5.5, effort Medium*; notice ✓ "Effort is Medium for Sonnet 5.5"

### Extras and terminal-backed chats

11. **SC-11: Extras sit under effort**
    - **Given** the agent offers Fast mode, a service tier or a thinking toggle
    - **When** the model popover is open
    - **Then** those controls show under effort, and only for agents that offer them; the chip label doesn't change when they're on

12. **SC-12: Terminal-backed chats show command rows**
    - **Given** a terminal-backed chat whose agent exposes picker-only commands
    - **When** the model popover is open
    - **Then** those commands show as rows at the end of the popover, and picking one runs it in the agent's terminal

### Mode

13. **SC-13: The mode popover lists modes least to most access**
    - **Given** Claude offers Plan, Ask, Accept edits, Auto and Full access
    - **When** the user opens the mode chip
    - **Then** the rows show icon and name in that order, with descriptions in tooltips; Full access uses the warning color; picking a mode applies it and closes the popover

14. **SC-14: Agents with fewer modes show fewer rows**
    - **Given** Codex offers Ask, Auto and Full access
    - **When** the user opens the mode chip
    - **Then** only those three rows show, and Plan appears only for agents that support it

15. **SC-15: Full access tints the chip**
    - **Given** any mode is selected
    - **When** the toolbar renders
    - **Then** the mode chip is neutral for every mode except Full access, which uses the warning tint

16. **SC-16: Shift+Tab cycles modes but never into Full access**
    - **Given** the session is in Auto
    - **When** the user presses Shift+Tab in the message box
    - **Then** the mode moves to Plan, the next mode in the cycle Plan, Ask, Accept edits, Auto; Full access is never reached by Shift+Tab
    - **Data before:** **Session**: mode Auto
    - **Walkthrough:**
      1. The user presses Shift+Tab
      2. The cycle skips Full access and wraps to Plan
    - **Data after:** **Session**: ✓ mode Plan; mode chip ✓ "▤ Plan", neutral

### States

17. **SC-17: A locked setting shows why**
    - **Given** the session hasn't started, so effort can't change yet
    - **When** the model popover is open
    - **Then** the effort control is dimmed with the caption "Available once the session starts" under it
    - **Screen states:**

      | Reason          | Caption                             |
      | --------------- | ----------------------------------- |
      | Not started yet | "Available once the session starts" |
      | Fixed at launch | "Set when the session starts"       |
      | Any other       | "Not available right now"           |

18. **SC-18: An unconfirmed value is captioned in the popover only**
    - **Given** effort was sent to a terminal-backed agent and hasn't been read back
    - **When** the toolbar renders and the user opens the model popover
    - **Then** the chip shows the sent value with no marker, and the popover shows "Sent, not confirmed" under the effort control

### Toolbar and commands

19. **SC-19: Narrow composer**
    - **Given** the composer is too narrow for both chips at full width
    - **When** the toolbar renders
    - **Then** the mode chip drops to its icon first, then the model name truncates; full names stay in tooltips

20. **SC-20: Bare commands open a chip**
    - **Given** the composer is idle
    - **When** the user sends `/model`, `/effort` or `/mode` with no argument
    - **Then** the matching chip opens with focus on the current value; `/model` and `/effort` open the model chip, `/mode` opens the mode chip

21. **SC-21: Commands with an argument apply it**
    - **Given** the session runs Opus 5.5 at High in Ask
    - **When** the user sends `/effort max`, `/mode plan` or `/model sonnet`
    - **Then** (a) a matching value is applied without opening a chip, with the same carry-over rules as a click, and a family name such as `sonnet` picks that family's top-list model; (b) an argument that matches nothing opens the matching chip with a notice such as "No effort called 'ultra' for Opus 5.5"

22. **SC-22: Keyboard**
    - **Given** a picker is open
    - **When** the user uses the keyboard
    - **Then** arrow keys move within the model list, effort control and mode list; Tab moves between them; Escape closes the picker and returns focus to its chip

### Mobile

23. **SC-23: Mobile matches the split**
    - **Given** a native chat on the phone
    - **When** the composer renders
    - **Then** it shows a model and effort pill and a mode pill; each opens the bottom drawer with the same lists, rules, captions and notice as desktop

## Screens

The signed-off mock is [mock/mock.html](mock/mock.html), with the inventory in [mock/screens.md](mock/screens.md).

| Screen           | State          | Acceptance                                                              |
| ---------------- | -------------- | ----------------------------------------------------------------------- |
| Composer toolbar | default        | Model chip and mode chip match the mock                                 |
| Composer toolbar | narrow         | Mode chip icon-only, model name truncates, as in the mock               |
| Composer toolbar | full-access    | Mode chip in warning tint, as in the mock                               |
| Composer toolbar | plan           | Plan shows as a neutral mode chip, as in the mock                       |
| Model popover    | default        | Top list, More models row, effort and Fast mode match the mock          |
| Model popover    | more-expanded  | Older models unfold in place, as in the mock                            |
| Model popover    | older-promoted | Opus 4.8 joins the top list, as in the mock                             |
| Model popover    | switch-notice  | Notice under effort, as in the mock                                     |
| Model popover    | locked         | Dimmed effort with caption, as in the mock                              |
| Model popover    | unconfirmed    | "Sent, not confirmed" caption, as in the mock                           |
| Model popover    | terminal-chat  | Command rows at the end, as in the mock                                 |
| Mode popover     | default        | Five modes, icon and name, Full access in warning color, as in the mock |
| Mode popover     | codex          | Three modes, as in the mock                                             |
| Mode popover     | locked         | Dimmed rows with caption, as in the mock                                |
| Mobile           | default        | Two pills, as in the mock                                               |
| Mobile           | model-drawer   | Drawer with models, effort segments and Fast mode, as in the mock       |
| Mobile           | mode-drawer    | Drawer with five modes, as in the mock                                  |

**Open questions from component gaps.** None of these has an existing component, so each is a small new piece:

- The effort notice line in the model popover.
- The locked and unconfirmed captions.
- The warning style for the Full access row.
- Mobile's mode pill.

## Key decisions

- **Two chips instead of one popover.** Effort and mode were buried under the model list. A separate mode chip makes the permission mode visible and one click away, and puts effort directly under the models.
- **Picker rules on the client, shared by desktop and mobile.** Both platforms behave the same, and nothing changes on the host, so mixed client and host versions keep working.
- **Effort follows you across models.** Silent effort changes after a model switch are the most common complaint about other pickers, so the change is either avoided or announced.
- **Plan is a mode.** One concept instead of a switch plus a mode list, matching how Claude Code shows it.
- **Shift+Tab never reaches Full access.** A stray keypress shouldn't grant full access, so the cycle keeps today's skip.
- **No favorites or search.** The latest-per-family list keeps Claude's popover short without setup, and agents with long lists still get everything behind More models.

**Done when:** effort or mode changes in two clicks or fewer; model, effort and mode are readable in the toolbar without opening anything (except when narrow); Claude's model popover fits without scrolling; and every control works by keyboard.

## Scope & non-goals

**In scope**

- The desktop native chat composer: both chips and both popovers.
- The mobile native chat composer: the same split as pills, in the bottom drawer.
- Terminal-backed chats using the same composer.
- `/model`, `/effort` and `/mode`, with and without an argument.
- Effort carry-over on model switch, with the notice.

**Out of scope**

- Starred favorites and model search.
- New keyboard shortcuts. Shift+Tab stays the only one.
- Default model, effort and mode on the Settings page.
- Any host or saved-settings format change.

## Decisions Locked

**Scope**

- Problems to solve: effort and mode are buried; the picker looks unfinished.
- Gray areas: standard set, no adhd.
- Out of scope: favorites and search, new shortcuts, Settings page defaults. Terminal-backed chats stay in scope.
- Done when: two clicks or fewer for effort or mode; full setup readable in the toolbar; Claude's popover fits without scrolling; fully keyboard usable.

**Layout style**

- Two chips: model and effort, and permission mode.
- Plan is one of the permission modes. Shift+Tab cycles Plan, Ask, Accept edits and Auto, and still skips Full access.
- Agent extras sit in the model popover under effort.
- Narrow composer: the mode chip goes icon-only, then the model name truncates.

**Model list density**

- Newest model per family on top, the rest behind More models.
- More models expands in place.
- Model descriptions are tooltips.
- An older running model is promoted into the top list.

**Effort and mode controls**

- Effort is a segmented control with short labels and full names in tooltips.
- Mode rows show icon and name, with descriptions in tooltips.
- Only Full access tints the mode chip.
- Bare commands open the chip; commands with an argument apply it.

**Unavailable and unconfirmed states**

- A locked setting is dimmed with its reason as a caption.
- An unconfirmed value gets a caption in the popover only; the chip stays clean.
- Effort carries across models, dropping to the nearest supported level with a notice.
- Mobile gets the same split.

**Approach and review**

- Approach: shared picker rules on the client, one PR covering desktop and mobile, no host change.
- UX review: signed off at mock v1, no pins.

## Industry Insights

- Most AI chat apps put effort inside the model picker and filter it to what each model supports. Permission mode gets its own control near the composer. Sources: [Claude help](https://support.claude.com/en/articles/8664678-change-the-model-effort-and-thinking-settings), [Claude Code desktop](https://code.claude.com/docs/en/desktop), [Copilot in VS Code](https://github.blog/changelog/2026-04-08-github-copilot-in-visual-studio-code-march-releases/).
- Long model lists are usually handled with favorites and grouping by family. Sources: [Zed agent panel](https://zed.dev/docs/ai/agent-panel), [Devin Desktop models](https://docs.devin.ai/desktop/models), [T3 Chat feedback](https://feedback.t3.chat/p/better-model-picker).
- The loudest complaint is effort silently changing after a model switch or restart. Sources: [copilot-cli#2823](https://github.com/github/copilot-cli/issues/2823), [Cursor forum 158558](https://forum.cursor.com/t/cursor-disregarding-model-effort-thinking-settings-after-restart/158558).
- Hiding the running model behind a submenu or a cut-off chip drew strong pushback. Source: [Cursor forum 167298](https://forum.cursor.com/t/model-selector-in-chat-is-worse-with-new-update/167298).
- For keyboard behavior, WAI-ARIA has Escape close and return focus to the trigger, and radio items uncheck their siblings. Source: [APG menu pattern](https://www.w3.org/WAI/ARIA/apg/patterns/menu/).

Community reports are unverified, and the ChatGPT and Codex details came from secondary sources. The approach comparison reused this research instead of running new searches.

## Deferred Ideas

- Starred favorites and model search, for agents that report dozens of models.
- `[tech-spec]` How the client recognizes a model family from the agent's model names, and what counts as "ungroupable".
- `[tech-spec]` Where the shared picker rules live so both the desktop renderer and the mobile app can import them.

## Glossary

- **Model chip / Mode chip**: the two toolbar buttons that open the pickers.
- **Top list**: the visible part of the model list, which is the newest model per family plus the running model.
- **Family**: models that share a name before the version, such as Opus, Fable, Sonnet and Haiku.
- **Carry-over**: keeping the current effort when switching models, dropping to the nearest level the new model has.
- **Locked**: a setting the session can't change right now.
- **Unconfirmed**: a value sent to a terminal-backed agent that hasn't been read back.
- **Terminal-backed chat**: a native chat whose agent runs in a terminal and is driven by typed commands rather than the structured protocol.
