# Native chat unified skills (QRK-53)

This spec covers making a native chat's skills the same whichever engine runs it: one skill library, one `/` menu, and one way to see that a skill ran. It's written for the owner, who signs it off, and for the agents that build it. It builds on [switching a chat's harness](../2026-11-30-switch-chat-harness/logic.md), which listed skills as a non-goal, and on the Quirky skill delivery that [native brainstorm](../2026-11-30-native-brainstorm/logic.md) rides on.

## What changes for the owner

Today a skill works only in the engine whose folders it sits in. A skill in `~/.claude/skills` never shows up in a Codex chat, a harness switch leaves the old engine's skills behind, and pi chats don't get Quirky's own chat-visuals and brainstorm skills. The desktop composer also sends a picked Codex skill as plain `/name` text, so it never runs as a skill.

After this change every native chat, on desktop and phone, lists the same skills: everything in each engine's home folder, enabled Claude and Codex plugin skills, the workspace's own skills, and Quirky's skills. Typing `/` works the same in every engine, and Quirky sends each engine its own form. A "Used skill" row shows in the transcript whenever a skill runs. Each skill gets a "Share with other engines" switch on the Skills page.

## Conceptual model

1. **Shared skill.** A SKILL.md folder Quirky finds in one of four places:
   - an engine's home folder: `~/.claude/skills`, `~/.agents/skills`, `~/.codex/skills`, `~/.pi/agent/skills`, `~/.config/opencode/skills`, `~/.grok/skills` and the other homes the Skills page already scans
   - an enabled Claude or Codex plugin
   - the chat's workspace: `.claude/skills`, `.agents/skills` or `.opencode/skills`, in a git worktree or a plain folder
   - Quirky's own bundle

   A symlinked folder or a byte-identical copy counts as one skill. A plugin skill is named `plugin:name` in every engine, and any other skill uses its folder name.

2. **Inventory.** Every shared skill found on one host for one workspace, with its source tag (Personal, Project, the plugin's name, or Quirky), its path, its description and its share switch.
3. **Engine view.** How the inventory looks to one engine. Each skill is in exactly one state:
   - _native_: the engine loads it from its own folders, and on a name clash the engine's own copy wins
   - _delivered_: Quirky hands it to the engine when the engine starts
   - _pick-to-use_: the engine has no way to take extra skills, so the skill runs only when the owner picks it
   - _not shared_: its share switch is off and the engine doesn't load it on its own, so the engine never sees it
4. **Launch snapshot.** What a chat's engine received at its last start. The menu compares it with the current inventory to show what applies on the next start.

## How data flows

**Engine start.** When a native chat's engine starts (a new chat, a resume, or a harness switch), the host that runs the agent builds the inventory for the chat's workspace. It then works out the engine's view: duplicates collapse, the engine's own copy wins any clash, and skills whose share switch is off drop out.

**Handover.** The host hands the delivered skills to the engine through the channel that engine has: Claude's plugin option, Codex's extra skill roots, opencode's skill paths, the Grok and OMP plugin dir, or pi's `--skill`. Quirky's own skills travel the same way, so pi now gets them too. An engine with no channel, or a CLI older than its channel's version gate, gets nothing at launch, and its shared skills become pick-to-use. The engine's own folders are never written.

**Catalog.** The host publishes the chat's unified catalog over the existing commands channel to desktop and phone: the engine's commands, then every skill in the view with its source tag, a clash marker, a pick-to-use marker, and a pending note when the inventory has moved on from the launch snapshot. A chat at rest gets the same catalog from the at-rest path.

**Send.** The owner picks a skill with `/`. On send the host turns the pick into the engine's own form: `/name` for Claude, a skill item for Codex, `/skill:name` for pi, `/name` for ACP agents. On a pick-to-use engine the host adds a pointer to the SKILL.md that only the agent sees. The journal keeps exactly what the owner typed.

**Skill use.** Whenever a skill runs, the host records one engine-neutral "skill used" entry. The skill may be one the owner picked or one the agent chose. Claude reports an agent-chosen skill directly; on Codex, pi and the ACP agents the host recognizes the agent reading a SKILL.md from the chat's inventory. Clients draw the entry as the Used skill row. Opening the row reads the SKILL.md from the host.

**Remote and mixed versions.** Everything above runs on the host that runs the agent, so a remote chat gets that host's skills. The new catalog fields are additive: an older client shows the rows without tags, and a client talking to an older host keeps today's menu.

## Key decisions and why

1. **Skills are handed over at launch, and engine folders are never written.** The CLIs the owner runs outside Quirky behave exactly as before, and there are no links to clean up when a skill goes away.
2. **Each engine gets only the skills it doesn't already load.** Double listings confuse the menu and the agent, and every listed skill costs part of a fixed budget: about 1% of context on Claude and 2% on Codex, with descriptions dropped first once it's full.
3. **On a name clash, the engine's own copy wins.** Nothing that works today changes. The cost is that after a harness switch the same name can run a different skill, so the menu marks every clash.
4. **One `/` everywhere, translated by the host.** It works the same after a harness switch, and it fixes Codex picks being sent as plain text.
5. **A pick-to-use pointer on engines with no channel.** Those engines stay usable without carrying a skill index in every prompt. The cost is that the agent never picks a shared skill on its own there.
6. **Changes apply at the next engine start.** That's when every engine reads its skills. A live reload would work on Codex only.
7. **The share switch only stops sharing.** Quirky doesn't touch native folders, so an engine that loads a skill natively keeps loading it, and the Skills page says so.
8. **Remote chats use the host's skills.** This matches how Quirky's own skills already resolve, and it avoids copying files between machines.

## Behavior and scenarios

### Library

1. **SC-1: A Claude skill works in a Codex chat**
   - **Given** a personal skill `pdf` in `~/.claude/skills` and a Codex chat on the same host
   - **When** the owner types `/pd` and picks `/pdf`, then sends "merge these two invoices"
   - **Then** the menu shows `/pdf` tagged Personal; ✓ Codex receives a real skill item for `pdf` with the text; ✓ a Used skill row for `pdf` appears; the owner's bubble shows `/pdf merge these two invoices`
   - **Data before:** **pdf skill**: in `~/.claude/skills`; **Codex chat**: view has `pdf` as delivered
   - **Walkthrough:**
     1. The owner picks `/pdf` from the menu; the composer shows the `/pdf` pill
     2. The owner sends; the host turns the pill into a Codex skill item for `pdf` plus the text "merge these two invoices"
     3. Codex runs the skill; the host records a skill-used entry for `pdf`
   - **Data after:** **Journal**: ✓ owner message `/pdf merge these two invoices`; ✓ skill-used entry `pdf`, Personal

2. **SC-2: Plugin skills travel with their plugin name**
   - **Given** the Claude plugin `quirk` is enabled and provides `brainstorming`; a pi chat on the same host
   - **When** the owner types `/` in the pi chat
   - **Then** ✓ the menu lists `/quirk:brainstorming` tagged quirk; picking it sends pi `/skill:quirk:brainstorming`*

3. **SC-3: Disabled plugins drop out**
   - **Given** the Claude plugin `quirk` is disabled, and a Codex chat started while it was enabled
   - **When** the Codex chat's engine next starts
   - **Then** ✗ `quirk:*` skills are no longer delivered or listed; until that start, the menu shows the pending note naming them as removed

4. **SC-4: Workspace skills stay with their workspace**
   - **Given** a plain folder workspace (no git) with `.agents/skills/release`, and a second workspace without it
   - **When** the owner opens an opencode chat on each workspace
   - **Then** ✓ the chat on the folder workspace lists `/release` tagged Project; ✗ the chat on the other workspace doesn't list it

5. **SC-5: Pi gets Quirky's own skills**
   - **Given** chat visuals are on and the owner starts a pi chat
   - **When** the pi engine starts
   - **Then** ✓ `quirky-chat-visuals` and `quirky-brainstorm` are delivered and listed tagged Quirky; ✓ the chat gets its scratch folder like other engines

### Duplicates and clashes

6. **SC-6: A symlinked skill shows once**
   - **Given** `~/.claude/skills/pdf` is a symlink to `~/.agents/skills/pdf`
   - **When** the owner opens the menu in any engine
   - **Then** ✓ one `/pdf` row; no clash marker

7. **SC-7: Two different skills with one name**
   - **Given** `~/.claude/skills/review` and `~/.agents/skills/review` have different contents
   - **When** the owner picks `/review` in a Claude chat, and later in a Codex chat
   - **Then** (a) ✓ the Claude chat runs the `~/.claude` copy; (b) ✓ the Codex chat runs the `~/.agents` copy; both menus show the clash marker "2 copies · this engine's runs" with both paths on hover
   - **Data before:** **review (Claude copy)**: `~/.claude/skills/review`; **review (agents copy)**: `~/.agents/skills/review`, different SKILL.md
   - **Data after:** **Claude chat view**: ✓ review native from `~/.claude`; **Codex chat view**: ✓ review native from `~/.agents`; neither engine is handed the other copy

### Delivery limits

8. **SC-8: Pick-to-use on an engine with no channel**
   - **Given** an Antigravity chat and the shared skill `pdf`
   - **When** the owner opens the menu, picks `/pdf` and sends "merge these"
   - **Then** the menu shows the pick-to-use note and marks `/pdf` "pick to use"; ✓ the agent receives the text plus a pointer to `pdf`'s SKILL.md; ✓ the owner's bubble shows only `/pdf merge these`; ✓ a Used skill row appears
   - **Data before:** **Antigravity chat**: view has `pdf` as pick-to-use
   - **Walkthrough:**
     1. The owner sends `/pdf merge these`
     2. The host sends the agent "merge these" plus an instruction to read and follow `pdf`'s SKILL.md path
     3. The host records a skill-used entry for `pdf`
   - **Data after:** **Journal**: ✓ owner message `/pdf merge these`; ✓ skill-used entry `pdf`; ✗ the pointer text is not in the owner's message

9. **SC-9: A CLI below its version gate**
   - **Given** a Claude CLI too old for the plugin option
   - **When** a Claude chat starts
   - **Then** skills Claude loads natively stay native; every other shared skill is pick-to-use, with the pick-to-use note naming the version as the reason

10. **SC-10: Agent-chosen skill**
    - **Given** a Codex chat whose agent decides on its own to use the delivered skill `pdf`
    - **When** the agent reads `pdf`'s SKILL.md, through a shell command or a read tool naming that exact path
    - **Then** ✓ a Used skill row for `pdf` appears, marked as the agent's choice; the same holds on pi and the ACP agents, and on Claude, which reports the skill directly; ✗ reading a file that isn't a SKILL.md in the chat's inventory adds no row
    - **Data before:** **Codex chat**: view has `pdf` delivered, SKILL.md at `~/.agents/skills/pdf/SKILL.md`
    - **Walkthrough:**
      1. The agent runs `cat ~/.agents/skills/pdf/SKILL.md`
      2. The host sees the command names a SKILL.md path in the chat's inventory
      3. The host records a skill-used entry for `pdf`, origin agent
    - **Data after:** **Journal**: ✓ skill-used entry `pdf`, Personal, agent's choice

### Switches, freshness and remote

11. **SC-11: Turning sharing off**
    - **Given** `pdf` lives in `~/.claude/skills`; a running Codex chat and a running Claude chat both list it
    - **When** the owner turns off "Share with other engines" for `pdf`
    - **Then** ✓ the Skills page says Claude chats keep loading it; ✓ the Codex chat's menu shows the pending note; ✗ after the Codex engine's next start `pdf` is gone from it; ✓ the Claude chat keeps `pdf` as native

12. **SC-12: A new skill appears at the next start**
    - **Given** a running Codex chat, and the owner adds `~/.agents/skills/deploy-check`
    - **When** the owner opens the menu, then the chat switches harness to pi
    - **Then** before the switch, the pending note names `deploy-check` as added; ✓ pi starts with it delivered and listed

13. **SC-13: Harness switch keeps the skills**
    - **Given** a Claude chat that used `quirk:brainstorming`
    - **When** the owner switches the chat to Codex and sends the next message
    - **Then** ✓ Codex starts with `quirk:brainstorming` delivered; the menu lists the same skills it did on Claude, apart from clash winners

14. **SC-14: A remote chat uses the remote host's skills**
    - **Given** a chat on a remote host whose `~/.agents/skills` holds `ops-runbook`, and the owner's laptop holds `pdf`
    - **When** the owner opens the menu
    - **Then** ✓ `/ops-runbook` is listed; ✗ `/pdf` is not

### Phone and older versions

15. **SC-15: The phone matches desktop**
    - **Given** a Codex chat open on the phone
    - **When** the owner picks `/quirk:brainstorming` from the phone's menu and sends
    - **Then** ✓ the phone shows the same rows and tags as desktop; ✓ Codex receives a skill item, not `$quirk:brainstorming` text; ✓ the Used skill row appears on the phone

16. **SC-16: An older client or host**
    - **Given** (a) an older phone talking to a new host; (b) a new desktop talking to an older host
    - **When** the owner opens the menu
    - **Then** (a) ✓ the older phone lists the rows without tags or markers and sends picks as it does today; (b) ✓ the desktop shows today's menu with no tags or pending note

## Screens

The signed-off mock is [mock/mock.html](mock/mock.html), with the inventory in [mock/screens.md](mock/screens.md). It is the visual target. Execution rebuilds it in the project's stack.

Acceptance, one item per screen and state:

- Composer skill menu, default (Codex chat): matches mock
- Composer skill menu, clash: matches mock
- Composer skill menu, fallback (engine without skill loading): matches mock
- Composer skill menu, pending: matches mock
- Transcript, picked: matches mock
- Transcript, agent-picked: matches mock
- Skills page sharing switch, default: matches mock
- Skills page sharing switch, off: matches mock
- Phone composer menu, default: matches mock
- Phone transcript, default: matches mock

Open questions from the inventory's gaps, which have no repo component today:

- Clash note, pick-to-use note and pending note in the composer menu: a new menu footer or header note.
- Used skill row, on desktop and on the phone.
- Sharing hint and off hint on the Skills page.

## Scope and non-goals

In scope:

- Native chats on desktop and phone, for every engine: Claude, Codex, pi, and the ACP agents (opencode, Grok, OMP, Antigravity).
- Quirky's own skills reaching pi.
- The unified `/` menu with source tags, clash and pick-to-use markers, and the pending note.
- Send-side translation for every engine, and the engine-neutral Used skill row.
- A per-skill "Share with other engines" switch on the Skills page, on by default.
- Mixed-version compatibility, with older clients and hosts falling back to today's behavior.

Non-goals:

- Agents running in a Quirky terminal tab, which keep their native skills.
- Writing, linking or deleting anything in an engine's folders.
- Translating Claude-only skill syntax (`$ARGUMENTS`, `${CLAUDE_SKILL_DIR}`, `` !`cmd` ``) for other engines. A skill that relies on it may half-work elsewhere.
- Sharing plugin hooks, agents, commands or MCP servers. Only skills travel.
- Syncing the owner's laptop skills to a remote host.
- Live skill reloads in a running chat.
- A skill index injected into prompts on pick-to-use engines.
- Installing or authoring skills, which stay with the Skills page's existing flows.

## Glossary

- **Engine:** the agent harness a native chat runs on (Claude, Codex, pi, or an ACP agent).
- **Shared skill:** a SKILL.md folder from an engine home, an enabled plugin, the workspace, or Quirky.
- **Inventory:** all shared skills for one host and workspace.
- **Engine view:** each skill's state for one engine: native, delivered, pick-to-use or not shared.
- **Pick-to-use:** a skill the engine can't load, which runs only when the owner picks it, through a pointer.
- **Launch snapshot:** what an engine received at its last start.
- **Used skill row:** the transcript row that records a skill ran.

## Decisions Locked

**Scope**

- Unified means one library and one picker.
- Gray areas: standard set, no adhd.

**Which skills are shared**

- Personal: every engine's home folder.
- Plugins: enabled Claude plugin skills, keeping `plugin:name`.
- Plugins: enabled Codex plugin skills, by the same rule.
- Project: workspace skills reach every engine, in chats on that workspace only.
- Control: on by default, with a per-skill switch.

**Duplicates and name clashes**

- Duplicates: the same folder or an identical SKILL.md shows once.
- Name clash: the engine's own copy wins, and the menu marks it.
- Plugin names: `plugin:name` everywhere.

**Where skills land**

- Delivery: handed over when the chat's engine starts, with engine folders never written.
- Engines that can't take skills: skills become pick-to-use, and a pick injects a pointer to the skill.
- Reach: native chats only.
- Remote: the host running the agent.

**Picker and transcript**

- Syntax: `/` everywhere, translated by the host.
- Menu: commands, then skills, with source tags.
- Transcript: one Used skill row in every engine.
- Pointer: the owner's bubble shows only what they typed.

**Remaining**

- Mobile: ships in the same release.
- Freshness: changes apply at the next engine start.
- Off switch: stops sharing only.

**Approach and review**

- Approach: a curated bundle per launch.
- UX review: signed off at v1.

## Industry Insights

- **The shared format is SKILL.md.** Most engines read `~/.agents/skills`: Codex, opencode, pi, and Gemini through an alias. Claude Code reads only its own folders, so a shared library needs per-skill links or a handover ([agentskills.io spec](https://agentskills.io/specification), [Codex skills](https://learn.chatgpt.com/docs/build-skills), [Claude Code skills](https://code.claude.com/docs/en/skills), [opencode skills](https://opencode.ai/docs/skills), [pi skills](https://github.com/badlogic/pi-mono/blob/HEAD/packages/coding-agent/docs/skills.md)).
- **Each engine has its own handover channel.** Codex `skills/extraRoots/set` follows symlinked skill folders. pi takes a repeatable `--skill <path>`, which still loads under `--no-skills`. A Claude plugin's name comes from its `plugin.json` ([Codex app-server](https://learn.chatgpt.com/docs/app-server), [pi cli.md](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/cli.md), [Claude plugin manifest](https://code.claude.com/docs/en/plugins/manifest-reference)).
- **Duplicates and clashes are the common failure.** Symlinked roots list twice, OpenCode keys skills by path with the later one winning, Codex shows both same-named skills, and pi keeps the first. About one in four installed skills sits beside a similar one ([Orkas](https://orkas.ai/blog/claude-skills-codex-opencode/), [vscode #317940](https://github.com/microsoft/vscode/issues/317940), [arXiv 2610.11647](https://arxiv.org/abs/2610.11647)).
- **Listing budgets are small.** Claude Code gives skill listings about 1% of context and drops the least-used descriptions first, and Codex gives about 2%. Irrelevant skills can mislead the agent ([Claude Code skills](https://code.claude.com/docs/en/skills), [Codex skills](https://learn.chatgpt.com/docs/build-skills), [Red Hat](https://next.redhat.com/2026/07/28/building-skills-for-ai-agents-pitfalls-and-best-practices/)).
- **Claude plugins may refuse links that point outside the plugin.** That is documented only for declared component paths. One project did follow a `skills` symlink ([plugin loading](https://code.claude.com/docs/en/plugins/loading), [PSCat #633](https://github.com/PSCatLabs/pscat/issues/633)).
- **A prompt-level index was rejected as the main path.** One vendor eval found an always-loaded index invoked more reliably (100% against 53%, sample size not given), but it costs context on every turn and is unreplicated ([Vercel](https://vercel.com/blog/agents-md-outperforms-skills-in-our-agent-evals)).
- **Raw folders passed straight through were rejected.** That can't drop duplicates, apply switches or filter plugins, and Claude's `--add-dir` skill loading has an open bug report ([#44224](https://github.com/anthropics/claude-code/issues/44224)).
- **Claude-only syntax stays literal elsewhere.** `$ARGUMENTS`, `${CLAUDE_SKILL_DIR}` and `` !`cmd` `` are not translated by other engines ([Orkas](https://orkas.ai/blog/claude-skills-codex-opencode/)).

## Deferred Ideas

- [tech-spec] Whether Claude plugins follow skill-folder links pointing outside the plugin, or the Claude bundle needs copies.
- [tech-spec] How each engine reports skill use, for agent-chosen skills on pi and the ACP agents.
- [tech-spec] opencode's top-level `skills` key against the deprecated `skills.paths`, and whether `OPENCODE_CONFIG_CONTENT` still applies.
- [tech-spec] Where share switches are stored, and which host owns them in remote setups.
- [tech-spec] Codex `skills/extraRoots/set` replaces the whole list, so Quirky's roots and the shared roots must go in one call.
- [tech-spec] How the inventory build fits the engine start time, given that plugin discovery and the Codex at-rest probe are slow.

## Status & amendments

**Status:** Approved. Tech spec: authored ([tech.md](tech.md)); gate fired on subsystem boundary and file count.

**Amendments:**

- 2026-12-01: SC-10 and the Skill use data flow changed. Codex's protocol reports a skill only when the owner picks it, so agent-chosen skill use on Codex, pi and the ACP agents is now recognized by the agent reading a SKILL.md from the chat's inventory. The owner chose this over showing no row for those engines. A stray row can appear if an agent opens a SKILL.md only to look at it.
