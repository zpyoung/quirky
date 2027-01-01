---
last_released_commit: 98b5867f0bd06ac1ea7b9cd22c43fc8ef15dda73
---

# Changelog

Changes to Quirky, an independent app. The entries below predate Quirky's own versioning: they
come from [`zpyoung/orca`](https://github.com/zpyoung/orca), the personal build Quirky's code grew
out of, and their sync lines refer to the [`stablyai/orca`](https://github.com/stablyai/orca)
releases that build followed.

This file follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). It is maintained by the
`release` skill — see `.claude/skills/release/SKILL.md`.

## [2027.101.0] - 2027-01-01

### Changed

- **Running setup from mobile Tasks shows the task's title and issue reference** while asking for consent, and tells apart approving one version of a script from trusting the whole repository, future hooks included. New Workspace on mobile makes the same distinction.
- **Plugins get worktree branch names by declaring that they use them.** A plugin that declares `agentManifest` version 1 for `quirky.host` receives them. Project Resources already does, so nothing changes for it.
- Contributors now need verified screenshots for UI changes, compared against production patterns and reviewed independently. Storybook has a desktop and phone comparison under Controls → Gallery, changed styles are linted against the design rules, and an advisory audit compares captures weekly.

### Fixed

- **An approval given in Needs You or on your phone reaches the waiting Pi Durable agent right away**, also after the host restarts. Before, it could sit unread until it expired a day later. Two chats asking for the same edit each ask their own question, and an approval that crosses a stop approves nothing.
- **Restoring a candidate no longer overwrites your own later edits.** It takes back only what Pi provably changed and asks about anything else. It also waits for an interrupted restore, and sees unsaved text in chats that run in a subfolder.
- The phone no longer reports every successful candidate restore as interrupted.
- Deleting a chat also releases the file versions its candidates kept in your repository.
- **A late CI correction no longer counts as a new request from you.** Each one came with a fresh allowance, so a failing CI run could keep starting paid turns.
- A Codex loop with a Claude judge and a cost cap no longer pauses after every judgment. Loops and their advisers agree on what counts as a smallest gain.
- Repeating a cancel in a terminal chat can't stop a later turn.
- A chat that a plugin restricts can't be copied to a terminal, where it would run without those limits.
- The avatar starts on Mercury once you connect it after a Claude chat. When Mercury stops the avatar, Quirky says why, offers a restart and shows where to reconnect.
- Avatar's first turn on an OpenAI connection no longer fails with HTTP 400. Saved Chat Completions connections move to the Responses API.
- **Pi Durable chats:** tasks still running at a restart are no longer marked as failed. Answers find their traces, a chat waiting for its checks can be opened again, and an approval is saved under the plugin that declares the agent. A receipt written after a crash stays readable, so a used approval still counts as used.
- The live progress inspector shows the context the chat was actually told about, counts only the agent's own calls, and keeps a running history query when another one is refused.
- Agents hear who owns a file again in chats that run in a subfolder.
- Ordinary Claude and Codex traces can count as complete, and collection continues after switching agents. Every agent whose history expired is named, comparing trajectories no longer fails on an unproven shared charge, and a host too old for pins is no longer reported as lacking Observe.
- **Importing old pipeline history brings in every run**, and a continued session's cost is counted once. Export and import again to recover what an earlier import missed.
- Pipelines check a fix against the test that reproduced the bug, even if the agent names another. A session that ends during a check stays ended, a session you let continue twice is still timed, and a restart doesn't repeat a relaunch.
- **Withdrawn Evaluations results can no longer be recommended**, qualify a deployment or be approved for a live trial. A loop candidate whose evidence was replaced is refused.
- A deployment's page buttons now appear, so assignments past the first 20 are reachable, and its columns have readable titles.
- Folders left open by Evaluations loops, trials and optimizer drafts are closed. One could hold back hidden tests in every project.
- Evaluations counts the usage-limit waits that happened, keeps unfinished loop comparisons listed, and applies the same time limit to loop attempts as to experiments.
- The kind "Reference" in Project Resources is now translated.

### Security

- Pi Durable's file tools refuse `.git` in any letter case. On macOS, `.GIT/config` reached the same file.

## [2026.1231.0] - 2026-12-31

### Added

- **Open a project's remote repository from the sidebar.** Use the shortcut beside the project name to open the repository in that workspace's browser. If the same page is already open there, Quirky reuses the tab.
- **Save a chat setup as a preset.** Choose the engine, provider, model and effort once, then reuse those choices in another chat.
- **Start a Pi-Bolt chat by name** on desktop or mobile when the workspace host has approved the plugin. Pi-Bolt is available for chat, not terminal sessions.
- **Owners can grant a plugin access to future projects and folder workspaces.** Reopen the enabled plugin's menu to review or change access.

### Changed

- **Avatar chat stays in the first tab of the floating desktop workspace.** Opening Avatar takes you there without disturbing your other tools or splits.
- Contributors can preview Issues layouts and compare design tokens in Storybook. Browser checks now exercise controls and overlays across desktop, plugins, web and mobile. Pull requests compare affected desktop and mobile previews.
- Pull request checks run in parallel against the proposed merge, reuse verified JavaScript and skip unnecessary native builds. The macOS checks share setup work. You can rerun just the tests and hosts that didn't pass in a manual end-to-end run by supplying its run ID.

### Fixed

- **You can edit pipelines visually and run workstreams from their plugins again.** Choose agents on the host that runs the work, set stage limits and skip stages automatically. You can import existing definitions and keep past runs as read-only history.
- Release checks now verify the previous version's tag against its commit instead of treating the commit ID as a version number.
- The macOS upgrade test now uses an isolated Keychain so it can run without a system prompt. It waits for the installed app to save its settings before checking that they survive an interrupted update.

## [2026.1230.2] - 2026-12-30

Not published: the build failed. Superseded by 2026.1231.0.

### Added

- **Save a chat setup as a preset.** Choose the engine, provider, model and effort once, then reuse those choices in another chat.
- **Start a Pi-Bolt chat by name** on desktop or mobile when the workspace host has approved the plugin. Pi-Bolt is available for chat, not terminal sessions.
- **Owners can grant a plugin access to future projects and folder workspaces.** Reopen the enabled plugin's menu to review or change access.

### Changed

- **Avatar chat stays in the first tab of the floating desktop workspace.** Opening Avatar takes you there without disturbing your other tools or splits.
- Contributors can preview Issues layouts and compare design tokens in Storybook. Browser checks now exercise controls and overlays across desktop, plugins, web and mobile. Pull requests compare affected desktop and mobile previews.
- Pull request checks run in parallel against the proposed merge, reuse verified JavaScript and skip unnecessary native builds. The macOS checks share setup work. You can rerun just the tests and hosts that didn't pass in a manual end-to-end run by supplying its run ID.

### Fixed

- **You can edit pipelines visually and run workstreams from their plugins again.** Choose agents on the host that runs the work, set stage limits and skip stages automatically. You can import existing definitions and keep past runs as read-only history.
- Release checks now verify the previous version's tag against its commit instead of treating the commit ID as a version number.
- The macOS upgrade test now waits for the installed app to save its settings before checking that they survive an interrupted update.

## [2026.1230.1] - 2026-12-30

Not published: the build failed. Superseded by 2026.1230.2.

### Added

- **Save a chat setup as a preset.** Choose the engine, provider, model and effort once, then reuse those choices in another chat.
- **Start a Pi-Bolt chat by name** on desktop or mobile when the workspace host has approved the plugin. Pi-Bolt is available for chat, not terminal sessions.
- **Owners can grant a plugin access to future projects and folder workspaces.** Reopen the enabled plugin's menu to review or change access.

### Changed

- **Avatar chat stays in the first tab of the floating desktop workspace.** Opening Avatar takes you there without disturbing your other tools or splits.
- Contributors can preview Issues layouts and compare design tokens in Storybook. Browser checks now exercise controls and overlays across desktop, plugins, web and mobile. Pull requests compare affected desktop and mobile previews.
- Pull request checks run in parallel against the proposed merge, reuse verified JavaScript and skip unnecessary native builds. The macOS checks share setup work. You can rerun just the tests and hosts that didn't pass in a manual end-to-end run by supplying its run ID.

### Fixed

- **You can edit pipelines visually and run workstreams from their plugins again.** Choose agents on the host that runs the work, set stage limits and skip stages automatically. You can import existing definitions and keep past runs as read-only history.
- Release checks now verify the previous version's tag against its commit instead of treating the commit ID as a version number.

## [2026.1230.0] - 2026-12-30

Not published: the build failed. Superseded by 2026.1230.1.

### Added

- **Save a chat setup as a preset.** Choose the engine, provider, model and effort once, then reuse those choices in another chat.
- **Start a Pi-Bolt chat by name** on desktop or mobile when the workspace host has approved the plugin. Pi-Bolt is available for chat, not terminal sessions.
- **Owners can grant a plugin access to future projects and folder workspaces.** Reopen the enabled plugin's menu to review or change access.

### Changed

- **Avatar chat stays in the first tab of the floating desktop workspace.** Opening Avatar takes you there without disturbing your other tools or splits.
- Contributors can preview Issues layouts and compare design tokens in Storybook. Browser checks now exercise controls and overlays across desktop, plugins, web and mobile. Pull requests compare affected desktop and mobile previews.
- Pull request checks run in parallel against the proposed merge, reuse verified JavaScript and skip unnecessary native builds. The macOS checks share setup work. You can rerun just the tests and hosts that didn't pass in a manual end-to-end run by supplying its run ID.

### Fixed

- **You can edit pipelines visually and run workstreams from their plugins again.** Choose agents on the host that runs the work, set stage limits and skip stages automatically. You can import existing definitions and keep past runs as read-only history.

## [2026.1228.0] - 2026-12-28

Open **Settings → Plugins** to review the updates to Code Intelligence, Issues, Pipelines, Project
Resources and Workstreams. Each stays paused until you approve its update.

### Added

- **A stuck Loop can try another approach.** You can let it start fresh, switch agents or race alternatives in separate Git worktrees. Compare the results before applying one. You can also ask an independent critic to review the work and include screenshots in a rubric.
- **Save the exact text an agent should use.** Project Resources can keep a copy of a file, issue or decision for a Loop or Pipeline. If a required copy changes or you withdraw it, the next agent waits for you. You can set access by task or branch and review resources an agent suggests.
- **See which requirements still need proof.** System Explorer shows which approved requirements a change touches and whether an independent review still covers the current files. It can also point to a recorded run where an operation succeeded twice.
- **Compare checkpoints on desktop or phone.** See where a chat started, what's changed and which version last passed its checks for that objective. In Git workspaces, preview what you'd lose, restore selected files or open a separate copy.
- **See where a chat spent its budget.** With Observe enabled, you can inspect retries, repeated reads and missed prompt reuse. Ordinary Claude and Codex chats can now contribute activity from the point you grant access.

### Changed

- **Loops explain why they paused** and offer actions that are safe for the files on disk. Their budgets now count the agents they start through Quirky. Stop now asks those agents to stop too and tells you whose shutdown it couldn't confirm.
- **The optional Pi-Bolt plugin can start a fresh chat** with your request, pinned context and checks. On supported hosts, you can turn on modules to undo Pi's own edits, delegate a review or ask the owners of changed files. With check correction enabled, a late CI failure can send Pi back once if the request and files still match.
- **The optional Evaluations plugin compares reviewers and Loop setups** on the same cases. It separates estimated savings from what delivered work actually cost. Recommendations don't change your live setup.
- **The experimental Pi Durable plugin asks in Needs you before writing files.** It remembers your answer across restarts and checks that the workspace and permissions still match.

### Security

- **An agent on a paired device needs your approval to close a workstream.** Review the checkouts and unpushed commits on the host or a paired phone. If the checkouts change, the approval no longer applies.
- **The avatar asks before approving requests that could read credentials**, including cloud service keys and Terraform state. Read-only plugin chats can no longer be copied into a terminal.

### Fixed

- Workflow commands sent while a chat opens now wait for the workflow list to load.
- Loop comparisons in a folder inside a repository now read files and screenshots from that folder instead of the repository root.
- Pull request and merge request pages no longer show requirements from an unrelated local workspace.
- A late cost report now updates the original Pi Durable charge instead of counting it twice. Missing usage stays unknown rather than appearing free.

## [2026.1225.0] - 2026-12-25

Issues and Pipelines have updates that need your approval, and they stay paused until you give it.
Open Settings, then Plugins, to review them.

### Added

- **Loops can work toward a goal that Quirky checks itself.** The goal can be a test that must pass, a number to improve or keep healthy, or a written rubric. Quirky measures after every iteration, holds the loop to an allowance, and says why it goes on or stops. When several numbers pull against each other you pick the result to keep, and it can ask before putting files back.
- **You can control a loop on a paired host** from the same side panel as a local one. If contact drops, the panel shows how old its view is and disables every button.
- **Start a Pipeline straight from an issue.** You read exactly what the agent will be told, approve it, and one agent starts.
- **Pipelines and Loops recover and explain themselves better.** After a repair a pipeline can run an earlier check again, a waiting run says why and what you can safely do, and work can be handed to a fresh session with a written summary.
- **Project Resources is a new bundled plugin.** It keeps links, files, snippets and saved outputs with a project after its workspaces are gone, gives each project a home page, starts work from the resources you pick, and reopens saved workspace presets without duplicates.
- **Code Intelligence is a new experimental bundled plugin** for TypeScript and JavaScript. System Explorer follows declarations, calls and effects and links approved scenarios to code and tests, and diffs and pull requests list changes in behavior.
- **Answer an agent's decision cards** with buttons and fields on desktop, phone and a paired browser. In Pi-Bolt you can choose from a report's options and send exactly that.
- **Heimdall objectives track every requirement you approved.** They can review who owns an area before work starts, verify each requirement, repair only what failed, and pause a task until another one delivers.
- **Start several issues at once.** While you type a new issue you see the ones that already match, and a finished one shows what its pull request did.
- **Reply to a terminal agent's question from Needs you.**
- **Tags and saved views reach further.** Tag a workspace while creating it, tag projects and groups, show saved views as sidebar sections, edit tags and save views on the phone, and read views from the CLI.
- **New optional plugins, not bundled with the app.** Evaluations compares setups and AI reviewers on your own cases and shows the trade-offs. Ownership records who owns an area of code. Pi-Bolt gains modules that check its work, send the model less, look up code and answer with short reports, all off until you turn them on. Pi Durable is an experimental agent whose work survives a crash.
- **Plugins can do more.** They can wait for GitHub or GitLab checks, track child agents and their budgets, and, with your approval, share live data and add to Pi-Bolt.

### Changed

- **The avatar asks and waits less.** After you approve a card, your confirmed rules also cover the next step in that project, and merges still ask. It passes an answer you typed to the one agent waiting for it, treats a shared or app name as naming the project, and carries on after 15 seconds while a card waits. A merge now wakes it when you have a confirmed rule.
- **Quirky puts its own hooks back in Claude's settings file** when another app's installer removed them, and dismisses Codex's "Update available" screen when it starts Codex with a task.
- **Pipeline approvals and checks count only for the code they were given on.** Each Pipeline or Workstream question shows who answers next, only the reviewer can approve a one-off stage, and each stage has one agent.
- **Loops no longer restore files by themselves** after an agent turn that wasn't seen to stop, and skip the extra iteration when the goal is met and the last prompt was never sent.
- **Tasks won't merge a pull request whose parent is still open.**
- **Commits and pushes on remote hosts get up to 10 minutes,** and one with no answer is reported as unconfirmed, not failed.
- **A Codex message sent in another mode waits for its own turn** instead of joining the running one and losing your choice.
- **Workspace board cards name the job** and open the agent's chat and linked review. The sidebar's attention view is now called Attention, and Quirky warns you before it runs out of terminals.

### Security

- **"Allow for this session" now lasts only for the session.** The choice could become permanent for the project.
- **A paired device can no longer start a loop with Full access,** and a permission you withdraw from a plugin stops counting at once.
- **Dropped files keep their permissions,** including on a paired server. Private files could become readable by other accounts.

### Fixed

- **"Discard all" no longer deletes worktrees or repositories nested in your project,** including unsaved work inside them.
- **Rewinding a chat leaves ignored files such as `.env` alone,** Undo restores what a rewind replaced, and a rewind that couldn't be undone is refused.
- **An unplugged drive no longer costs you workspaces.** Their names, notes, tabs and Git registration are kept.
- **The editor and notebooks lose less work.** Fixes cover quitting, reloading, closing during a save, large pastes and split notebooks. Files that aren't UTF-8 are no longer silently rewritten, and the phone won't save over them.
- **Editing Markdown keeps what you didn't touch,** including tables, code fences, links to files with spaces, nested lists, front matter and Linear or GitHub descriptions.
- **Typed comments, pull request details and review notes survive** refreshes, tab switches and failed saves, and comments are no longer posted twice.
- **Quirky no longer replaces or erases your settings.** Symlinked shortcut and agent settings files stay linked, unreadable MCP entries and saved keys are kept, and importing from Orca leaves your own interface choices.
- **Stuck chats free themselves** after a terminal daemon restart, a reboot, a very large Pi reply, many restarts or a stopped Mercury profile. Questions and approvals are no longer lost while Quirky reconnects.
- **Switching agents in a chat keeps the history,** including forks, queued messages, reply quotes and answers from `@@` peers.
- **Chat shows what happened.** Replies no longer appear twice, a refused or failed edit no longer reads as Edited, and multi-file Codex changes are listed.
- **Approval cards mean what they say.** Stop closes them, dead ones are cleared after a restart, and a Yes is applied once.
- **Terminals keep their output and history.** Panes no longer freeze when the daemon is replaced, scrollback and remote output come through whole, and each worktree's shell history is loaded again.
- **Loops wait for you** instead of closing an agent that asked a question or ticking off unfinished items, and save work that used `git rm` or `git mv`.
- **Workstreams and Pipelines follow through.** Stopping a run stops its agent, long runs keep their access, the Bug fix pipeline can run its test, and liaison questions reach someone.
- **Heimdall gets unstuck** after simultaneous worker failures, pauses, repeated questions and conflicts, without starting duplicate workers.
- **Bots hear every answer,** review every new push, and close handed-off work you cancel.
- **Work on other hosts is more reliable.** Worker replies and stops reach them, SSH port forwards deliver responses, a changing file no longer downloads half old and half new, and removing a cloud VM project destroys the VM.
- **GitHub, GitLab and automations behave.** Edits use the project's chosen account, PR Sitter merges on GitLab Free and Premium, failed actions and launches are reported, and schedules run in their saved time zone.
- **The phone keeps up.** Reopened chats accept text, old chats resume with their settings, and a pull request workspace that can't get its branch stops with a reason.
- **Smaller fixes** to session search and titles, Avatar sign-in and model lists, MCP sign-in renewal, agent browser tabs, quick commands, tab pinning and failed worktree creation.

## [2026.1224.0] - 2026-12-24

Issues, Workstreams and Pipelines have updates that need your approval, and they stay paused until
you give it. Open Settings, then Plugins, to review them.

### Added

- **The avatar can run coordinated work for you.** It can create, start, restart and steer workstreams, apply pipelines, read Quirky's own issues, list open reviews, message or interrupt agents that run in a terminal, and clear several merged worktrees from one card that lists what stays and why.
- **Answer Claude's command permissions in Needs you.** Yes and No work on desktop and phone. A long or multiline command has to be opened first, and a command Claude warns about can only be declined there.
- **Codex questions show their choices in Needs you,** so you can pick one without opening the terminal. Questions that hold several parts can be answered through the avatar in one go.
- **Workstreams shows the whole job.** The linked issue, current and next step, open decisions, worktrees, agents and pull requests sit together, including worktrees a coordinator made itself. Stopped workstreams have a Restart agent button.
- **Pipelines can run across several granted projects** from one workstream.
- **Plugin updates that need review now appear in Needs you** and on the phone.

### Changed

- **The avatar asks less.** It acts on requests you type, such as filing or closing an issue you name or merging a pull request you name, and reading through a plugin no longer needs a card. Rules you've confirmed now also cover work prompted by an agent's report, but only in the project the report came from, and never plugin writes. When reports from several projects arrive together it still asks. A rule for routine go-aheads now answers agents that ask in a terminal too.
- **The avatar hears back.** It is told when an agent it started finishes, when you answer a question card, and when you reply in an agent's own terminal, so promised follow-up work carries on without "Got it" cards.
- **The Workspace board shows current progress.** Merged work moves to Done, and reviews for sleeping active work are refreshed. Agent cards name the job instead of repeating launch instructions.
- **Workstreams archive themselves** once their tracked work is positively complete. Agents and files are left alone.
- **A new avatar stays on Claude** until you choose Mercury. Saved choices are unchanged.
- **Messages you send to a busy chat say they are waiting** until the agent acknowledges them, and Cmd+Enter and Steer now work in the avatar chat again.
- **A developer probe records what the installed Pi-Bolt supports.** Nothing changes in the app.

### Fixed

- **Needs you counts what is waiting on you.** It now includes the avatar's own confirmations and held questions, choices asked in plain prose, and GitHub refusing to run checks over billing. It names the job or agent instead of an internal code, opens the chat or full pull request that raised an item, and drops questions that have been answered or retired.
- **Needs you no longer answers for you.** No choice is preselected, and "Checks passed" replaces "ready to merge" because agent reviews aren't checked there. A pull request you've already merged stops showing as waiting.
- **Workstream answers reach the coordinator,** recent results show up in Needs you, and agents started from an issue know which issue and tracker they're on and can mark it done. A start that failed no longer leaves the issue locked.
- **The agents board includes agents that were missing,** such as workstream coordinators and reviewers in worktrees made outside Quirky.
- **New workstream and worktree agents no longer stop at a folder trust prompt** when you've turned on agent folder trust.
- **Pull request state and checks stay current,** and going back from a pull request opened in Tasks returns to the list. The Issues panel stays on the open issue while badges refresh.
- **Restarts and failures recover better.** Surviving agents accept messages after you reopen Quirky, loops no longer hang when their terminal service dies, a broken plugin stops reloading the whole catalog, and the avatar conversation stays visible across its refreshes. Plugin issue reads recover after a restart.
- **SSH and server locks are safer.** Two clients can no longer both take over an abandoned install or state lock, and old lock folders are cleaned up. A workstream start no longer fails when its store is briefly busy.
- **Terminals keep a custom HOME** on macOS.
- **An agent's question can no longer pose as an approval** from Quirky, and the avatar's message approvals name where the message is going. A queued yes is tied to the offer you saw.

## [2026.1223.0] - 2026-12-23

### Added

- **See what changed during a Pi-Bolt turn, and undo parts of it.** After a turn that changed files, the chat shows a card for it. On desktop you can open the changes in a tab, select some or all of them and revert them, and Pi is told with your next message. Quirky won't revert over unsaved edits. Folders that aren't Git repositories and chats on a computer running an older Quirky are view only. The phone shows the card too.
- **Issues is now a bundled plugin with more in it.** You can start an agent on an issue or send the work to an open session, see which issues have live work, and answer plugin approvals and workflow decisions in Needs you. Servers carry the plugin as well, and a server with no window has `quirky plugin turn-on`.
- **Plugins can do more.** They can start, list and message real agent sessions, open their panel as a dialog from a command, and run profile setup before their worker starts. You choose which projects each plugin can use in Settings or the CLI.

### Changed

- **The built-in issue tracker was replaced by the Issues plugin.** Plugins are still off by default. If you never turned them on, enable plugins, choose projects for Issues and approve it, or you won't have a local tracker. The first start imports your old issues and only reads the old files. If the import can't run, it says which record stopped it and tries again next time. Enabled rules and unfinished work stay held for your review.
- **The desktop app now has a single owner for your window layout,** and uses the same calls for this computer as for paired servers. A newer server sends paired clients its layout directly, and older servers keep working. Older clients now show numbered terminal titles such as "Terminal 1".
- **Settings, GitHub pull requests and work-item details look alike everywhere.** Tasks and Project views open the same pull request page, and settings rows share one layout.
- **A lot of unused and duplicated code is gone** from the desktop app, the phone app and the tests. Copy buttons now do nothing when there's only whitespace to copy.

### Removed

- **Moving SSH projects from the old setup to a Quirky server.** A host whose projects were never moved is now refused on connect, and the message names them. Nothing is deleted. Connect once with Quirky 2026.1222.0 to move them, or remove them here and add them on the host. This can also affect SSH projects imported from Orca, or a host you removed with **Stop and remove server** or **Forget**.
- **The old SSH relay.** Terminals still running in a 1.4.224 relay keep running on the host but no longer appear in their tabs.
- **The remaining Windows and WSL code.** Windows SSH hosts are now refused. In a shell that doesn't report command boundaries, an agent's icon can stay on a pane after the agent exits.

### Fixed

- **Needs you catches more waiting agents.** It now shows repository and folder trust prompts, which you answer in the terminal, and Codex replies that end in a question. It also stops saying a pull request is ready after you've merged it.
- **Agents that are waiting say so.** The agents board shows the question or requested action instead of JSON, and an issue's marker no longer reads as working while its agent waits for you.
- **The avatar keeps up.** It learns what you answered in Needs you, follows up once when a chat it's waiting on reports, and remembers requests and promises after its context refreshes. It can find and start plugin agents such as Pi-Bolt, only says a terminal answer was sent once it's submitted, and its transcript follows along again after you send.
- **Workstreams start and show up.** New workstreams appear right away and launch their orchestrator, Workstreams and pipeline starts no longer fail on permissions, the Workstreams commands open a visible panel, and owner decisions reach the avatar again.
- **Merging a pull request on its page closes the linked issue.**
- **You can send follow-up work to terminal agents after restarting Quirky.**
- **Plugin panels stay as you left them** when you switch pages, instead of needing a reload.
- **Keys typed while a new paired or SSH terminal connects are delivered** once it does. Keys typed at a pane that's launching or resuming an agent are still dropped.
- **Terminals and tabs hold their place.** A hidden terminal keeps following output after a resize, a recovered terminal keeps its tab position, exited split panes close, and a tab you pick while a server creates another keeps focus.
- **Sidebar and workspace changes stick.** A pin, status, comment or archive set during a refresh is no longer undone, worktrees made outside Quirky are found on first use, and the workspace board opens beside the sidebar instead of over it.
- **Git acts on the file you picked** when its name contains a backslash, and large folders show which files are ignored.
- **Smaller fixes:** removing a paired device by editing a server's device file now sticks, a blocked certificate always shows its warning, a failed agent CLI update keeps its Retry button, and the Spanish labels in the browser's Find bar are corrected.

## [2026.1222.0] - 2026-12-22

### Added

- **Plugins can add chat agents.** A plugin's agent works like the built-in ones: it appears in the agent picker on desktop and phone, works on paired computers and survives restarts. A plugin can also bring its own view for that agent's chats. The first is Pi-Bolt, a compiled fork of Pi, in `plugins/pi-bolt`.
- **You approve a plugin agent before anything runs.** Quirky shows the exact command and the file it runs, and asks again if either changes. A plugin's view runs as app code without a sandbox, so it needs its own approval. If a view crashes, fails to load or stalls for 10 seconds, the chat switches to the built-in view and keeps your unsent message and the running turn.
- **Run any Quirky feature from local source.** Quirky now plans each save across attached worktrees and refreshes compatible edits in place. A change that would reset a component, replace a privileged service, reload a window or need an isolated build waits for your approval while the last good version keeps running. The CLI gained `quirky dev explain`, `plan` and `apply`, and Settings shows each activation plan.

### Changed

- **Chats explain more.** A turn Pi starts by itself now shows as its own labeled turn, and a message an agent refuses shows the reason under it. Pi also accepts a message that picks a model without an effort level.
- **The top bar's New agent menu closes** once you've started something.
- **Windows-only startup repairs were removed.** Nothing changes on macOS or on Linux servers.
- **Release and pull request builds are faster**, with packaging checks split into parallel jobs and unchanged native helpers reused after they're verified.

### Fixed

- **Finished remote workers are released again** when auto-release is on. A worker that's rejected for good is no longer closed automatically while it may still be running.
- **Loop prechecks over system SSH close stdin**, so a precheck that reads it no longer hangs until it times out.

## [2026.1221.0] - 2026-12-21

### Added

- **Local modules can hot reload across several checkouts.** The installed desktop app now defines how a local module is selected, activated and reloaded, and trusted modules from multiple worktrees can run side by side. The module protocol is installed before the first navigation, and the packaged CLI keeps its dependencies.

### Changed

- **Direct dev invocations stay local.** Running the app's dev commands directly now routes to the CLI and keeps the work on the desktop.
- **Duplicate navigation keys are gone.** Keys superseded by the shared Developer labels were dropped.
- **Lazy loading is observable through CDP.** Startup no longer reads imported properties to detect it.

### Fixed

- **Browser pairing survives a denied permission.** An explicit per-method denial no longer drops a paired browser, helper subscriptions wait for the primary pairing, and recovered documents are inspected.
- **The local code bridge no longer reaches paired browser clients.**
- **Module loading edge cases.** Factory modules use the pinned TypeScript default for interop, flattened module providers are preserved, and cold factory state is deferred. Hot reload handles races, deferred capability changes and worker retention.
- **Local module builds are steadier.** Builds rescan after watch registration, keep first-build errors, and wait out brief renderer stalls. Only approved image types are published, getter reads stay out of refresh, and named utilities ship with their stylesheet.
- **Module strings register locally**, and superseded package checks are cancelled.

## [2026.1217.0] - 2026-12-17

### Changed

- **Pull request checks finish sooner.** Test shards are sized by measured run time, with a separate integration shard, and the plan stays pinned across retries. Large archive writes moved to an unsigned cache warmer, so release jobs only restore them. Archives skip transforms over the size limit and reject empty ones. Some tests load fewer modules, and a file-watcher test waits for the watcher to rebind instead of sleeping a fixed time.

## [2026.1216.1] - 2026-12-16

### Added

- **Open plugin dashboards from the sidebar.** Plugins you approve can list resources with descriptions and badges, or link a resource to a folder or worktree. Selecting a linked workspace opens its dashboard without closing your chats. If two resources claim the same workspace, Quirky lists them separately and keeps the usual workspace behavior.

## [2026.1216.0] - 2026-12-16

### Changed

- **Pull request checks run fewer tests when it is safe.** Small, well-covered changes run their own unit tests and the tests that depend on them. Broad, unknown, security-sensitive and toolchain changes still run the full suite, and a full run of everything, including Darwin-only tests, now happens nightly. Darwin-only inputs are classified, and verified Mac prebuilds are shared only for unsigned PR tests.
- **Release builds use one isolated Mac signing run.** A read-only preview plans the version the same way a real release does, and live cuts use the workflow from `main` with an explicit source ref. The parent run identifies the exact child build, waits for notarization, and cancels unfinished work. Re-running failed jobs on the parent dispatches a fresh build. Terminal builds are reused by the evidence job instead of being compiled twice, and that job cannot authorize or block publication.
- **CI warmups and diagnostics are consolidated.** One cache warmer replaces three, closed pull requests have their caches and queued work cleaned up, and an hourly sweep replaces the five-minute check. Six diagnostic workflows sit behind a single suite picker, and xterm patches are verified when their inputs change.

### Removed

- The release policy restricted to the upstream repository, the unused release scheduling, and the upstream-only docs publication.

## [2026.1215.0] - 2026-12-15

### Added

- **Chat now ships as a trusted desktop plugin** that Quirky can update on its own. The main process
  verifies, stores, serves, activates and tracks signed Chat releases, and the renderer loads them
  into the Chat slot for chat tabs and Avatar. A bad release rolls back to the previous one or the
  bundled build, and startup recovery repairs an interrupted update. Chat appears in Plugins with
  its version, enable switch, update action and recovery controls, and the docs explain how to
  build, sign and recover Chat releases.
- **Plugins can render interactive cards and side panels inside chat workflows.** Verified plugin
  documents appear in chat while Quirky keeps session state, drafts, preview isolation, sign-off and
  launches. Brainstorm uses the new panel contract with a native fallback, live style reload, and
  keeps preview state while you place pins.
- **Avatar supports all 12 native Mercury connections.** Credentials and reviewed model choices are
  bound to each destination and verified account, native wire protocols are preserved, queue holds
  and explicit history sharing carry over, and token billing is separate from authorization. Flat
  connections skip dollar limits, and unknown rates are required only when a limit is set. Provider
  reset headers are honored and the live model is reported after a provider switch.
- New Chat shows a choice dialog when it can't start, for example when the host is incompatible.

### Changed

- **Avatar's native providers are enabled by default** with the signed Mercury 0.3.1 release.
- **Quirky for macOS now requires Apple silicon.** Intel Mac packaging, downloads and remote server
  targets are retired; Linux hosts remain supported.
- The Brainstorm Pause button is yellow on desktop and mobile. Hosts that predate the new action
  styles keep a usable Pause button.
- The reading position in a chat now lives outside the view, and view-surviving chat state moved to
  the native chat plugin.

### Fixed

- Avatar recognizes local desktop requests when managing Mercury connections.
- Lost chat messages are handled safely. A resend waits until the host settles the original, only an
  identical resend is held (for at most 30 seconds), the host is checked before resending, and a
  message the host has not seen yet counts as settled. Chats that never ran a turn also settle.
- New Chat picks the right agent and recovers from a failed enable.
- Oversized chat envelopes are reported as too large, and live Chat installs are protected from
  pruning.
- The Chat row stays accurate after rollbacks and failed status reads, a missing rollback target is
  dropped, and a release that fails to load falls back to another release instead of failing.
- Chat release manifests are parsed more strictly, package namespace imports are refused, and trial
  releases are confirmed only after a slot renders, with candidate styles held back until the swap.

## [2026.1214.2] - 2026-12-14

### Added

- **Pipelines, one-off runs and run history** now ship as the first-party API 2 plugin
  `quirky.pipelines`, with its own definition library, visual and YAML editors, version diffs and
  restore, isolated gate checks, one-off run preflight, run history and cost rollups.
- **Workstreams** now ship as the first-party API 2 plugin `quirky.workstreams`, owning home
  folders and documents, multi-repo and remote workspace members, orchestrator and liaison
  coordination, standing rules, decisions, two-phase safe close/archive and inter-plugin contracts
  for Pipelines and Issues.
- API 2 plugins gain generic host capabilities for isolated execution snapshots, durable agent usage
  accounting, managed workspace folders and worktrees, scoped agent sessions, exclusive execution
  leases, owner approvals, workspace badges, dockable panels and same-project inter-plugin requests.

### Changed

- **Breaking: native Pipelines and native Workstreams have been removed.** Both plugins start with
  clean plugin-owned storage and do not resume prior native runs, workstreams or orchestrators, or
  import legacy YAML folders or profile JSON. Finish active runs and workstreams and export any
  custom pipeline YAML before upgrading; existing workspace files and Git branches remain untouched.
- **Issues and Issue Workflows** completed their move into the `quirky.issues` plugin across
  desktop, paired phone and headless hosts, including status board moves, project settings,
  keyboard shortcuts, Consult export destinations and reviewed inter-plugin workflow launches.
- Pinned non-bundled plugin upgrades are now preserved across host restarts when a bundled version
  of the same plugin is also present.

### Removed

- Native Pipelines, one-off pipeline runs, pipeline run history, native Workstreams and native local
  issue tracker RPCs, CLI commands, sidebar routes and mobile screens.

## [2026.1214.1] - 2026-12-14

### Added

- The Avatar and bots can now run on **Mercury**, a second engine for Apple silicon Macs. You
  install its signed runtime under Settings → Avatar, and each profile needs its own Anthropic API
  key and your consent to API charges. Claude remains available.
- Mercury spending limits by day, week and month, per profile and shared across profiles. Work
  Quirky starts on its own also needs a separate opt-in and a limit. The amounts Quirky shows are
  estimates, not your Anthropic bill.
- Mercury chats can read Quirky and propose changes to pipelines, Avatar settings, bots and
  automations. Nothing changes until you approve the proposal on your computer or paired phone,
  and **Mercury changes** lets you retry or restore it.
- Mercury profiles have memory notes and reviewed skills that you can inspect, correct, export and
  share between profiles. A chat saves or uses them only after you opt that profile in.
- Bots can hand out **assignments**, such as a fix, an independent review and pull request
  monitoring, and you can retry or cancel them from the bot's Settings, the workstream panel or
  your phone. A finished assignment doesn't merge, release or deploy anything.
- Agents can call an approved plugin's tools for a project with `quirky plugin tools`, `call` and
  `mcp`. The project panels of API 2 plugins can now make changes within the projects you grant,
  including from a paired phone, and a headless host serves its own installed plugins.
- API 2 plugins can also ask for keyboard shortcuts that open their panels, follow pull requests,
  send alerts, hand work to bots you allow and offer edits to the Avatar.

### Changed

- **New installations on Apple silicon start the Avatar and bots on Mercury.** Nothing runs or
  charges until you add an API key and allow charges. If you already use Quirky, you stay on Claude
  unless you review and accept the move in Settings → Avatar, and you can switch back later.
- A bot's wake now survives a failed launch, a restart or sleep without being sent twice. If Quirky
  can't tell whether a message arrived, it waits for you in the bot's Settings instead of sending it
  again.
- `quirky ledger` commands write to the Ledger again, so new entries no longer show up in Issues,
  and Quirky no longer turns Ledger entries into issues when it starts.

### Removed

- **The `quirky issue` commands are gone, including `issue decision` and `issue workflow`, along
  with the `quirky-issues` skill.** The Issues page and its workflows stay. Command-line and agent
  access to issues is moving to an Issues plugin that isn't bundled with this release.
- Plugins can no longer draft issues through Quirky itself, so `quirky plugin proposals` and its
  review dialog are gone.

## [2026.1214.0] - 2026-12-14

### Changed

- **Brainstorm is now a bundled plugin, and brainstorms from earlier versions can't be resumed.**
  Finish or export any important one before you update. Your old files stay where they are, but
  your Brainstorm settings aren't carried over.
- To use Brainstorm, turn on the plugin system in Settings → Plugins and approve Brainstorm, then
  choose **New brainstorm** or type `/brainstorm <idea>`. Set standing instructions in Chat
  settings. The `quirky brainstorm` commands are gone.
- Brainstorm asks choice questions before free-text ones and shows the options in two columns on
  desktop and phone.
- The first stage of the built-in Feature pipeline is now called **Discovery** and no longer needs
  a `brainstorming` skill.

### Added

- The plugin system now supports **plugin API 2** alongside API 1. API 2 plugins can add panels on
  desktop and phone (read-only on phone), add actions to workspaces, issues, the status bar and
  Settings, read your pipeline runs, run background jobs and draft issues for you to approve.
  Agent launches from these jobs stay off until you configure them on the host.
- You can write an API 2 plugin in its own repository with the bundled SDK and `quirky plugin
  create`, `link`, `dev` and `pack`. Linked plugins reload as you build, a broken build leaves the
  working version running, and `quirky plugin rollback` goes back to an earlier one.
- A plugin installed from Git stays pinned unless you choose to follow a branch with `quirky plugin
  track`, which only accepts releases signed with the key you give it.
- Quirky now keeps a history of pipeline runs with their attempts and cost, including archived and
  replaced runs.
- You can delete the data of a disabled plugin in Settings.
- If you linked a plugin development folder before, review it once more in Settings → Plugins.

### Fixed

- A gate result or approval request that arrives late no longer applies to the pipeline run that
  replaced the one it came from.
- Changes to a development plugin's worker, dependencies or panel at the same path are now picked
  up.

## [2026.1213.0] - 2026-12-13

### Added

- Issues now have **workflows**: per-project rules that start work when an issue starts matching.
  A trigger picks issues by kind, priority, status, labels, who filed them, file location and time.
  Steps can start a worktree run or a new workstream, feed a workstream, hand the issue to a bot,
  wait for a merge, an approval or a number of days, branch on a condition, update or file issues,
  and notify you.
- You build a workflow on a canvas or as a YAML file under **Automation** in Issues. Three starters
  are included: Fix a bug, Route to a workstream and Follow up after merge. You can test a workflow
  against an issue without starting anything.
- A workflow can ask before it starts work or start on its own, and it caps how much runs at once.
  A new workflow leaves issues that already match alone until you choose **Run on these**, an issue
  an agent filed from an unmerged branch waits for that branch to merge, and you can pause all issue
  automation.
- You can approve a waiting step from the issue, or from **Needs you** on your phone.
- Agents can manage workflows with `quirky issue workflow`. When an agent turns one on or changes
  one that's already on, the change waits for your review.

## [2026.1212.0] - 2026-12-12

### Added

- Bots have a new **Pull requests** channel that you switch on in the bot's Settings. A bot on it
  wakes when one of your pull requests opens, leaves draft, turns red or green, hits a conflict or
  gets requested changes, and keeps one item per pull request.
- Bots can see which agent session owns a pull request's worktree, read its recent turns and send it
  a message labeled with the bot's name. A message waits while you're active in that session, and a
  session gets at most one bot message every 5 minutes.
- The Shepherd bot template now uses the channel to keep your ready-for-review pull requests moving:
  it nudges the owning session or starts a fix agent, and asks you when it's stuck. It takes no
  action on drafts.
- You can edit a bot's `SOUL.md` on disk. The change shows up in Settings as a diff, and the bot
  keeps its current instructions until you choose **Apply change**.

### Changed

- A bot can merge a pull request only if one of your rules allows it, and the merge is tied to a
  specific commit. A rule you add while a merge is held can still stop it.
- A Shepherd you haven't edited moves to the new instructions automatically. If you have edited it,
  you're offered the new template as a change you can apply or discard.
- Parts of the app's internal code were simplified, including the package that runs background
  processes.

## [2026.1211.0] - 2026-12-11

### Added

- Bots can watch the pull requests and merge requests you open on GitHub or GitLab and tell you in
  chat when they change. You turn this on per bot for one local repository, and it stays tied to the
  account and project you approved.
- The phone now shows your bots and their items, and bots have a chat history view. Older bot history
  that isn't attributed to anyone waits for your review.
- The phone has more source control tools: browse branches and the files in a commit, see line blame,
  abort a paused operation, resolve delete/modify conflicts, and hand a conflict to an agent.
- GitHub and GitLab reviews on the phone have a Files view, and an older GitHub review thread opens
  the lines it was written against.
- Images you paste into a GitHub draft are uploaded when you publish it, and attachment images now
  display in reviews.
- A per-host setting previews GBK, Big5 and Shift JIS files in Git diffs, read-only.
- If naming a new branch from your first task fails, you can retry the rename or ask for another
  name, on desktop or phone.
- You can fill in PDF forms and save them. If the file changed on disk in the meantime, you can save
  a copy instead.
- Remote document previews can play audio and video.
- You can now manage a paired computer's MCP servers from the phone, sign in to MCP servers that
  need it, move entries from other tools' config files into Quirky's list, and choose servers per
  folder workspace.
- Copilot, Amp, OpenCode and Pi now receive your MCP servers, and so can Cursor, Droid, Grok and
  Antigravity if you opt in. A terminal running with outdated MCP settings offers to restart.
- Plugins you've approved can open on a paired desktop and in the phone app. A plugin can also hide
  or show projects if you separately allow that.
- Turn on **Spoken chat replies** in Voice settings to have the answer to a dictated message read
  aloud by a voice on your device while that chat is in front.
- Android emulator panes accept hardware keys, composed text and multi-line paste, and computer use
  can type into a specific field on your Mac without focusing it first.
- `--content-file` lets a CLI file write read its content from a local file, and commands that open
  or focus a tab now report which tab it was.
- On the phone you can swipe a tab to close it, and the New Tab actions are laid out as tiles.
- Settings marks the options an agent has changed until you've seen them, and settings search finds
  Agent Approvals.

### Changed

- Draft pull requests can't be merged from Quirky, even when GitHub reports them as ready, and
  merging a GitLab merge request from the phone is refused if it has new commits.
- Checkout changes from the phone are refused while agents are working in the repository.
- GitHub data is read with the account registered for each project, you can choose how often review
  checks refresh, and cancelled checks are shown separately from failed ones.
- You can move SSH schedules to the host while they're enabled without a run happening twice.
  Running or enabling an automation from a paired device now checks its launch permissions, and
  automation setup commands you haven't approved are refused.
- Before repairing a damaged profile, Quirky shows what will change and asks you to confirm.
- CLI commands from the installed app now start with less overhead.
- The phone's dictation screens are translated into every language the app supports, and status
  colors across the app follow the current theme.

### Fixed

- Removing a workspace no longer loses unsaved edits. Quirky keeps them and offers to reopen them.
- Updating a desktop remotely saves its drafts before installing, and uninstalling leaves busy
  terminals running.
- The phone keeps unsent drafts and queued messages when it can't confirm they were delivered,
  keeps attachment filenames, and won't delete a workspace's root folder or mark a conflict resolved
  while markers remain.
- Reused branches no longer show an old closed or merged GitLab request, a tag with the same name as
  your branch no longer confuses it, and stacked pull requests follow the stack's base branch rules.
- Refreshing a review now fetches new data, long branches page through their commits, and sending
  review notes clears only the notes that were actually delivered.
- A pull request draft is still there when you reopen Source Control.
- Tasks shows a retry when GitLab to-dos fail to load, loads more GitLab work items, and keeps the
  GitHub source and Linear rows matched to what you selected.
- Jira and Linear accounts are managed on the computer you pick in Settings, and Jira text fields and
  email links keep their formatting.
- Bots pick up older Slack replies they had missed.
- Android emulator sessions for devices that are gone are cleared, and several emulator errors now
  say how to recover.

### Removed

- Custom commands are no longer an option for dictation cleanup.

### Security

- Dictation cleanup now runs with no agent tools. If it can't run that way, you get your original
  text.
- Connecting a bot to Slack now checks the owner's workspace and tells you what the token can access.
- MCP delivery follows Claude's managed policy and keeps server details out of connection errors.
- The external skill installer asks you to review changes before it replaces files.
- Only the desktop app's own window can check or change computer use permissions, and released builds
  verify who is connecting to the computer use helper.

## [2026.1210.5] - 2026-12-10

### Added

- You can run a pipeline on a single worktree without building a workstream first: right-click the
  worktree and pick **Run pipeline…**, or use `quirky pipeline run`. The worktree row shows the
  stage and any decision waiting on you, and **Pipeline runs** lists past runs. Each worktree can
  have one active run, and a worktree that's already in a workstream can't start one.
- In Claude, Codex and Antigravity chats, you can pick another saved account on the host running the
  chat, and your next message uses it once the chat is idle. After a usage limit, **Continue**
  resumes the same conversation without sending your draft. Quirky never switches or continues on
  its own.
- Chat approvals and questions now show up in the phone's **Needs you** tab, and you can answer them
  there. An approval given from the phone covers only that one request.
- You can rewind a chat from the phone to put an earlier prompt back in your draft. This leaves
  workspace files alone.
- Phone chat now follows your desktop's follow-up setting, and holding **Send** lets you queue or
  steer a single message. It also shows the latest plan and context usage, can attach long clipboard
  text as a file, and opens usage and MCP screens from `/usage` and `/mcp`. In the phone's web view
  you can quote a selected passage.
- Claude's suggested next message appears in phone chat. Tap it or swipe right to put it in an empty
  draft, then send it when you're ready.
- Phone History can be filtered by agent and sorted by last activity or creation time. You can hand
  a saved session to another agent, copy it into a new CLI, or continue a local Pi session in Chat.
- Workspaces on the phone have an Items view for linked tasks, reviews and notes. The iOS app icon
  counts unread workspaces, and Usage shows the providers each connected host reports.
- You can create group folder workspaces from the phone, swipe a workspace to pin it or mark it read
  or unread, and mute its notifications.

### Changed

- Removing a workspace from the phone shows you the archive command to review first, and a worktree
  with uncommitted changes asks again before they're discarded. Removing a folder workspace leaves
  the directory on disk.
- The phone's web version is smaller because it loads its startup code only once.

### Security

- Antigravity chats now hide and reject `/permissions`, `/config` and `/settings`, which could change
  approval settings in a running chat.

## [2026.1210.4] - 2026-12-10

### Changed

- Quirky has a new Q logo across the app icon, menu bar icon, and mobile app. The old
  watercolor app icon option has been removed and falls back to classic.
- Quirky now requires macOS 13.4 or later.
- Going back to an earlier release isn't supported. The updater refuses builds with an older
  terminal service, an older Quirky can't write to chats that have used the new message queue, and
  profile data is stored in a new way.
- Terminals now run under a helper called Quirky Agents, which has its own macOS permissions, so
  macOS may ask for folder access again. If your terminals need Full Disk Access, add
  `Quirky.app/Contents/Helpers/Quirky Agents.app` to it. Terminals that are already open keep
  running.
- The window has a new layout that replaces the old sidebars, with no setting to switch back. Icon
  stripes on both sides open tools in six resizable slots, and Tasks, Automations, Artifacts,
  Skills, Plugins and Mobile open as full pages. Sidebar widths, the open right-hand panel and
  hidden items carry over. Right-click an icon to move or hide it.
- On-device dictation uses a new speech engine, so download your speech models again in Voice
  settings.
- Claude, Codex, Grok, OpenCode and OMP chats that are working on desktop now keep going when
  Quirky restarts or updates.
- Send all combines compatible queued messages into one turn. Each queued message keeps the agent
  and options you picked for it, and follow-ups are held if a turn fails.
- Finished orchestration workers now close automatically unless kept open. The workstream dashboard
  shows the countdown and lets you choose **Keep open**.
- Finished orchestration history is now deleted a day after its last activity (the first cleanup
  keeps a week). Runs owned by a workstream or still used by an open terminal are kept. To keep
  everything, turn off "Clear finished orchestration history" in Settings > Agent Orchestration.
- Orchestration workers that get a new worktree now skip the repository's setup script unless you
  pass `--setup run`. Coordinators are woken when there's mail, and stalled workers are detected
  from their activity.
- Check your scripts, because some CLI input is now refused: values on on/off flags (except
  `--json=false` and `--help=false`), `orchestration ask` timeouts over 30 minutes, unknown
  automation time zones and unsupported schedules, and `current` or `active` in
  `quirky worktree rm`. Linear list commands now return everything when you omit `--limit`.
- The headless `quirky serve` server now listens only on its own machine unless you pass `--bind`
  or `--mobile-pairing`, and refuses new setups from public internet addresses unless you allow
  them.
- Unused pairing codes now expire, after 10 minutes for phones and 1 hour for computers. Once a
  device has signed in with the newer encryption, an older version of Quirky on it may be refused.
- Merging is refused if the pull request or merge request has new commits since the version you
  were shown. Push and Force Push no longer write a branch that tracks `upstream/main` into `main`.
- Imported setup scripts are shown for review before they're saved, and a new workspace skips setup
  if its branch's commands differ from the ones you approved.
- Disabled agents can no longer be launched, bundled skills you haven't edited update without
  asking, and notification sounds stay quiet during a macOS Focus.
- File name and text search are now one search box in the Files panel, and Source Control lists
  untracked files under Changes.
- Settings is reorganized with better search, and Remove project moved to the bottom of Project
  Settings.
- Memory Saver is on by default and frees hidden browser pages you haven't viewed for 4 hours. If
  you never chose a browser identity, Quirky now uses Native, which can change how some sites
  behave. Both are in Settings > Browser.
- Website links open in a new browser tab next to where you clicked, Shift+Cmd+click opens them in
  your system browser, and Cmd+B toggles the left sidebar even when a web page has focus.
- Page annotation is now a single Annotate button with a movable palette. You can paste images into
  comments, and unsent notes survive restarts.
- The phone's Home is split into Feed, Usage, Automations and Settings, session tabs moved to a
  side drawer, and a new toolbar replaces the terminal key row. The phone also keeps drafts and
  queues chat messages while offline.
- Workspace tabs size to their titles, and the floating workspace has the same tabs and splits as
  the main one.
- Quirky does less work at startup and while idle.

### Added

- Kimi Code, GitHub Copilot, Cursor (with model, effort, and Fast controls), and Hermes work
  as native chats on desktop and phone.
- One picker for agent, model, effort and permissions now covers new workspaces and tabs, the
  dashboard, Source Control actions, automations, loops and Quick Commands. The phone can pick a
  terminal agent's model and effort before launch.
- Chat gained Build and Plan modes, replies to a specific message, forks from any finished reply,
  and side chats with `/btw` or `/side`. Rewinding can restore your workspace files too, can be
  undone, and now works for agents without a rewind of their own.
- Chats show opened reviews and CI results, subagent activity in a side sheet, previews and notes on
  attachments, and a marker where the context was compacted. A terminal conversation can be
  continued as a chat.
- Bots: standing workers you create from the sidebar or confirm from an avatar draft. Each keeps its
  own items, memory and schedule, and anything that needs your approval shows up in Needs you.
- A bot can be connected to Slack channels or a Gmail mailbox with credentials you supply. You
  choose who may ask it for things, and Slack replies to other people wait for your approval.
- Settings > MCP Servers keeps one list of MCP servers per computer and delivers them to Claude,
  Codex, and ACP chats as well as terminals (listing available servers before the first message on
  desktop and phone), with switches per agent and per repository.
- Antigravity chats run in isolated process homes (preferring native `agy` when supported) so
  conversation files stay separate from terminal login state.
- Chrome Web Store extensions in the built-in browser, with your approval of each one's permissions.
  You can also import history, cookies and extensions from another browser on your Mac.
- The built-in browser has a new tab page, better address suggestions, history, docked DevTools, a
  fuller right-click menu, tab muting, per-site zoom and a browser profile per project or workspace.
- Agents can work in background tabs, handle sign-in and payment popups, upload and download files,
  and read your unsent page notes.
- Pages on a paired or SSH host support annotations, find, zoom, dialogs, downloads and PDF export,
  and your phone can show the desktop's browser tabs.
- New app themes from the GitHub and VS Code palettes, and a background image behind terminals and
  chats, in Settings > Appearance.
- An Artifacts page for your local documents and artifact bundles, and a Loops panel for running
  loops across worktrees.
- Workspace Cleanup in Settings removes workspaces you're done with, using per-project rules that
  are all off by default.
- Source Control has a Git Graph, branch switching and creation, continue and abort for paused Git
  operations, a card per repository in folder workspaces, and Git blame.
- The editor can format on save and add a final newline (both off by default). SVG, image, Mermaid,
  PDF and remote media previews are better, and more languages are highlighted.
- Terminal panes show shell or agent icons and attention badges and preview pasted images. There's
  a PTYs tab in Resource Manager and a setting to limit running terminals per host.
- Name and reorder Claude and Codex accounts, save Antigravity accounts, sign in to providers on a
  paired computer, and optionally route new Codex and Antigravity terminals by remaining quota.
- Quirky can check for and update your agent CLIs on each computer.
- New CLI commands, including `quirky pair`, `quirky ports`, `quirky host rm`,
  `quirky linear connect`, and `quirky agent send`, `wait`, `models` and `installed`.
- Dictation has a floating pill with live words, custom vocabulary, a mic test, AI cleanup and an
  OpenAI-compatible cloud option. The phone can transcribe on the device.
- On the phone: search, edit and share workspace files, resolve conflicts, browse history, and
  review and merge GitHub pull requests.
- Also on the phone: add or clone projects on a computer, light and dark themes, account switching
  and Jira Cloud. It can update Quirky and agent CLIs on a computer once you turn on "Allow updates
  from paired phones" there.
- Paired servers can forward their localhost ports to your Mac, and you can open a plain SSH
  terminal when Quirky can't set up on a host.
- More Tasks filters for GitHub and GitLab, reorderable Jira columns, and Linear workspace search
  when creating a worktree.
- A Silent notification sound, per-workspace muting, and an off-by-default setting that lets an
  orchestration coordinator answer its workers' permission requests.
- An Uninstall section in Settings > Advanced, and a standalone Apple Silicon server that doesn't
  need Node (attached to the release as `quirkyd-darwin-arm64.tar.gz` when its build succeeds).

### Fixed

- `/brainstorm` now starts reliably in new, existing, and previously failed chats, and hides
  `.quirky/brainstorms/` via local Git excludes instead of editing `.gitignore`.
- Terminals restore more reliably after restarts, sleep, reconnects and updates, and many cases of
  lost keystrokes, garbled text and dead links are fixed.
- Agent status is more accurate, so subagents and side chats no longer mark the main task done or
  leave it stuck as working. Resuming agents and finding past sessions are more reliable.
- Claude leaves plan mode once you approve a plan, rewinding to a chat's first message works, and
  `@@` peer replies appear in the right turn.
- Orchestration messages are no longer typed over your unsent draft or into a permission dialog.
- Scheduled automations behave correctly across daylight saving changes and don't start while the
  Mac is only briefly awake.
- Unsaved edits stay in sync across tabs, and the rich Markdown editor no longer rewrites or loses
  content in many cases.
- Source Control no longer shows a clean workspace when reading Git status fails, and pull request
  checks and linking are more accurate.
- Fixes for GitLab, Linear and Jira. GitHub and GitLab requests now use your proxy setting.
- Deleting a workspace keeps unmerged branches and saves unpushed commits on a detached checkout to
  a new branch.
- Sites stay signed in across restarts, and pages that fail to load now say why.
- SSH and paired servers connect, reconnect and update more reliably.
- Fixed ways to lose data when a save was interrupted or something was edited from two places.
- Phone terminal scrolling, selection, copy and paste and Korean input work better, and iOS and
  Android emulators connect more reliably.
- Plugin skills now appear in the stage skill list in Settings > Pipelines.

### Security

- The built-in browser asks before a site uses your camera, microphone, location or local network.
- Newly paired devices get their own sign-in token over stronger encryption. You're told when a
  device pairs, and you can revoke it.
- Paired devices can't launch agents with Full access.
- Forwarded ports only accept connections from your own Mac account, and the browser debugging
  proxy now requires a per-session token.

## [2026.1210.3] - 2026-12-10

Not published: the build failed. Superseded by 2026.1210.4.

### Changed

- Quirky has a new Q logo across the app icon, menu bar icon, and mobile app. The old
  watercolor app icon option has been removed and falls back to classic.
- Quirky now requires macOS 13.4 or later.
- Going back to an earlier release isn't supported. The updater refuses builds with an older
  terminal service, an older Quirky can't write to chats that have used the new message queue, and
  profile data is stored in a new way.
- Terminals now run under a helper called Quirky Agents, which has its own macOS permissions, so
  macOS may ask for folder access again. If your terminals need Full Disk Access, add
  `Quirky.app/Contents/Helpers/Quirky Agents.app` to it. Terminals that are already open keep
  running.
- The window has a new layout that replaces the old sidebars, with no setting to switch back. Icon
  stripes on both sides open tools in six resizable slots, and Tasks, Automations, Artifacts,
  Skills, Plugins and Mobile open as full pages. Sidebar widths, the open right-hand panel and
  hidden items carry over. Right-click an icon to move or hide it.
- On-device dictation uses a new speech engine, so download your speech models again in Voice
  settings.
- Claude, Codex, Grok, OpenCode and OMP chats that are working on desktop now keep going when
  Quirky restarts or updates.
- Send all combines compatible queued messages into one turn. Each queued message keeps the agent
  and options you picked for it, and follow-ups are held if a turn fails.
- Finished orchestration workers now close automatically unless kept open. The workstream dashboard
  shows the countdown and lets you choose **Keep open**.
- Finished orchestration history is now deleted a day after its last activity (the first cleanup
  keeps a week). Runs owned by a workstream or still used by an open terminal are kept. To keep
  everything, turn off "Clear finished orchestration history" in Settings > Agent Orchestration.
- Orchestration workers that get a new worktree now skip the repository's setup script unless you
  pass `--setup run`. Coordinators are woken when there's mail, and stalled workers are detected
  from their activity.
- Check your scripts, because some CLI input is now refused: values on on/off flags (except
  `--json=false` and `--help=false`), `orchestration ask` timeouts over 30 minutes, unknown
  automation time zones and unsupported schedules, and `current` or `active` in
  `quirky worktree rm`. Linear list commands now return everything when you omit `--limit`.
- The headless `quirky serve` server now listens only on its own machine unless you pass `--bind`
  or `--mobile-pairing`, and refuses new setups from public internet addresses unless you allow
  them.
- Unused pairing codes now expire, after 10 minutes for phones and 1 hour for computers. Once a
  device has signed in with the newer encryption, an older version of Quirky on it may be refused.
- Merging is refused if the pull request or merge request has new commits since the version you
  were shown. Push and Force Push no longer write a branch that tracks `upstream/main` into `main`.
- Imported setup scripts are shown for review before they're saved, and a new workspace skips setup
  if its branch's commands differ from the ones you approved.
- Disabled agents can no longer be launched, bundled skills you haven't edited update without
  asking, and notification sounds stay quiet during a macOS Focus.
- File name and text search are now one search box in the Files panel, and Source Control lists
  untracked files under Changes.
- Settings is reorganized with better search, and Remove project moved to the bottom of Project
  Settings.
- Memory Saver is on by default and frees hidden browser pages you haven't viewed for 4 hours. If
  you never chose a browser identity, Quirky now uses Native, which can change how some sites
  behave. Both are in Settings > Browser.
- Website links open in a new browser tab next to where you clicked, Shift+Cmd+click opens them in
  your system browser, and Cmd+B toggles the left sidebar even when a web page has focus.
- Page annotation is now a single Annotate button with a movable palette. You can paste images into
  comments, and unsent notes survive restarts.
- The phone's Home is split into Feed, Usage, Automations and Settings, session tabs moved to a
  side drawer, and a new toolbar replaces the terminal key row. The phone also keeps drafts and
  queues chat messages while offline.
- Workspace tabs size to their titles, and the floating workspace has the same tabs and splits as
  the main one.
- Quirky does less work at startup and while idle.

### Added

- Kimi Code, GitHub Copilot, Cursor (with model, effort, and Fast controls), and Hermes work
  as native chats on desktop and phone.
- One picker for agent, model, effort and permissions now covers new workspaces and tabs, the
  dashboard, Source Control actions, automations, loops and Quick Commands. The phone can pick a
  terminal agent's model and effort before launch.
- Chat gained Build and Plan modes, replies to a specific message, forks from any finished reply,
  and side chats with `/btw` or `/side`. Rewinding can restore your workspace files too, can be
  undone, and now works for agents without a rewind of their own.
- Chats show opened reviews and CI results, subagent activity in a side sheet, previews and notes on
  attachments, and a marker where the context was compacted. A terminal conversation can be
  continued as a chat.
- Bots: standing workers you create from the sidebar or confirm from an avatar draft. Each keeps its
  own items, memory and schedule, and anything that needs your approval shows up in Needs you.
- A bot can be connected to Slack channels or a Gmail mailbox with credentials you supply. You
  choose who may ask it for things, and Slack replies to other people wait for your approval.
- Settings > MCP Servers keeps one list of MCP servers per computer and hands them to Claude and
  Codex terminals, with switches per agent and per repository.
- Chrome Web Store extensions in the built-in browser, with your approval of each one's permissions.
  You can also import history, cookies and extensions from another browser on your Mac.
- The built-in browser has a new tab page, better address suggestions, history, docked DevTools, a
  fuller right-click menu, tab muting, per-site zoom and a browser profile per project or workspace.
- Agents can work in background tabs, handle sign-in and payment popups, upload and download files,
  and read your unsent page notes.
- Pages on a paired or SSH host support annotations, find, zoom, dialogs, downloads and PDF export,
  and your phone can show the desktop's browser tabs.
- New app themes from the GitHub and VS Code palettes, and a background image behind terminals and
  chats, in Settings > Appearance.
- An Artifacts page for your local documents and artifact bundles, and a Loops panel for running
  loops across worktrees.
- Workspace Cleanup in Settings removes workspaces you're done with, using per-project rules that
  are all off by default.
- Source Control has a Git Graph, branch switching and creation, continue and abort for paused Git
  operations, a card per repository in folder workspaces, and Git blame.
- The editor can format on save and add a final newline (both off by default). SVG, image, Mermaid,
  PDF and remote media previews are better, and more languages are highlighted.
- Terminal panes show shell or agent icons and attention badges and preview pasted images. There's
  a PTYs tab in Resource Manager and a setting to limit running terminals per host.
- Name and reorder Claude and Codex accounts, save Antigravity accounts, sign in to providers on a
  paired computer, and optionally route new Codex and Antigravity terminals by remaining quota.
- Quirky can check for and update your agent CLIs on each computer.
- New CLI commands, including `quirky pair`, `quirky ports`, `quirky host rm`,
  `quirky linear connect`, and `quirky agent send`, `wait`, `models` and `installed`.
- Dictation has a floating pill with live words, custom vocabulary, a mic test, AI cleanup and an
  OpenAI-compatible cloud option. The phone can transcribe on the device.
- On the phone: search, edit and share workspace files, resolve conflicts, browse history, and
  review and merge GitHub pull requests.
- Also on the phone: add or clone projects on a computer, light and dark themes, account switching
  and Jira Cloud. It can update Quirky and agent CLIs on a computer once you turn on "Allow updates
  from paired phones" there.
- Paired servers can forward their localhost ports to your Mac, and you can open a plain SSH
  terminal when Quirky can't set up on a host.
- More Tasks filters for GitHub and GitLab, reorderable Jira columns, and Linear workspace search
  when creating a worktree.
- A Silent notification sound, per-workspace muting, and an off-by-default setting that lets an
  orchestration coordinator answer its workers' permission requests.
- An Uninstall section in Settings > Advanced, and a standalone Apple Silicon server that doesn't
  need Node (attached to the release as `quirkyd-darwin-arm64.tar.gz` when its build succeeds).

### Fixed

- `/brainstorm` now starts reliably in new, existing, and previously failed chats, and hides
  `.quirky/brainstorms/` via local Git excludes instead of editing `.gitignore`.
- Terminals restore more reliably after restarts, sleep, reconnects and updates, and many cases of
  lost keystrokes, garbled text and dead links are fixed.
- Agent status is more accurate, so subagents and side chats no longer mark the main task done or
  leave it stuck as working. Resuming agents and finding past sessions are more reliable.
- Claude leaves plan mode once you approve a plan, rewinding to a chat's first message works, and
  `@@` peer replies appear in the right turn.
- Orchestration messages are no longer typed over your unsent draft or into a permission dialog.
- Scheduled automations behave correctly across daylight saving changes and don't start while the
  Mac is only briefly awake.
- Unsaved edits stay in sync across tabs, and the rich Markdown editor no longer rewrites or loses
  content in many cases.
- Source Control no longer shows a clean workspace when reading Git status fails, and pull request
  checks and linking are more accurate.
- Fixes for GitLab, Linear and Jira. GitHub and GitLab requests now use your proxy setting.
- Deleting a workspace keeps unmerged branches and saves unpushed commits on a detached checkout to
  a new branch.
- Sites stay signed in across restarts, and pages that fail to load now say why.
- SSH and paired servers connect, reconnect and update more reliably.
- Fixed ways to lose data when a save was interrupted or something was edited from two places.
- Phone terminal scrolling, selection, copy and paste and Korean input work better, and iOS and
  Android emulators connect more reliably.
- Plugin skills now appear in the stage skill list in Settings > Pipelines.

### Security

- The built-in browser asks before a site uses your camera, microphone, location or local network.
- Newly paired devices get their own sign-in token over stronger encryption. You're told when a
  device pairs, and you can revoke it.
- Paired devices can't launch agents with Full access.
- Forwarded ports only accept connections from your own Mac account, and the browser debugging
  proxy now requires a per-session token.

## [2026.1210.2] - 2026-12-10

Not published: the build failed. Superseded by 2026.1210.3.

### Changed

- Quirky has a new Q logo across the app icon, menu bar icon, and mobile app. The old
  watercolor app icon option has been removed and falls back to classic.
- Quirky now requires macOS 13.4 or later.
- Going back to an earlier release isn't supported. The updater refuses builds with an older
  terminal service, an older Quirky can't write to chats that have used the new message queue, and
  profile data is stored in a new way.
- Terminals now run under a helper called Quirky Agents, which has its own macOS permissions, so
  macOS may ask for folder access again. If your terminals need Full Disk Access, add
  `Quirky.app/Contents/Helpers/Quirky Agents.app` to it. Terminals that are already open keep
  running.
- The window has a new layout that replaces the old sidebars, with no setting to switch back. Icon
  stripes on both sides open tools in six resizable slots, and Tasks, Automations, Artifacts,
  Skills, Plugins and Mobile open as full pages. Sidebar widths, the open right-hand panel and
  hidden items carry over. Right-click an icon to move or hide it.
- On-device dictation uses a new speech engine, so download your speech models again in Voice
  settings.
- Claude, Codex, Grok, OpenCode and OMP chats that are working on desktop now keep going when
  Quirky restarts or updates.
- Send all combines compatible queued messages into one turn. Each queued message keeps the agent
  and options you picked for it, and follow-ups are held if a turn fails.
- Finished orchestration workers now close automatically unless kept open. The workstream dashboard
  shows the countdown and lets you choose **Keep open**.
- Finished orchestration history is now deleted a day after its last activity (the first cleanup
  keeps a week). Runs owned by a workstream or still used by an open terminal are kept. To keep
  everything, turn off "Clear finished orchestration history" in Settings > Agent Orchestration.
- Orchestration workers that get a new worktree now skip the repository's setup script unless you
  pass `--setup run`. Coordinators are woken when there's mail, and stalled workers are detected
  from their activity.
- Check your scripts, because some CLI input is now refused: values on on/off flags (except
  `--json=false` and `--help=false`), `orchestration ask` timeouts over 30 minutes, unknown
  automation time zones and unsupported schedules, and `current` or `active` in
  `quirky worktree rm`. Linear list commands now return everything when you omit `--limit`.
- The headless `quirky serve` server now listens only on its own machine unless you pass `--bind`
  or `--mobile-pairing`, and refuses new setups from public internet addresses unless you allow
  them.
- Unused pairing codes now expire, after 10 minutes for phones and 1 hour for computers. Once a
  device has signed in with the newer encryption, an older version of Quirky on it may be refused.
- Merging is refused if the pull request or merge request has new commits since the version you
  were shown. Push and Force Push no longer write a branch that tracks `upstream/main` into `main`.
- Imported setup scripts are shown for review before they're saved, and a new workspace skips setup
  if its branch's commands differ from the ones you approved.
- Disabled agents can no longer be launched, bundled skills you haven't edited update without
  asking, and notification sounds stay quiet during a macOS Focus.
- File name and text search are now one search box in the Files panel, and Source Control lists
  untracked files under Changes.
- Settings is reorganized with better search, and Remove project moved to the bottom of Project
  Settings.
- Memory Saver is on by default and frees hidden browser pages you haven't viewed for 4 hours. If
  you never chose a browser identity, Quirky now uses Native, which can change how some sites
  behave. Both are in Settings > Browser.
- Website links open in a new browser tab next to where you clicked, Shift+Cmd+click opens them in
  your system browser, and Cmd+B toggles the left sidebar even when a web page has focus.
- Page annotation is now a single Annotate button with a movable palette. You can paste images into
  comments, and unsent notes survive restarts.
- The phone's Home is split into Feed, Usage, Automations and Settings, session tabs moved to a
  side drawer, and a new toolbar replaces the terminal key row. The phone also keeps drafts and
  queues chat messages while offline.
- Workspace tabs size to their titles, and the floating workspace has the same tabs and splits as
  the main one.
- Quirky does less work at startup and while idle.

### Added

- Kimi Code and GitHub Copilot work as native chats on desktop and phone.
- One picker for agent, model, effort and permissions now covers new workspaces and tabs, the
  dashboard, Source Control actions, automations, loops and Quick Commands. The phone can pick a
  terminal agent's model and effort before launch.
- Chat gained Build and Plan modes, replies to a specific message, forks from any finished reply,
  and side chats with `/btw` or `/side`. Rewinding can restore your workspace files too, can be
  undone, and now works for agents without a rewind of their own.
- Chats show opened reviews and CI results, subagent activity in a side sheet, previews and notes on
  attachments, and a marker where the context was compacted. A terminal conversation can be
  continued as a chat.
- Bots: standing workers you create from the sidebar or confirm from an avatar draft. Each keeps its
  own items, memory and schedule, and anything that needs your approval shows up in Needs you.
- A bot can be connected to Slack channels or a Gmail mailbox with credentials you supply. You
  choose who may ask it for things, and Slack replies to other people wait for your approval.
- Settings > MCP Servers keeps one list of MCP servers per computer and hands them to Claude and
  Codex terminals, with switches per agent and per repository.
- Chrome Web Store extensions in the built-in browser, with your approval of each one's permissions.
  You can also import history, cookies and extensions from another browser on your Mac.
- The built-in browser has a new tab page, better address suggestions, history, docked DevTools, a
  fuller right-click menu, tab muting, per-site zoom and a browser profile per project or workspace.
- Agents can work in background tabs, handle sign-in and payment popups, upload and download files,
  and read your unsent page notes.
- Pages on a paired or SSH host support annotations, find, zoom, dialogs, downloads and PDF export,
  and your phone can show the desktop's browser tabs.
- New app themes from the GitHub and VS Code palettes, and a background image behind terminals and
  chats, in Settings > Appearance.
- An Artifacts page for your local documents and artifact bundles, and a Loops panel for running
  loops across worktrees.
- Workspace Cleanup in Settings removes workspaces you're done with, using per-project rules that
  are all off by default.
- Source Control has a Git Graph, branch switching and creation, continue and abort for paused Git
  operations, a card per repository in folder workspaces, and Git blame.
- The editor can format on save and add a final newline (both off by default). SVG, image, Mermaid,
  PDF and remote media previews are better, and more languages are highlighted.
- Terminal panes show shell or agent icons and attention badges and preview pasted images. There's
  a PTYs tab in Resource Manager and a setting to limit running terminals per host.
- Name and reorder Claude and Codex accounts, save Antigravity accounts, sign in to providers on a
  paired computer, and optionally route new Codex and Antigravity terminals by remaining quota.
- Quirky can check for and update your agent CLIs on each computer.
- New CLI commands, including `quirky pair`, `quirky ports`, `quirky host rm`,
  `quirky linear connect`, and `quirky agent send`, `wait`, `models` and `installed`.
- Dictation has a floating pill with live words, custom vocabulary, a mic test, AI cleanup and an
  OpenAI-compatible cloud option. The phone can transcribe on the device.
- On the phone: search, edit and share workspace files, resolve conflicts, browse history, and
  review and merge GitHub pull requests.
- Also on the phone: add or clone projects on a computer, light and dark themes, account switching
  and Jira Cloud. It can update Quirky and agent CLIs on a computer once you turn on "Allow updates
  from paired phones" there.
- Paired servers can forward their localhost ports to your Mac, and you can open a plain SSH
  terminal when Quirky can't set up on a host.
- More Tasks filters for GitHub and GitLab, reorderable Jira columns, and Linear workspace search
  when creating a worktree.
- A Silent notification sound, per-workspace muting, and an off-by-default setting that lets an
  orchestration coordinator answer its workers' permission requests.
- An Uninstall section in Settings > Advanced, and a standalone Apple Silicon server that doesn't
  need Node (attached to the release as `quirkyd-darwin-arm64.tar.gz` when its build succeeds).

### Fixed

- `/brainstorm` now starts reliably in new, existing, and previously failed chats, and hides
  `.quirky/brainstorms/` via local Git excludes instead of editing `.gitignore`.
- Terminals restore more reliably after restarts, sleep, reconnects and updates, and many cases of
  lost keystrokes, garbled text and dead links are fixed.
- Agent status is more accurate, so subagents and side chats no longer mark the main task done or
  leave it stuck as working. Resuming agents and finding past sessions are more reliable.
- Claude leaves plan mode once you approve a plan, rewinding to a chat's first message works, and
  `@@` peer replies appear in the right turn.
- Orchestration messages are no longer typed over your unsent draft or into a permission dialog.
- Scheduled automations behave correctly across daylight saving changes and don't start while the
  Mac is only briefly awake.
- Unsaved edits stay in sync across tabs, and the rich Markdown editor no longer rewrites or loses
  content in many cases.
- Source Control no longer shows a clean workspace when reading Git status fails, and pull request
  checks and linking are more accurate.
- Fixes for GitLab, Linear and Jira. GitHub and GitLab requests now use your proxy setting.
- Deleting a workspace keeps unmerged branches and saves unpushed commits on a detached checkout to
  a new branch.
- Sites stay signed in across restarts, and pages that fail to load now say why.
- SSH and paired servers connect, reconnect and update more reliably.
- Fixed ways to lose data when a save was interrupted or something was edited from two places.
- Phone terminal scrolling, selection, copy and paste and Korean input work better, and iOS and
  Android emulators connect more reliably.
- Plugin skills now appear in the stage skill list in Settings > Pipelines.

### Security

- The built-in browser asks before a site uses your camera, microphone, location or local network.
- Newly paired devices get their own sign-in token over stronger encryption. You're told when a
  device pairs, and you can revoke it.
- Paired devices can't launch agents with Full access.
- Forwarded ports only accept connections from your own Mac account, and the browser debugging
  proxy now requires a per-session token.

## [2026.1210.1] - 2026-12-10

Not published: the build failed. Superseded by 2026.1210.2.

### Changed

- Quirky now requires macOS 13.4 or later.
- Going back to an earlier release isn't supported. The updater refuses builds with an older
  terminal service, an older Quirky can't write to chats that have used the new message queue, and
  profile data is stored in a new way.
- Terminals now run under a helper called Quirky Agents, which has its own macOS permissions, so
  macOS may ask for folder access again. If your terminals need Full Disk Access, add
  `Quirky.app/Contents/Helpers/Quirky Agents.app` to it. Terminals that are already open keep
  running.
- The window has a new layout that replaces the old sidebars, with no setting to switch back. Icon
  stripes on both sides open tools in six resizable slots, and Tasks, Automations, Artifacts,
  Skills, Plugins and Mobile open as full pages. Sidebar widths, the open right-hand panel and
  hidden items carry over. Right-click an icon to move or hide it.
- On-device dictation uses a new speech engine, so download your speech models again in Voice
  settings.
- Claude, Codex, Grok, OpenCode and OMP chats that are working on desktop now keep going when
  Quirky restarts or updates.
- Send all combines compatible queued messages into one turn. Each queued message keeps the agent
  and options you picked for it, and follow-ups are held if a turn fails.
- Finished orchestration workers now close automatically unless kept open. The workstream dashboard
  shows the countdown and lets you choose **Keep open**.
- Finished orchestration history is now deleted a day after its last activity (the first cleanup
  keeps a week). Runs owned by a workstream or still used by an open terminal are kept. To keep
  everything, turn off "Clear finished orchestration history" in Settings > Agent Orchestration.
- Orchestration workers that get a new worktree now skip the repository's setup script unless you
  pass `--setup run`. Coordinators are woken when there's mail, and stalled workers are detected
  from their activity.
- Check your scripts, because some CLI input is now refused: values on on/off flags (except
  `--json=false` and `--help=false`), `orchestration ask` timeouts over 30 minutes, unknown
  automation time zones and unsupported schedules, and `current` or `active` in
  `quirky worktree rm`. Linear list commands now return everything when you omit `--limit`.
- The headless `quirky serve` server now listens only on its own machine unless you pass `--bind`
  or `--mobile-pairing`, and refuses new setups from public internet addresses unless you allow
  them.
- Unused pairing codes now expire, after 10 minutes for phones and 1 hour for computers. Once a
  device has signed in with the newer encryption, an older version of Quirky on it may be refused.
- Merging is refused if the pull request or merge request has new commits since the version you
  were shown. Push and Force Push no longer write a branch that tracks `upstream/main` into `main`.
- Imported setup scripts are shown for review before they're saved, and a new workspace skips setup
  if its branch's commands differ from the ones you approved.
- Disabled agents can no longer be launched, bundled skills you haven't edited update without
  asking, and notification sounds stay quiet during a macOS Focus.
- File name and text search are now one search box in the Files panel, and Source Control lists
  untracked files under Changes.
- Settings is reorganized with better search, and Remove project moved to the bottom of Project
  Settings.
- Memory Saver is on by default and frees hidden browser pages you haven't viewed for 4 hours. If
  you never chose a browser identity, Quirky now uses Native, which can change how some sites
  behave. Both are in Settings > Browser.
- Website links open in a new browser tab next to where you clicked, Shift+Cmd+click opens them in
  your system browser, and Cmd+B toggles the left sidebar even when a web page has focus.
- Page annotation is now a single Annotate button with a movable palette. You can paste images into
  comments, and unsent notes survive restarts.
- The phone's Home is split into Feed, Usage, Automations and Settings, session tabs moved to a
  side drawer, and a new toolbar replaces the terminal key row. The phone also keeps drafts and
  queues chat messages while offline.
- Workspace tabs size to their titles, and the floating workspace has the same tabs and splits as
  the main one.
- Quirky does less work at startup and while idle.

### Added

- Kimi Code and GitHub Copilot work as native chats on desktop and phone.
- One picker for agent, model, effort and permissions now covers new workspaces and tabs, the
  dashboard, Source Control actions, automations, loops and Quick Commands. The phone can pick a
  terminal agent's model and effort before launch.
- Chat gained Build and Plan modes, replies to a specific message, forks from any finished reply,
  and side chats with `/btw` or `/side`. Rewinding can restore your workspace files too, can be
  undone, and now works for agents without a rewind of their own.
- Chats show opened reviews and CI results, subagent activity in a side sheet, previews and notes on
  attachments, and a marker where the context was compacted. A terminal conversation can be
  continued as a chat.
- Bots: standing workers you create from the sidebar or confirm from an avatar draft. Each keeps its
  own items, memory and schedule, and anything that needs your approval shows up in Needs you.
- A bot can be connected to Slack channels or a Gmail mailbox with credentials you supply. You
  choose who may ask it for things, and Slack replies to other people wait for your approval.
- Settings > MCP Servers keeps one list of MCP servers per computer and hands them to Claude and
  Codex terminals, with switches per agent and per repository.
- Chrome Web Store extensions in the built-in browser, with your approval of each one's permissions.
  You can also import history, cookies and extensions from another browser on your Mac.
- The built-in browser has a new tab page, better address suggestions, history, docked DevTools, a
  fuller right-click menu, tab muting, per-site zoom and a browser profile per project or workspace.
- Agents can work in background tabs, handle sign-in and payment popups, upload and download files,
  and read your unsent page notes.
- Pages on a paired or SSH host support annotations, find, zoom, dialogs, downloads and PDF export,
  and your phone can show the desktop's browser tabs.
- New app themes from the GitHub and VS Code palettes, and a background image behind terminals and
  chats, in Settings > Appearance.
- An Artifacts page for your local documents and artifact bundles, and a Loops panel for running
  loops across worktrees.
- Workspace Cleanup in Settings removes workspaces you're done with, using per-project rules that
  are all off by default.
- Source Control has a Git Graph, branch switching and creation, continue and abort for paused Git
  operations, a card per repository in folder workspaces, and Git blame.
- The editor can format on save and add a final newline (both off by default). SVG, image, Mermaid,
  PDF and remote media previews are better, and more languages are highlighted.
- Terminal panes show shell or agent icons and attention badges and preview pasted images. There's
  a PTYs tab in Resource Manager and a setting to limit running terminals per host.
- Name and reorder Claude and Codex accounts, save Antigravity accounts, sign in to providers on a
  paired computer, and optionally route new Codex and Antigravity terminals by remaining quota.
- Quirky can check for and update your agent CLIs on each computer.
- New CLI commands, including `quirky pair`, `quirky ports`, `quirky host rm`,
  `quirky linear connect`, and `quirky agent send`, `wait`, `models` and `installed`.
- Dictation has a floating pill with live words, custom vocabulary, a mic test, AI cleanup and an
  OpenAI-compatible cloud option. The phone can transcribe on the device.
- On the phone: search, edit and share workspace files, resolve conflicts, browse history, and
  review and merge GitHub pull requests.
- Also on the phone: add or clone projects on a computer, light and dark themes, account switching
  and Jira Cloud. It can update Quirky and agent CLIs on a computer once you turn on "Allow updates
  from paired phones" there.
- Paired servers can forward their localhost ports to your Mac, and you can open a plain SSH
  terminal when Quirky can't set up on a host.
- More Tasks filters for GitHub and GitLab, reorderable Jira columns, and Linear workspace search
  when creating a worktree.
- A Silent notification sound, per-workspace muting, and an off-by-default setting that lets an
  orchestration coordinator answer its workers' permission requests.
- An Uninstall section in Settings > Advanced, and a standalone Apple Silicon server that doesn't
  need Node (attached to the release as `quirkyd-darwin-arm64.tar.gz` when its build succeeds).

### Fixed

- Terminals restore more reliably after restarts, sleep, reconnects and updates, and many cases of
  lost keystrokes, garbled text and dead links are fixed.
- Agent status is more accurate, so subagents and side chats no longer mark the main task done or
  leave it stuck as working. Resuming agents and finding past sessions are more reliable.
- Claude leaves plan mode once you approve a plan, rewinding to a chat's first message works, and
  `@@` peer replies appear in the right turn.
- Orchestration messages are no longer typed over your unsent draft or into a permission dialog.
- Scheduled automations behave correctly across daylight saving changes and don't start while the
  Mac is only briefly awake.
- Unsaved edits stay in sync across tabs, and the rich Markdown editor no longer rewrites or loses
  content in many cases.
- Source Control no longer shows a clean workspace when reading Git status fails, and pull request
  checks and linking are more accurate.
- Fixes for GitLab, Linear and Jira. GitHub and GitLab requests now use your proxy setting.
- Deleting a workspace keeps unmerged branches and saves unpushed commits on a detached checkout to
  a new branch.
- Sites stay signed in across restarts, and pages that fail to load now say why.
- SSH and paired servers connect, reconnect and update more reliably.
- Fixed ways to lose data when a save was interrupted or something was edited from two places.
- Phone terminal scrolling, selection, copy and paste and Korean input work better, and iOS and
  Android emulators connect more reliably.
- Plugin skills now appear in the stage skill list in Settings > Pipelines.

### Security

- The built-in browser asks before a site uses your camera, microphone, location or local network.
- Newly paired devices get their own sign-in token over stronger encryption. You're told when a
  device pairs, and you can revoke it.
- Paired devices can't launch agents with Full access.
- Forwarded ports only accept connections from your own Mac account, and the browser debugging
  proxy now requires a per-session token.

## [2026.1210.0] - 2026-12-10

Not published: the build failed. Superseded by 2026.1210.1.

### Changed

- Quirky now requires macOS 13.4 or later.
- Going back to an earlier release isn't supported. The updater refuses builds with an older
  terminal service, an older Quirky can't write to chats that have used the new message queue, and
  profile data is stored in a new way.
- Terminals now run under a helper called Quirky Agents, which has its own macOS permissions, so
  macOS may ask for folder access again. If your terminals need Full Disk Access, add
  `Quirky.app/Contents/Helpers/Quirky Agents.app` to it. Terminals that are already open keep
  running.
- The window has a new layout that replaces the old sidebars, with no setting to switch back. Icon
  stripes on both sides open tools in six resizable slots, and Tasks, Automations, Artifacts,
  Skills, Plugins and Mobile open as full pages. Sidebar widths, the open right-hand panel and
  hidden items carry over. Right-click an icon to move or hide it.
- On-device dictation uses a new speech engine, so download your speech models again in Voice
  settings.
- Claude, Codex, Grok, OpenCode and OMP chats that are working on desktop now keep going when
  Quirky restarts or updates.
- Send all combines compatible queued messages into one turn. Each queued message keeps the agent
  and options you picked for it, and follow-ups are held if a turn fails.
- Finished orchestration workers now close automatically unless kept open. The workstream dashboard
  shows the countdown and lets you choose **Keep open**.
- Finished orchestration history is now deleted a day after its last activity (the first cleanup
  keeps a week). Runs owned by a workstream or still used by an open terminal are kept. To keep
  everything, turn off "Clear finished orchestration history" in Settings > Agent Orchestration.
- Orchestration workers that get a new worktree now skip the repository's setup script unless you
  pass `--setup run`. Coordinators are woken when there's mail, and stalled workers are detected
  from their activity.
- Check your scripts, because some CLI input is now refused: values on on/off flags (except
  `--json=false` and `--help=false`), `orchestration ask` timeouts over 30 minutes, unknown
  automation time zones and unsupported schedules, and `current` or `active` in
  `quirky worktree rm`. Linear list commands now return everything when you omit `--limit`.
- The headless `quirky serve` server now listens only on its own machine unless you pass `--bind`
  or `--mobile-pairing`, and refuses new setups from public internet addresses unless you allow
  them.
- Unused pairing codes now expire, after 10 minutes for phones and 1 hour for computers. Once a
  device has signed in with the newer encryption, an older version of Quirky on it may be refused.
- Merging is refused if the pull request or merge request has new commits since the version you
  were shown. Push and Force Push no longer write a branch that tracks `upstream/main` into `main`.
- Imported setup scripts are shown for review before they're saved, and a new workspace skips setup
  if its branch's commands differ from the ones you approved.
- Disabled agents can no longer be launched, bundled skills you haven't edited update without
  asking, and notification sounds stay quiet during a macOS Focus.
- File name and text search are now one search box in the Files panel, and Source Control lists
  untracked files under Changes.
- Settings is reorganized with better search, and Remove project moved to the bottom of Project
  Settings.
- Memory Saver is on by default and frees hidden browser pages you haven't viewed for 4 hours. If
  you never chose a browser identity, Quirky now uses Native, which can change how some sites
  behave. Both are in Settings > Browser.
- Website links open in a new browser tab next to where you clicked, Shift+Cmd+click opens them in
  your system browser, and Cmd+B toggles the left sidebar even when a web page has focus.
- Page annotation is now a single Annotate button with a movable palette. You can paste images into
  comments, and unsent notes survive restarts.
- The phone's Home is split into Feed, Usage, Automations and Settings, session tabs moved to a
  side drawer, and a new toolbar replaces the terminal key row. The phone also keeps drafts and
  queues chat messages while offline.
- Workspace tabs size to their titles, and the floating workspace has the same tabs and splits as
  the main one.
- Quirky does less work at startup and while idle.

### Added

- Kimi Code and GitHub Copilot work as native chats on desktop and phone.
- One picker for agent, model, effort and permissions now covers new workspaces and tabs, the
  dashboard, Source Control actions, automations, loops and Quick Commands. The phone can pick a
  terminal agent's model and effort before launch.
- Chat gained Build and Plan modes, replies to a specific message, forks from any finished reply,
  and side chats with `/btw` or `/side`. Rewinding can restore your workspace files too, can be
  undone, and now works for agents without a rewind of their own.
- Chats show opened reviews and CI results, subagent activity in a side sheet, previews and notes on
  attachments, and a marker where the context was compacted. A terminal conversation can be
  continued as a chat.
- Bots: standing workers you create from the sidebar or confirm from an avatar draft. Each keeps its
  own items, memory and schedule, and anything that needs your approval shows up in Needs you.
- A bot can be connected to Slack channels or a Gmail mailbox with credentials you supply. You
  choose who may ask it for things, and Slack replies to other people wait for your approval.
- Settings > MCP Servers keeps one list of MCP servers per computer and hands them to Claude and
  Codex terminals, with switches per agent and per repository.
- Chrome Web Store extensions in the built-in browser, with your approval of each one's permissions.
  You can also import history, cookies and extensions from another browser on your Mac.
- The built-in browser has a new tab page, better address suggestions, history, docked DevTools, a
  fuller right-click menu, tab muting, per-site zoom and a browser profile per project or workspace.
- Agents can work in background tabs, handle sign-in and payment popups, upload and download files,
  and read your unsent page notes.
- Pages on a paired or SSH host support annotations, find, zoom, dialogs, downloads and PDF export,
  and your phone can show the desktop's browser tabs.
- New app themes from the GitHub and VS Code palettes, and a background image behind terminals and
  chats, in Settings > Appearance.
- An Artifacts page for your local documents and artifact bundles, and a Loops panel for running
  loops across worktrees.
- Workspace Cleanup in Settings removes workspaces you're done with, using per-project rules that
  are all off by default.
- Source Control has a Git Graph, branch switching and creation, continue and abort for paused Git
  operations, a card per repository in folder workspaces, and Git blame.
- The editor can format on save and add a final newline (both off by default). SVG, image, Mermaid,
  PDF and remote media previews are better, and more languages are highlighted.
- Terminal panes show shell or agent icons and attention badges and preview pasted images. There's
  a PTYs tab in Resource Manager and a setting to limit running terminals per host.
- Name and reorder Claude and Codex accounts, save Antigravity accounts, sign in to providers on a
  paired computer, and optionally route new Codex and Antigravity terminals by remaining quota.
- Quirky can check for and update your agent CLIs on each computer.
- New CLI commands, including `quirky pair`, `quirky ports`, `quirky host rm`,
  `quirky linear connect`, and `quirky agent send`, `wait`, `models` and `installed`.
- Dictation has a floating pill with live words, custom vocabulary, a mic test, AI cleanup and an
  OpenAI-compatible cloud option. The phone can transcribe on the device.
- On the phone: search, edit and share workspace files, resolve conflicts, browse history, and
  review and merge GitHub pull requests.
- Also on the phone: add or clone projects on a computer, light and dark themes, account switching
  and Jira Cloud. It can update Quirky and agent CLIs on a computer once you turn on "Allow updates
  from paired phones" there.
- Paired servers can forward their localhost ports to your Mac, and you can open a plain SSH
  terminal when Quirky can't set up on a host.
- More Tasks filters for GitHub and GitLab, reorderable Jira columns, and Linear workspace search
  when creating a worktree.
- A Silent notification sound, per-workspace muting, and an off-by-default setting that lets an
  orchestration coordinator answer its workers' permission requests.
- An Uninstall section in Settings > Advanced, and a standalone Apple Silicon server that doesn't
  need Node (attached to the release as `quirkyd-darwin-arm64.tar.gz` when its build succeeds).

### Fixed

- Terminals restore more reliably after restarts, sleep, reconnects and updates, and many cases of
  lost keystrokes, garbled text and dead links are fixed.
- Agent status is more accurate, so subagents and side chats no longer mark the main task done or
  leave it stuck as working. Resuming agents and finding past sessions are more reliable.
- Claude leaves plan mode once you approve a plan, rewinding to a chat's first message works, and
  `@@` peer replies appear in the right turn.
- Orchestration messages are no longer typed over your unsent draft or into a permission dialog.
- Scheduled automations behave correctly across daylight saving changes and don't start while the
  Mac is only briefly awake.
- Unsaved edits stay in sync across tabs, and the rich Markdown editor no longer rewrites or loses
  content in many cases.
- Source Control no longer shows a clean workspace when reading Git status fails, and pull request
  checks and linking are more accurate.
- Fixes for GitLab, Linear and Jira. GitHub and GitLab requests now use your proxy setting.
- Deleting a workspace keeps unmerged branches and saves unpushed commits on a detached checkout to
  a new branch.
- Sites stay signed in across restarts, and pages that fail to load now say why.
- SSH and paired servers connect, reconnect and update more reliably.
- Fixed ways to lose data when a save was interrupted or something was edited from two places.
- Phone terminal scrolling, selection, copy and paste and Korean input work better, and iOS and
  Android emulators connect more reliably.
- Plugin skills now appear in the stage skill list in Settings > Pipelines.

### Security

- The built-in browser asks before a site uses your camera, microphone, location or local network.
- Newly paired devices get their own sign-in token over stronger encryption. You're told when a
  device pairs, and you can revoke it.
- Paired devices can't launch agents with Full access.
- Forwarded ports only accept connections from your own Mac account, and the browser debugging
  proxy now requires a per-session token.

## [2026.1208.0] - 2026-12-08

### Added

- Needs you: one list of everything Quirky's work is waiting on you for, on desktop and phone, with a
  count in the title bar. It runs whether or not the avatar is on. Asks, decisions, approvals and
  native chat permission prompts can be answered from the row, and irreversible ones make you review
  them first. Updates such as failing CI or a finished agent are listed but don't count, and resolved
  items stay under Recent for 7 days.
- Workstream pipelines: apply an ordered set of stages to a workstream, each with its own agent,
  gate, rounds and limits, and Quirky holds the workstream to them. Feature and Bug starters ship
  with the app. Edit pipelines as YAML or on the Settings > Pipelines canvas, and follow stages from
  the dashboard and the phone.
- Type `@@` in a chat to ping another chat or terminal agent on the same host by its handle, and its
  reply comes back to your chat. Agents can ping each other with `quirky chat ping`. The phone shows
  pings and replies but can't send them.
- The avatar can do much more: message agents and read their chats, answer questions your rules
  cover, respond to tool approvals, coordinate work and handle housekeeping. Calls it can't trace to
  your request or a confirmed rule are held for you. The phone now tells the host which chat you're
  looking at, so the avatar doesn't talk over you.
- Antigravity can be used as a consult peer. Its edits and other writes are refused, but a
  workspace's own `.agents` hooks and MCP servers still run without asking.
- A "Close workstream…" button on the workstream dashboard.

### Changed

- Only items that need an answer alert you now.

### Fixed

- The avatar now sees every rule listed for it, including each workstream's standing rules, and is
  told when they change.
- Closing a workstream that lives on a paired host now works from both the dashboard and the sidebar.

### Removed

- The title bar asks badge, the Activity page and badge, and the Questions panel. Needs you replaces
  them.
- The agent-finished and terminal-bell notifications, along with their settings toggles.

## [2026.1207.1] - 2026-12-07

### Added

- The avatar: one always-on Claude chat for everything running in Quirky. It's off by default; turn
  it on in Settings > Avatar. It lives in a right-sidebar pane and an Avatar tab on the phone, and
  can start and steer workstreams, loops, automations, watchers and agents. While it's running,
  what needs you reaches you through it in batches, and it settles the items your rules cover.
  Destructive and irreversible actions always come to you, and it has no shell, file or web access.
- `quirky review` reads a pull request's state and checks from the command line, and merges it
  through the merge gate.
- Two workstream switches, both off by default. "Start workers without asking" covers worktrees of
  repos the workstream already works in, and "Mark PRs ready for review after QA" lets the
  orchestrator mark its draft PR ready once QA passes. Merging stays with you.
- Questions from a workstream's orchestrator or liaison now show in the sidebar, the dashboard and
  its tabs, and the phone, including when either chat is blocked waiting on you.

### Changed

- Workstream orchestrators now brief their workers more tightly: shared contracts are published
  before work fans out, workers sharing a worktree get their own files, and each round of fixes
  gets a live QA pass. Workers are told to stay open after finishing so they can be reused.

### Fixed

- A workstream orchestrator's request to start a worker outside the workstream no longer expires
  after 10 minutes. It stays open until you answer, and the orchestrator is told to retry.
- Worktrees on the workstream's base branch, or a numbered sibling of it, now count as part of the
  workstream when it starts workers.
- An idle Claude worker with terminal titles turned off is no longer treated as gone when the
  orchestrator reuses it.
- A worker stuck on its agent's update prompt now fails with a message that says so and how to get
  past it.

## [2026.1207.0] - 2026-12-07

### Added

- A native chat can now consult other models. Type `@@` followed by a peer's name, or `@@` and a
  harness and model, to get a second opinion from Claude Code, Codex or omp; the chat's own agent
  can ask too, with `quirky consult`. Each reply appears in the chat as an attributed card. Peers
  can read the workspace but never change it.
- `/debate` has the chat's agent and one peer argue a topic for a set number of rounds, then agree
  on a summary. Points they still disagree on stay marked as open until you resolve or dismiss
  them, and a finished debate can be saved as a decision.
- Settings > Peers saves named peers and sets how many consults the agent may start per message
  (3 by default; it asks you before going past that) and the default number of debate rounds. The
  phone app supports consults and debates too.

### Fixed

- A workstream orchestrator no longer stops being woken after it checks its mail without
  acknowledging it. New mail, directives and decisions now reach it, along with the command that
  releases the old batch.
- A workstream orchestrator is now told when a worker it dispatched has gone quiet for 15 minutes.
- When Quirky can't verify a workstream orchestrator's or liaison's session, it now refuses the
  call and says why, instead of treating it as coming from you or letting a gated change through.
- Issues filed from the command line by an agent are now attributed to that agent.

## [2026.1205.0] - 2026-12-05

### Changed

- Forking a Claude or Codex chat from its header now copies the conversation itself, so the new chat
  continues with the agent's own history instead of starting from a handoff. The original chat is
  left untouched, whether or not it's running.

### Fixed

- Fork in a chat's header works again. Every fork was refused with
  `agent_session_operation_invalid`, and nothing was logged about why.
- If a fork copies a conversation but the new chat can't be created, Quirky now deletes the unused
  copy where the agent supports it, so it doesn't show up as a duplicate in Agent Session History.

## [2026.1204.1] - 2026-12-04

### Added

- A workstream's liaison now writes a short summary of where things stand, what's next and any
  risks. It sits at the top of the workstream's dashboard, shows its age and which parts changed,
  can be marked as seen, and keeps a history of up to 50 versions with word-level differences. The
  liaison can write it with `quirky workstream summary set`.

### Changed

- A workstream's sidebar child row is now Dashboard. It opens one page with Dashboard, Liaison and
  Orchestrator tabs, with a message box for the liaison and a card of the workstream's docs on the
  dashboard. The liaison and orchestrator sessions no longer appear as separate tabs in the tab
  bar. The row counts what needs you first, then what's working, then what's idle.
- Quirky Mobile shows the same Dashboard, Liaison and Orchestrator views, including the summary and
  mark as seen. This needs an updated Quirky Mobile and host.

### Fixed

- Antigravity chats no longer ask you to install Antigravity on a machine that already has the
  `agy` CLI. When neither Quirky's server release nor a pinned copy is there, a chat runs on `agy`
  1.5.0 or newer, with `agy`'s own permission modes, and shares your `agy` sign-in.
- Brief, plan and log links on a remote workstream's dashboard now open on the machine that owns
  the workstream instead of this one.

## [2026.1204.0] - 2026-12-04

### Changed

- Saved worktree views now remember every Filter menu setting, including the activity window, Hide
  merged/closed reviews, Hide passing checks and Hide archived. Changing one of them inside a view
  marks it Changed, with Save and Revert, and no longer changes your other views. Views saved before
  this release open with review filters off and archived hidden, and keep Live only if they hid
  sleeping workspaces. A host that needs updating shows these four as read-only in saved views.

### Fixed

- Cmd+1–9 with the sidebar collapsed, hidden-workspace notification muting, the "hidden by sidebar
  filters" check and the child-workspaces toggle now follow the saved view on screen.
- Needs you no longer trims folder workspaces by the activity window.
- Workstream orchestrators can start workers in new worktrees again, and the worktrees a workstream
  creates now show up in its group. If adding one to the group fails, the command says so.
- Workstream orchestrators are no longer refused when they file a workstream report.
- Native chats now pick up the direnv environment of the folder they start in. Quirky never allows
  an `.envrc` for you, and it starts the chat without that environment, with a warning, if direnv is
  missing, refuses the file, fails or takes longer than 3 seconds.
- Questions asked by a native chat now reach your phone, even when the phone is the only thing
  connected that can answer. Handoff questions meant for the coordinator stay off it. This needs an
  updated Quirky Mobile.

## [2026.1203.1] - 2026-12-03

### Added

- Workstreams can have a liaison: a second agent that becomes your entry point to the workstream
  and talks to the orchestrator for you. It's on for new workstreams. For an existing one, turn it
  on from the Workstream panel.
- The liaison gathers decisions that need you into one batch with a single notification. It
  settles a decision on its own only when you already answered the same thing in that workstream,
  or a standing rule you gave it covers it, and it shows which answer or rule it relied on. Scope
  changes and anything marked irreversible always come to you. You can reopen any decision it
  settled, and the earlier answer it used is never reused.
- With the liaison on, the workstream opens on a dashboard: the liaison chat beside Decisions,
  Progress, Team and Delivery. Decision detail and Standing rules open as side sheets. Quirky
  Mobile gets a condensed version, with waiting decisions first.
- New `quirky workstream decision`, `report`, `directive` and `rule` commands give the orchestrator
  and the liaison their side of the protocol.

### Changed

- If the liaison is off or not running, decisions reach you one at a time as escalation cards in
  the orchestrator chat, as before. Clients that predate the liaison keep the previous workstream
  home.
- Answering, reopening or cancelling a decision, editing standing rules and switching the liaison
  are limited to you, on this Mac or your paired phone. Agents and command-line scripts are
  refused.

## [2026.1203.0] - 2026-12-03

### Fixed

- Deleting a workspace that failed partway, because a process kept writing into its folder, can
  now be retried. Delete removes the leftover folder Git already unregistered, as long as it is
  still the same folder. If something is still running inside it, the error names the process.
- A message drafted in the docked terminal composer before the pane's shell was replaced is held
  on its first send, with a note explaining why, so it can't go to the replacement by mistake.

## [2026.1202.2] - 2026-12-02

### Added

- Quirky issue start-work takes an optional revision check, so a workstream can't reopen an issue
  that was completed between reading it and starting work on it.

### Fixed

- Interrupting or stopping a workstream orchestrator's chat turn no longer restarts it or replaces
  it with a fresh orchestrator. The session stays idle with its conversation intact, and a real
  crash still restarts it.
- Workstream boundary approvals and worker escalations now show in the floating question stack.
  Before, they were attached to the orchestrator's chat pane, which no surface displayed, so the
  orchestrator waited 10 minutes and gave up.
- `quirky workstream log`, `milestone` and escalation answers no longer fail with
  `invalid_runtime_response` (and no longer duplicate log rows on retry). Hosts now always send a
  result, and clients accept one that is missing, so mixed versions work in both directions.
- Questions from native chats and other asks with no pane now reach the phone, in their worktree.
- The workstream panel header opens a linked Quirky issue on the Issues page.
- `worker-start --worktree new-top-level` with a repo selector that doesn't match now says the repo
  wasn't found, instead of blaming `new-top-level`.
- The Changes card in shared worktrees lists only files the turn plausibly wrote, a host crash can
  no longer leave a seeded fork without its handoff, and skill file reads are pinned to the files
  listed at launch.
- The native chat prompt-cache timer shows again in the header and the sidebar card, the transcript
  stays pinned to the bottom as it grows, and model picker captions are translated.
- A failed release mac build can be re-run cleanly, and a brief 404 right after dispatch no longer
  fails the release.
- Pairing accepts `orca://` links from hosts released before the rename, and the legacy relay
  bridge recognizes pre-rename relays again.
- Lint gates pass again, and the test sandbox image no longer copies removed packages.

## [2026.1202.1] - 2026-12-02

### Added

- Workstreams, for one task that spans repos. Start one from a name or from a Jira, Linear, GitHub,
  GitLab or Quirky issue, and an orchestrator agent creates the worktrees and worker agents it
  needs, on this machine or a connected host. Workstreams get their own sidebar section above
  Projects, with counts of workers that need you, are working or are done, and a right-panel tab
  with todos, sessions and context. You can also attach an existing worktree or folder workspace.
- The orchestrator keeps a brief, plan and decision log in the workstream's folder, wakes when a
  worker finishes, asks something or stops, and passes you the decisions it shouldn't make, with a
  notification. Quirky caps concurrent workers (4 by default) and asks you before an orchestrator's
  Quirky action changes a workspace outside its workstream. The orchestrator is instructed to open
  draft PRs only and never merge them.
- Closing a workstream shows each member's git and PR state so you choose which worktrees it
  created get removed; attached ones are only detached. Closed workstreams are archived and can be
  reopened.
- The `quirky workstream` commands list and show workstreams, manage todos, record decisions and
  milestones, attach files and escalate questions.
- The phone app lists workstreams with the same counts, opens the orchestrator chat with a strip of
  its members, and shows the docs read-only. Creating and closing workstreams stays on desktop, and
  older phone builds show the members as ordinary workspaces.

## [2026.1202.0] - 2026-12-02

### Added

- Worktree tags. Create, color, rename and delete tags from the new Tags popover or with
  `quirky tag`, then filter or group the sidebar by tag.
- Saved views. A tab strip holds All, Needs you and the views you star, and a dot marks unsaved
  changes you can save or revert.
- Needs you collects everything waiting on you, unread, or with failing checks. A badge on the
  sidebar toggle shows the count, and each agent state now has its own shape.
- Archive hides a worktree or folder workspace and puts it to sleep, and a footer points you to
  cleanup when there are worktrees ready to delete.
- Every worktree and folder workspace gets its own block of 10 ports. Setup scripts, agents and
  terminals see the first one as `PORT`, `QUIRKY_PORT` and `CONDUCTOR_PORT`, and you get a warning
  if the port range is full.
- An Auto card layout on desktop that expands cards by priority for as long as the list fits
  without scrolling.
- The phone app gets tag chips, views, tag filtering and grouping, Needs you and Archive. Creating
  and editing tags stays on desktop.
- Native chats share one skill library and one `/` menu across Claude, Codex, pi, opencode, Grok,
  OMP and Antigravity, on desktop and phone, so a skill installed for one engine works in the
  others. A "Used skill" row shows when a skill runs, and a switch on the Skills page stops a skill
  from being shared.
- Plugins can host local web apps: panels that open as workspace tabs, background services that
  Quirky starts and supervises, and links that open in a browser tab or your default app. The
  consent dialog shows each service command and the environment variable names it gets. These
  panels don't show on the phone or from a remote host yet.

### Changed

- The sidebar's options menu is now separate Display and Filter menus, with a line that says what's
  hidden and a bulk action bar when you select several worktrees.
- Hovering a worktree shows its branch, project, host, agent state in words, tags, pull request,
  last activity and port block in every card layout.
- Plugins that use the new local web app features need this release. Earlier releases report them
  as having an invalid manifest.

## [2026.1201.0] - 2026-12-01

### Fixed

- `quirky ask` now works from a native chat. Asks used to come back unavailable because a native
  chat has no terminal pane to attribute them to; they now show up in the desktop's global ask
  stack for that chat's workspace.
- Starting work from an issue on your own desktop no longer fails with an unpaired-device error.
  The same fix covers other worktree and folder-workspace creates made from the desktop.
- New brainstorm, `/brainstorm` and `quirky brainstorm` work again. The desktop host wasn't
  advertising the brainstorm capability, so all three stayed disabled.

## [2026.1130.0] - 2026-11-30

### Added

- Issues, a Linear-style tracker, replaces the ledger. Agents file what they notice, you triage it,
  and an issue can become a worktree, an agent run, and a PR that closes it on merge. Old ledger
  entries convert on first launch and keep their ids as aliases. `quirky ledger` keeps working,
  and the new `quirky issue` commands catch duplicates when you file.
- Brainstorm inside any native chat with `/brainstorm <idea>` or New brainstorm. Each step shows up
  as a card you can answer on desktop or phone, with a decisions drawer, mock and spec review, and
  a hand-off to a new worktree or the same chat.
- Switch a native chat to another engine (Claude, Codex, pi or an ACP agent) mid-session from the
  model chip. The new engine picks up from the chat's history, switching back resumes the earlier
  engine's own session, and rewind and fork work across a switch.

### Changed

- Chat is now its own entry in the New tab menu. Agent rows always open a terminal, and the Chat
  row picks its engine, model and effort inside the chat before the first send. If you had Chat UI
  on, your default becomes Chat on that engine, and a one-time notice explains the change. Chat
  providers is renamed to Chat engines.
- The native chat picker is split into separate model and mode chips on desktop, and pills on the
  phone.
- A native chat's final answer is set apart from the interim messages that came before it.
- The working indicator is a spinning blue ring again instead of a pulsing dot.

### Fixed

- Visuals that agents send with `::quirky-visual` render in the desktop chat view again.
- The agent dock above the composer hides while the turn's Agents card is on screen, instead of
  repeating it.
- Claude panes settle back to idle after an interrupt Quirky couldn't see directly, such as one
  sent while terminal titles are turned off.

## [2026.1129.1] - 2026-11-29

### Changed

- Releases are numbered by date, as `YEAR.MONTHDAY.N` (`2026.1129.1` is the second release on
  November 29, 2026).

### Fixed

- Downloaded updates no longer stall at "Downloading 100%" on macOS. Updating from 2026.1129.0 to
  this release still stalls, so install it from the release page once; later updates go through.
- Checking for updates on a prerelease build while the newest release is still publishing now says
  the release isn't available yet, instead of claiming the update server couldn't be reached.

## [2026.1129.0] - 2026-11-29

First release of Quirky 2, which continues on the Orca codebase as an independent, macOS-only app.
The v1 line is archived at the `quirky-v1-final` tag.

### Added

- A native chat view built on the agent-session engine.
- Import your Orca Dev setup (repos, worktrees, automations, hooks) on first launch, before
  onboarding. Re-running the import reports only projects it hasn't brought over yet.
- A new graphite and teal theme.
- An upstream review skill.
- A public `quirky` CLI and API that agents can drive: chat, settings, notifications, plugins,
  files, tabs, layout, and app actions, with JSON schemas and stable error and exit codes.
  Destructive or security-sensitive calls ask for your approval, and an activity trail records what
  each agent did.
- Answer `quirky ask` questions from Quirky Mobile. Paired phones get a notification when one is
  waiting.
- A list of pending asks on desktop, and the title bar jumps to an ask waiting on a background tab.

### Changed

- Quirky is now macOS only, and release builds are signed, notarized, and auto-update from this repo.
- The app, CLI, and bundled skills are renamed from Orca to Quirky. The four skills whose names
  clashed with Orca's (`computer-use`, `jira-tickets`, `linear-tickets`, `orchestration`) now carry a
  Quirky prefix, so both apps can be installed side by side.
- Quirky Mobile no longer points at Orca's store listing or servers.

### Fixed

- First launch no longer replaces Orca Dev's Claude and Codex agent hooks.
- Settings search no longer surfaces removed WSL and relay settings.
- Bash prompt marks (OSC 133) no longer emit a duplicate command-start marker on Ubuntu 26.04.
- A queued `quirky ask` question now appears once the one ahead of it is answered. Asks on a closed
  pane, or whose timer expired across a restart, no longer get stuck.
- Ask answers are no longer rejected for containing ordinary words like "pass" or "token".

### Removed

- Windows, Linux, and WSL support.
- The hosted relay and the Stably-hosted services.
- Bitbucket, Gitea, and Azure DevOps integrations.

## [2.0.0-rc.1] - 2026-11-27

Not published: the build failed. Superseded by 2026.1129.0.

First release of Quirky 2, which continues on the Orca codebase as an independent, macOS-only app.
The v1 line is archived at the `quirky-v1-final` tag.

### Added

- A native chat view built on the agent-session engine.
- Import your Orca Dev setup (repos, worktrees, automations, hooks) on first launch, before
  onboarding. Re-running the import reports only projects it hasn't brought over yet.
- A new graphite and teal theme.
- An upstream review skill.

### Changed

- Quirky is now macOS only, and release builds are signed, notarized, and auto-update from this repo.
- The app, CLI, and bundled skills are renamed from Orca to Quirky. The four skills whose names
  clashed with Orca's (`computer-use`, `jira-tickets`, `linear-tickets`, `orchestration`) now carry a
  Quirky prefix, so both apps can be installed side by side.
- Quirky Mobile no longer points at Orca's store listing or servers.

### Fixed

- First launch no longer replaces Orca Dev's Claude and Codex agent hooks.
- Settings search no longer surfaces removed WSL and relay settings.
- Bash prompt marks (OSC 133) no longer emit a duplicate command-start marker on Ubuntu 26.04.

### Removed

- Windows, Linux, and WSL support.
- The hosted relay and the Stably-hosted services.
- Bitbucket, Gitea, and Azure DevOps integrations.

## [2.0.0-rc.0] - 2026-11-26

Not published: the build failed. Superseded by 2.0.0-rc.1.

First release of Quirky 2, which continues on the Orca codebase as an independent, macOS-only app.
The v1 line is archived at the `quirky-v1-final` tag.

### Added

- A native chat view built on the agent-session engine.
- Import your Orca Dev setup (repos, worktrees, automations, hooks) on first launch, before
  onboarding. Re-running the import reports only projects it hasn't brought over yet.
- A new graphite and teal theme.
- An upstream review skill.

### Changed

- Quirky is now macOS only, and release builds are signed, notarized, and auto-update from this repo.
- The app, CLI, and bundled skills are renamed from Orca to Quirky. The four skills whose names
  clashed with Orca's (`computer-use`, `jira-tickets`, `linear-tickets`, `orchestration`) now carry a
  Quirky prefix, so both apps can be installed side by side.
- Quirky Mobile no longer points at Orca's store listing or servers.

### Fixed

- First launch no longer replaces Orca Dev's Claude and Codex agent hooks.
- Settings search no longer surfaces removed WSL and relay settings.
- Bash prompt marks (OSC 133) no longer emit a duplicate command-start marker on Ubuntu 26.04.

### Removed

- Windows, Linux, and WSL support.
- The hosted relay and the Stably-hosted services.
- Bitbucket, Gitea, and Azure DevOps integrations.

## [1.4.238-rc.0.zy02] - 2026-10-22

Synced to upstream [v1.4.237](https://github.com/stablyai/orca/releases/tag/v1.4.237).

### Fixed

- The upstream sync automation now fetches upstream's trunk by an explicit refspec, so its
  fork-commit counts and the fork's `upstream` mirror branch no longer read a stale copy of
  upstream's `main`.

## [1.4.238-rc.0.zy01] - 2026-10-22

Synced to upstream [v1.4.237](https://github.com/stablyai/orca/releases/tag/v1.4.237).

### Changed

- The upstream sync automation adds the daemon protocol-bump label when it opens a sync PR that
  moves the protocol version, and retargets an open sync PR in place when a newer stable tag fixes
  what blocked it.

### Fixed

- Fork features that hang off code upstream reworked in this release keep working: the fork's chat
  composer disables attachments while a remote chat session is still starting, native paste keeps
  the fork's focus routing and image-only fallback, the session handoff settings sit inside
  upstream's new scrolling settings page, and fork loops and the project ledger resolve a repo's
  host the way upstream's new checks expect.
- Claude Code keeps loading the fork's agent rules. Upstream removed `CLAUDE.md`; the fork keeps it.

## [1.4.234-rc.0.zy01] - 2026-10-20

Synced to upstream [v1.4.233](https://github.com/stablyai/orca/releases/tag/v1.4.233), by way of
[v1.4.232](https://github.com/stablyai/orca/releases/tag/v1.4.232).

### Added

- Typing `/resume` in a structured chat, optionally followed by a search, opens Agent Session
  History for that chat's workspace instead of sending the text to the agent. Terminal-backed
  chats and the terminal dock still pass `/resume` to the agent.

### Fixed

- Signing in from a protected artifact's share panel shows the same sign-in progress as upstream,
  with a link to copy and a way to cancel while the browser sign-in is pending.
- Fork features that hang off code upstream reworked in these releases keep working: removing a
  project still checks its ledgers, ask cards still reach the dashboard popout, and the workspace
  activity window, worktree groups, session handoff and plugin skill names follow upstream's new
  modules.
- The remote test sandbox builds again. Its image now ships upstream's new pnpm config file and
  keeps a project-local `node_modules`.

## [1.4.231-rc.0.zy03] - 2026-10-19

Synced to upstream [v1.4.230](https://github.com/stablyai/orca/releases/tag/v1.4.230), by way of
[v1.4.227](https://github.com/stablyai/orca/releases/tag/v1.4.227).

### Added

- Loops run an agent in a worktree's terminal over and over until a check command or an evaluator
  says the work is done. Pick until-done, a fixed interval, or a queue of prompts, from the + menu
  or with `orca loop`. A loop rail shows each iteration and lets you pause, steer, edit, or stop
  it, with optional caps on iterations, minutes, and cost. A loop keeps running after its tab
  closes, works over SSH, and shows its status in `worktree ps` and on mobile worktree rows.

### Changed

- Native chat code blocks now use upstream's syntax highlighter. The fork's own code-block
  coloring is gone, so inline code in chat prose no longer gets the fork's accent chip. Tool
  icons in chat keep their fork coloring.
- Pull request CI now runs only the essential gates: the fork ownership guard, lint and
  typecheck, unit tests, and cross-version wire checks. The standalone test workflows are off.
- The daily upstream sync builds on an open sync PR for an older release instead of stalling
  behind it, asks the owner when it needs a decision and waits for the answer, and checks locally
  what PR CI would reject before it pushes.

### Removed

- The fork's additions to the SSH relay are retired, because upstream replaced the relay with its
  managed remote host. Native chat transcript paging and live tail keep working for local chats.

### Fixed

- Pasting into the terminal dock's chat composer with Cmd+V, a paste event, or the app menu goes
  to the composer again, instead of to the terminal beside it.
- The hosted-review sitter now checks a pull request's conflicts against the base branch's current
  tip. It used to keep retrying a no-op merge against an old base commit after the base moved.
- The hosted-review sitter now waits for a GitHub workflow run to finish before rerunning its
  failed jobs, instead of failing on GitHub's "already running" refusal on every tick.
- Fork macOS release builds sign again. The packaged terminal host is now checked against the
  fork's own Apple signing team, not upstream's.

## [1.4.231-rc.0.zy02] - 2026-10-19

Not published: the build failed. Superseded by 1.4.231-rc.0.zy03.

Synced to upstream [v1.4.230](https://github.com/stablyai/orca/releases/tag/v1.4.230), by way of
[v1.4.227](https://github.com/stablyai/orca/releases/tag/v1.4.227).

### Changed

- Native chat code blocks now use upstream's syntax highlighter. The fork's own code-block
  coloring is gone, so inline code in chat prose no longer gets the fork's accent chip. Tool
  icons in chat keep their fork coloring.

### Removed

- The fork's additions to the SSH relay are retired, because upstream replaced the relay with its
  managed remote host. Native chat transcript paging and live tail keep working for local chats.

### Fixed

- Pasting into the terminal dock's chat composer with Cmd+V, a paste event, or the app menu goes
  to the composer again, instead of to the terminal beside it.
- The hosted-review sitter now checks a pull request's conflicts against the base branch's current
  tip. It used to keep retrying a no-op merge against an old base commit after the base moved.
- The hosted-review sitter now waits for a GitHub workflow run to finish before rerunning its
  failed jobs, instead of failing on GitHub's "already running" refusal on every tick.
- Fork macOS release builds sign again. The packaged terminal host is now checked against the
  fork's own Apple signing team, not upstream's.

## [1.4.231-rc.0.zy01] - 2026-10-19

Not published: the build failed. Superseded by 1.4.231-rc.0.zy02.

Synced to upstream [v1.4.230](https://github.com/stablyai/orca/releases/tag/v1.4.230), by way of
[v1.4.227](https://github.com/stablyai/orca/releases/tag/v1.4.227).

### Changed

- Native chat code blocks now use upstream's syntax highlighter. The fork's own code-block
  coloring is gone, so inline code in chat prose no longer gets the fork's accent chip. Tool
  icons in chat keep their fork coloring.

### Removed

- The fork's additions to the SSH relay are retired, because upstream replaced the relay with its
  managed remote host. Native chat transcript paging and live tail keep working for local chats.

### Fixed

- Pasting into the terminal dock's chat composer with Cmd+V, a paste event, or the app menu goes
  to the composer again, instead of to the terminal beside it.
- The hosted-review sitter now checks a pull request's conflicts against the base branch's current
  tip. It used to keep retrying a no-op merge against an old base commit after the base moved.
- The hosted-review sitter now waits for a GitHub workflow run to finish before rerunning its
  failed jobs, instead of failing on GitHub's "already running" refusal on every tick.

## [1.4.225-rc.0.zy03] - 2026-10-14

Synced to upstream [v1.4.224](https://github.com/stablyai/orca/releases/tag/v1.4.224).

### Changed

- The daily upstream sync now runs a cheap precheck first and skips the full run when upstream
  has shipped no new stable release, the newest fork release is published, and there are no
  unreleased fork commits. If the check can't decide, the sync runs as before.
- Fork releases are now watched until they're published, not just dispatched. A release whose
  build failed is noticed on the next run and re-run or recut instead of sitting as an empty
  draft, and problems that need the account owner, such as an expired Apple agreement, are
  reported for attention.

## [1.4.225-rc.0.zy02] - 2026-10-14

Synced to upstream [v1.4.224](https://github.com/stablyai/orca/releases/tag/v1.4.224).

### Changed

- Claude chat sends from the composer now report delivery the way upstream does. A message the
  terminal refused shows "Message not sent", and one whose delivery couldn't be confirmed is held
  as unconfirmed instead of being sent twice. Sends are still dropped safely when a terminal
  reattaches.
- Answers to an agent's multi-part question are typed group by group, each waiting for the
  previous one to be acknowledged, so a slow answer is no longer overtaken by the final Enter.
  Over SSH this uses the paired host's own acknowledgement.
- Chat width now follows upstream's chat width setting on every surface, including the terminal
  dock. The fork's separate width tiers are gone.
- The tool line in chat tints upstream's icon and verb by tool category, replacing the fork's
  glyph and monospace tool name.
- Automation raw arguments now use upstream's extra agent arguments field. The fork's
  `--agent-args` flag and editor field are removed. Saved arguments move over verbatim, and an
  argument outside upstream's allowed list makes that automation's runs fail with an error until
  it's fixed.

### Fixed

- Fork releases build and publish again. Since the v1.4.222 sync, every release stopped before
  the macOS build because the release pipeline expected an analytics key this fork doesn't have.
  Telemetry stays off.
- An image pasted into a question card's answer box attaches to the composer again instead of
  being dropped.
- Pasting into the fork composer works with upstream's paste handling again.
- A chat attachment whose preview can't be read shows the chip without a thumbnail instead of
  raising an error.
- Agent state rules update from upstream's releases again. They had been looking for updates in
  this fork, which publishes none.
- Fork launches, handoffs and Heimdall worker reports work with upstream's new launch API and its
  removal of the orchestration capability token.
- Stopping a structured agent session before it picks up a message puts that message back in the
  composer again, including while an IME composition is in progress. Text put back while the
  composer was closed appears when it reopens.

## [1.4.225-rc.0.zy01] - 2026-10-12

Not published: the build failed. Superseded by 1.4.225-rc.0.zy02.

Synced to upstream [v1.4.224](https://github.com/stablyai/orca/releases/tag/v1.4.224).

### Changed

- Claude chat sends from the composer now report delivery the way upstream does. A message the
  terminal refused shows "Message not sent", and one whose delivery couldn't be confirmed is held
  as unconfirmed instead of being sent twice. Sends are still dropped safely when a terminal
  reattaches.
- Answers to an agent's multi-part question are typed group by group, each waiting for the
  previous one to be acknowledged, so a slow answer is no longer overtaken by the final Enter.
  Over SSH this uses the paired host's own acknowledgement.
- Chat width now follows upstream's chat width setting on every surface, including the terminal
  dock. The fork's separate width tiers are gone.
- The tool line in chat tints upstream's icon and verb by tool category, replacing the fork's
  glyph and monospace tool name.
- Automation raw arguments now use upstream's extra agent arguments field. The fork's
  `--agent-args` flag and editor field are removed. Saved arguments move over verbatim, and an
  argument outside upstream's allowed list makes that automation's runs fail with an error until
  it's fixed.

### Fixed

- An image pasted into a question card's answer box attaches to the composer again instead of
  being dropped.
- Pasting into the fork composer works with upstream's paste handling again.
- A chat attachment whose preview can't be read shows the chip without a thumbnail instead of
  raising an error.
- Agent state rules update from upstream's releases again. They had been looking for updates in
  this fork, which publishes none.
- Fork launches, handoffs and Heimdall worker reports work with upstream's new launch API and its
  removal of the orchestration capability token.

## [1.4.219-rc.0.zy01] - 2026-10-01

Synced to upstream [v1.4.218](https://github.com/stablyai/orca/releases/tag/v1.4.218).

### Fixed

- Stopping a structured agent session before it picks up a message puts that message back in the
  composer again, including while an IME composition is in progress. Text put back while the
  composer was closed appears when it reopens.

## [1.4.216-rc.0.zy03] - 2026-09-29

Synced to upstream [v1.4.215](https://github.com/stablyai/orca/releases/tag/v1.4.215).

### Added

- The `orca` CLI can now manage Heimdall watchers end to end: create, budget (decimal `--hours`
  are rounded), approve, and answer escalations, with workspace selection and enrollment refusals
  reported consistently.

### Fixed

- A pull-request sitter no longer merges until every check on the current head commit has passed;
  failures the sitter can fix itself are recovered first, and GitLab hosts without status checks
  are tolerated.
- Heimdall stops watchers whose registered workspace has been removed, after confirming the
  workspace is really gone rather than just unreachable.
- Objective watchers clean up applied dispatch worktrees on every tick. Worktrees that vanished or
  hold uncommitted changes are kept and noted instead of force-removed.
- A malformed batch of Jev judgments no longer discards the valid answers in it, and the failure is
  diagnosed without state notices leaking into recorded reasons.

## [1.4.216-rc.0.zy02] - 2026-09-29

Synced to upstream [v1.4.215](https://github.com/stablyai/orca/releases/tag/v1.4.215).

### Added

- Automations and source-control agent recipes can set the model, reasoning effort, and extra
  agent arguments for the agents they launch, and each automation run records the launch settings
  it used.
- Heimdall notices a supervised worker that has sat idle at its prompt for two minutes without
  reporting, and shows the watcher's owner the worker's last message. The owner can reply straight
  into the worker's prompt; a watcher with no owner hands a question asked in plain prose to you.
- When a watcher has an owner, its workers' questions now go to that owner instead of appearing as
  cards in the app, including questions from structured Claude and Codex workers. The owner's reply
  is returned to the worker. A paused watcher's workers still ask you directly.
- An objective watcher can be enrolled into a new worktree created for it, picked as "New worktree
  in <repo>" with a name and base branch. The worktree is removed again if enrollment fails.
- The Heimdall sidebar entry shows how many watchers need attention, have lost contact, are
  active, or are inactive.

### Fixed

- An owner's answer aimed at a question it could not reach no longer stalls the watcher on every
  tick and starves later questions. The owner is told why the answer was refused, and an answer
  that stays undeliverable is handed to you after the stall window.
- A local, repeatable watcher failure is now shown as "Error · retrying" instead of being reported
  as lost contact with the host.
- The objective planner no longer tells workers to rely on machine-local files, such as
  `.claude/settings.local.json`, that a fresh worktree may not have.

## [1.4.216-rc.0.zy01] - 2026-09-28

Synced to upstream [v1.4.215](https://github.com/stablyai/orca/releases/tag/v1.4.215).

### Added

- Heimdall watchers. A hosted-review sitter watches a pull request, runs gated fixes, keeps the
  branch up to date, and merges it once it is green. An objective runner takes a structured plan
  through to a landed change, tracking each step from files on disk to committed, pushed, reviewed,
  and merged. Both are durable across restarts, have per-watcher budgets and emergency stop
  controls in the Heimdall UI, and can be driven over remote connections. `orca heimdall debug`
  reports a watcher's state from the CLI.

### Fixed

- Sending a message from the terminal dock into a fresh Claude Code session no longer lands below
  a wall of blank lines without submitting. Claude Code read the dock's input-clearing keystrokes
  as a paste; they now go out in small, paced writes, and a cancelled send finishes its cleanup
  before the next one starts.
- The terminal dock no longer throws on a pane that has no stable id; it treats that pane as
  undocked.
- Heimdall watchers keep working against v1.4.215's stricter orchestration caller checks.

### Changed

- Adapted the fork's features and tests to upstream v1.4.215's changed signatures, removed helpers,
  and new test harnesses, with no change in fork behaviour.
- CI's real-IME end-to-end step runs only its own spec again instead of the full e2e suite, which
  had made it time out after the Playwright upgrade. This is an upstream fix taken ahead of the
  stable tag that carries it.
- The remote test sandbox image builds again after upstream's Electron install step began importing
  shared code.
- The upstream sync process now stops when an older tag's sync PR is still open or an upstream tag
  was retracted, adopts new lint rules automatically, and catches more classes of module split.

## [1.4.208-rc.0.zy01] - 2026-09-22

Synced to upstream [v1.4.207](https://github.com/stablyai/orca/releases/tag/v1.4.207).

### Fixed

- Typing in the quick-open file search or the right sidebar's file-explorer filter no longer leaves
  the previous query's results on screen for a moment; both lists now clear and re-filter as the
  query changes. This comes from upstream.

### Changed

- The fork's own record of which upstream files it copies wholesale was advanced to this release.
  Nothing upstream changed in any copied file, so no fork behaviour moved with it.

## [1.4.207-rc.0.zy02] - 2026-09-21

Re-synced to upstream [v1.4.206](https://github.com/stablyai/orca/releases/tag/v1.4.206). Upstream
retracted the v1.4.206 tag that 1.4.207-rc.0.zy01 was built on and re-cut it from trunk at a
different commit, adding 325 commits the retracted tag never carried.

### Added

- Upstream's mobile web app bundle, terminal performance work, editor diff improvements and
  OpenCode 2 beta support arrive with the re-cut release.

### Fixed

- The docked terminal composer no longer crashes pane close in setups that report no settings
  snapshot, which previously surfaced as a failure when closing a split or a pending pane.
- Mobile browser frames decode image data again in the browser-served mobile app; the frame reader
  had been importing Node's Buffer in a form the web bundle cannot resolve.

### Changed

- The fork's packaging and sandbox test inventories now describe this repository's own job set
  rather than upstream's, so they stop reporting a Windows packaging job the fork does not run and
  they skip the same relay region suites CI does.
- Native chat keeps reading the agent's own session log for its model and effort while also using
  upstream's new live agent-status model discovery, rather than one replacing the other.

## [1.4.207-rc.0.zy01] - 2026-09-18

Synced to upstream [v1.4.206](https://github.com/stablyai/orca/releases/tag/v1.4.206), absorbing
v1.4.204, v1.4.205 and v1.4.206 in one step.

### Fixed

- A parked `orca ask` no longer starves worker-to-coordinator messaging. Waiting on a human used to
  hold one of eight shared long-poll slots for the full chunk, so eight agents waiting at once shed
  every later `orchestration.ask` — which has no shed tolerance — and browser attach with it. Waits
  are now metered on their own per-runtime gate of four, and overflow is reported as a resumable
  pending ask rather than a failure.
- Stale terminal input can no longer reach a replacement PTY after a reattach, and the same
  quarantine now covers native-chat sends.
- Cancelling a session handoff cancels its repository diff probes all the way through, instead of
  leaving them running against a worktree nobody is waiting on.
- Git errors that span several lines keep their full diagnostic text instead of being truncated to
  the first line.
- Interrupted release cuts can be recovered: a draft RC whose tag already exists is completed rather
  than abandoned.
- The packaged fork's macOS computer-use helper authorizes its own peers, so computer use works in a
  packaged build without widening bundle-prefix trust.
- The POSIX garbage-collection listing test no longer creates and removes 15,197 directories on the
  test host; it feeds the real shell filter a synthetic listing instead.

### Changed

- Fork code adopts the eight `anti-slop` lint rules upstream enabled in v1.4.206, following
  upstream's own renames for each rule. Symbol names and parameter types only — no behaviour
  changed.
- The sandboxed test runner tracks CI's shell-contract lane again after upstream moved the OMP
  alias-safety suite out of the unit lane.

## [1.4.204-rc.0.zy01] - 2026-09-15

Synced to upstream [v1.4.203](https://github.com/stablyai/orca/releases/tag/v1.4.203).

### Fixed

- Release-notes links opened a 404 for everyone on a fork build, and the dev build picker listed
  upstream's releases instead of this fork's. Stable and RC lookups now both resolve against the
  fork's own repository.
- The macOS press-and-hold default — the one that turns accented-character popups back into key
  repeat — was gated on upstream's bundle identifier, so it silently never applied to a fork build.
- macOS permission prompts were counted against upstream's dev bundle identifier while the
  TCC watch had already moved to the fork's, so prompts from a stable dev build went unrecorded.
- A long `orca ask` wait dropped its runtime connection after roughly twenty seconds and reported
  "Orca is not running", abandoning a question that was still live and durable. Long waits now stay
  alive and resume after a drop.
- The pending-ask count never appeared in the titlebar — the badge was written but never mounted,
  so there was no way to see that a question was waiting.
- Ledger import misread `**Key**:` labels, the common bold form, and a storage failure partway
  through aborted the run without resuming, leaving entries half-imported.
- In a split tab, the lineage badge could resolve an ambiguous legacy pane key to the wrong pane and
  jump to a sibling.
- Starting a session handoff against a target that could not be resolved did nothing at all, with no
  error. It now reports what is missing.
- A template save the server rejected failed silently in the handoff settings editor, leaving the
  editor looking as though the change had been kept.

### Changed

- Orca ask worktrees now carry their own sidebar icon.
- Two suites that read the POSIX shell lookup are isolated from the developer's zsh startup files,
  and the sandbox shard runner's exclude list matches CI's shell contracts again, so live-shell
  suites no longer run inside parallel shards locally.
- Internal documentation: the Orca ledger workflow for bugs and deferred work is written up, and the
  sync skill records how to size a module split by line count and diagnose a type-only gate.

## [1.4.203-rc.0.zy01] - 2026-09-14

Synced to upstream [v1.4.202](https://github.com/stablyai/orca/releases/tag/v1.4.202), absorbing
v1.4.201 in the same step.

### Fixed

- `npx skills add` cloned upstream, so every skill this fork ships that upstream does not have was
  missing from the tree the installer read. It now installs from this fork's own repository.
- The docked agent composer kept focus when a pane had one, but upstream's new chat-cover rule
  could focus the terminal underneath it instead. A pane with a dock composer now hands focus
  straight to it, and every other pane follows upstream's rule.

### Changed

- The mid-prompt `/` picker is now upstream's: it offers commands as well as skills mid-draft, and
  opens for any agent with a known grammar. A pick made mid-sentence still completes the token
  rather than sending it.
- `$`-prefixed skill triggering is gone — upstream routes every agent's skills through `/`.

## [1.4.201-rc.0.zy03] - 2026-09-13

Synced to upstream [v1.4.200](https://github.com/stablyai/orca/releases/tag/v1.4.200) — no new
upstream stable release since the previous fork build.

### Added

- `orca ask` lets an agent working in an Orca terminal put a real question to you and block until
  you answer it — select, multi-select, text, number, date, or confirm — with the answer coming back
  as a structured JSON envelope. A question that outlives a single invocation is resumed with
  `orca ask wait` instead of holding a shell open, and `orca ask cancel` withdraws one the agent no
  longer needs. The pane, terminal, and worktree an ask came from are recorded automatically, so it
  reaches the right place with no flags to set.
- Questions arrive as cards in a new Questions panel in the right sidebar, keeping your draft while
  you think about it. One left unanswered escalates to a notification, and one raised while no UI is
  attached is handed to the coordinator rather than stranding the agent. Registered questions are
  stored durably rather than held in memory.
- Claude sessions launched by Orca now suppress Claude's own `AskUserQuestion` prompt when the
  installed `claude` binary is new enough to honour it, leaving one question surface rather than
  two. The check fails open: a version that can't be read, or one below the floor, just leaves
  Claude's prompt in place. The `orca-ask` skill guide ships with the bundled skill set.

## [1.4.201-rc.0.zy02] - 2026-09-12

Synced to upstream [v1.4.200](https://github.com/stablyai/orca/releases/tag/v1.4.200) — no new
upstream stable release since the previous fork build.

### Added

- Project and group ledgers: a durable, validated record of decisions and findings that lives with a
  project rather than in a scratch file. Entries carry provenance, revision history, and a triage
  state, can be imported in bulk, and are browsable from a new sidebar view that filters by scope —
  workspace, project, or group — and names the owner each entry resolves to. The `orca ledger`
  command reaches the same data from the CLI, including on remote hosts, with list and review
  filters and positional entry IDs.
- Ledger staleness thresholds now live in repository settings and are reachable by deep link, so a
  project can say for itself when an entry counts as going stale.

### Changed

- Removing a project or group checks its ledger first and refuses on a revision conflict rather than
  silently discarding entries, and a rejected save keeps its error visible while leaving the form
  usable instead of clearing what you typed.
- The upstream-sync runbook now withdraws a fork file deletion when a new upstream release starts
  importing the module the fork deleted. That case reached the previous sync as a type error against
  upstream's own new files, with every ownership check still passing.

## [1.4.201-rc.0.zy01] - 2026-09-11

Synced to upstream [v1.4.200](https://github.com/stablyai/orca/releases/tag/v1.4.200), absorbing
v1.4.199 and v1.4.200 in one span.

### Added

- The sidebar can now hide workspaces you are not working on: filter by how recently a workspace was
  active — including a custom date range — and by whether its review is finished and its checks are
  passing. The choices persist per pairing, and the header says how many workspaces are hidden so a
  filtered list never looks like a missing one.

### Changed

- A file dropped on a chat composer now attaches only to the composer it landed on. Upstream shipped
  its own version of the fix this fork had been carrying, so the fork's copy is retired in favour of
  it; the behaviour is the same and it now covers every composer, not just this fork's.
- Skill and slash-command suggestions come from what the running session reports it actually loaded,
  and still name the plugin each skill belongs to. The two used to be alternatives; they now compose,
  so a skill offered by more than one plugin stays disambiguated.
- PR CI no longer scans a sync-sized diff line by line, and the Windows lanes this macOS-only fork
  cannot use are gone. Sync pull requests stop burning their budget on checks that could not finish.

### Fixed

- The terminal no longer loses its composer draft or its focus after a window wake while a chat view
  covers the pane — an effect had stopped re-running when the chat view was toggled.

## [1.4.199-rc.0.zy01] - 2026-09-10

Synced to upstream [v1.4.198](https://github.com/stablyai/orca/releases/tag/v1.4.198), absorbing
v1.4.196, v1.4.197 and v1.4.198 in one span.

### Added

- Optional divider lines between the sidebar's top-level projects and groups, switchable from
  Appearance and findable through settings search. They do not affect layout, and default to on, so
  an existing sidebar looks the same until the setting is turned off.

### Changed

- The fork's seams survived upstream's largest module split yet. v1.4.198 broke `main/index.ts`, the
  chat composer and the terminal pane into separate modules; nine seam barrels were re-homed onto the
  new files, and the terminal dock now reaches the pane through a controller bridge inside
  `TerminalPaneSurface` rather than riding its lifecycle hook. That also keeps the dock clear of
  upstream's per-pane listener budget and leaves a dock-less tab on upstream's own single-argument
  focus call. No behavior change.
- The fork's preload API types are covered by the renderer typecheck projects, which had not been
  seeing them.

### Fixed

- The sidebar-separator setting has the French catalog it was missing. v1.4.198 adds French to the
  locale set and the setting was written before it, so its keys had no French bundle to resolve from
  and the catalog gate rejected the merged tree.

## [1.4.196-rc.0.zy02] - 2026-09-03

Synced to upstream [v1.4.195](https://github.com/stablyai/orca/releases/tag/v1.4.195).

Re-cut of `1.4.196-rc.0.zy01`, which created a tag and a draft but never produced a build. That
draft and `1.4.195-rc.0.zy01`'s are left in place; neither was ever published, and neither carries
artifacts.

### Fixed

- Releases build again. Both release workflows pinned pnpm 10.24.0 while `packageManager` — which
  the fork takes from upstream — had moved to pnpm 12, and the setup action refuses that
  combination outright rather than picking one. Every cut since 2026-09-01 therefore tagged a
  version and then died before building anything, leaving a draft release with no installers in
  it. The workflows now use the same action upstream and the fork's own PR CI already use, which
  reads the version from `packageManager` instead of pinning its own. The macOS build had not
  failed yet only because it runs behind the jobs that did.

### Changed

- The sync procedure gained what the last two syncs cost. The merge and ownership commits now
  bypass the pre-commit hook, which otherwise lints a deliberately half-resolved tree and reverts
  the resolution it was about to repair. Reset upstream tests are swept for pinned upstream
  release tags absent from this fork's remote — the third such constant aborted an entire PR CI
  suite. Static-analysis findings on upstream code a release introduces are now in scope for the
  sync's fix policy, since every upstream line reads as a changed line on a sync PR. And release
  workflows get a toolchain pass of their own: nothing in PR CI runs them, so a fork exception
  that discards an upstream toolchain bump stays green until someone cuts a release, which is
  exactly how the pnpm pin above survived.
- `BUGS.md` records that the pipeline's stuck-draft recovery matches bare `-rc.N` tags only, so
  this fork's `.zyNN` releases are never candidates for it. No behavior change.

## [1.4.196-rc.0.zy01] - 2026-09-02

Synced to upstream [v1.4.195](https://github.com/stablyai/orca/releases/tag/v1.4.195).

### Fixed

- The Session Info sidebar still reports Claude's hook status. Upstream removed the `agentHooks`
  IPC surface as dead code — it had no callers left there, but the fork's panel read
  `claudeStatus()` from it. The row now goes over the fork's own Session Info bridge, which reaches
  the same unchanged main-process service.
- The browser annotation tray no longer paints a frame still in edit mode for an annotation that
  has just been deleted or cleared. The edit state is reset while rendering instead of afterwards
  in an effect. Filed for upstream.

### Changed

- The fork's composer picks up upstream's app-menu Select All fix. Upstream landed it in the chat
  composer it replaced, so it is replayed into the shared composer core, where it reaches the
  docked terminal composer as well.
- Upstream's new attachment preview is deliberately not adopted: the fork already renders image
  thumbnails in its own composer chips, and swapping in upstream's component would reconcile that
  away. Only the per-attachment connection id it introduced was taken.
- The release pipeline gains upstream's `release-preflight` gate ahead of macOS signing, minus the
  two skill-sharing gates this fork's macOS-only pipeline does not define.
- Two cross-version and updater tests now exercise the fork's own release feed and tags instead of
  upstream's, which do not exist on this remote.

## [1.4.195-rc.0.zy01] - 2026-09-01

Synced to upstream [v1.4.194](https://github.com/stablyai/orca/releases/tag/v1.4.194).

### Added

- A Session Info sidebar for the focused agent terminal, showing live context, usage, identity,
  activity, files, hooks, and MCP servers for that exact session and pane. A custom Claude
  statusline survives, because the fork chains its own telemetry rather than replacing it, and MCP
  servers are deduplicated by name across config scopes.
- Shared artifacts can be passphrase-protected. Content is encrypted in the browser before upload,
  the passphrase is stored locally, and protecting, rotating, removing, and recovering protection
  all work from the CLI, the RPC layer, and the desktop UI.

### Fixed

- Passphrase protection is now reachable from the desktop app at all. Every protect, rotate,
  make-public and reveal action threw for the renderer, whose IPC bridge dispatches as a runtime
  client, so only the CLI could use the feature. The same pass fixed a replacement passphrase being
  minted under a key that was never persisted, a removal that could brick a source key for later
  shares, a stale removal intent that could republish a deleted artifact's plaintext, protection
  state leaking into results that paired clients are meant not to see, an unregistered locale
  bundle that left every non-English catalog empty, an "unknown on this version" message shown
  while the status lookup was still in flight, and a re-validation of the whole store once per
  record on every list refresh.
- The changed-lines type-aware code-quality scan no longer reaches into `mobile/`. It pinned the
  root oxlint config over a workspace that has its own config, lockfile, and uninstalled
  dependencies, so every React Native type resolved as an error type and the rule fired on the
  resolution failure rather than on the code. Filed for upstream.

### Changed

- The remote test sandbox follows upstream onto pnpm 12 and off the deleted `.npmrc`.
- Contributor docs now describe the forked Native Chat architecture and its runtime changes, and
  point local typechecking at the per-project commands so a full sweep cannot saturate the machine.

## [1.4.194-rc.0.zy01] - 2026-08-31

Synced to upstream [v1.4.193](https://github.com/stablyai/orca/releases/tag/v1.4.193).

### Added

- The docked terminal composer now renders Markdown as you type, over a draft that stays raw
  underneath, so styling never rewrites what will actually be sent.

### Changed

- Focus goes to an enabled dock composer before falling back to the terminal beneath it, so typing
  after a reveal or reattach lands where the composer is showing.
- Upstream's updated structured native-chat session (Codex, off by default behind
  **Use updated structured native chat**) now runs through this fork's shared agent composer rather
  than a second chat-only one, so the chat pane and the terminal dock keep one draft, history, and
  attachment path.

### Fixed

- Continue-in-new-session no longer hands over a stale transcript. A fork-owned probe authorizes
  against the Vault's agent-source roots and walks an ordered candidate chain — reported path,
  session id, pane history, then project scan — recording where each answer came from. Ambiguous
  project scans are refused rather than guessed, an unreachable host now reports `unverifiable`
  instead of `missing`, and the same chain runs against SSH targets.
- Claude's startup options repaint as PTY output settles, so the model and effort pills stop showing
  a stale selection from the previous session.
- Switching a pane's PTY resets the reported screen state, and composer scroll sync now initializes
  once the textarea ref attaches — fixing a desynced overlay on the first paint after a switch.
- Inline Markdown scanning is bounded per line, so a long draft no longer degrades typing latency.
- The packaged CLI can resolve `claude-accounts/keychain` again; it was missing from the fork's
  `asarUnpack` list, which a restored packaging check caught.
- `use-checks-list-state` no longer writes a ref inside a state updater. React may run an updater
  more than once, so the write moved into the effect that queues it.

## [1.4.191-rc.0.zy01] - 2026-08-26

Synced to upstream [v1.4.190](https://github.com/stablyai/orca/releases/tag/v1.4.190).

### Added

- Continue a coding-agent session in a new one. A continuation dialog composes a handoff brief from
  the source pane or an AI Vault session, previews and edits it, scans it for secrets, resolves the
  target environment, and launches the receiving agent. Parent and child sessions are linked, and
  the relationship shows as a badge on agent rows and in the vault. Briefs can be built from a
  user-editable template catalog, with its own Settings pane and per-template steering notes.
- The right sidebar's Source Control glyph now carries a dot whenever the active worktree has
  uncommitted changes, and the count rides in the button title so the tooltip and the accessible
  name both carry it — color is never the only signal. Rows inside an expanded submodule are left
  out of the count so expanding one cannot make the number jump, and a truncated `git status`
  reports "N+" rather than a total it cannot know.
- Composer attachment chips show the image itself instead of a generic icon, so a composer holding
  several images is readable at a glance. On an SSH worktree the chip reads the client-local file
  the upload came from, since the remote path it attaches is not readable on the client.
- A setting controls whether the terminal composer docks itself automatically. It defaults to on,
  and turning it off suppresses automatic docking without closing composers that are already
  mounted. An explicit decision to undock now persists across clients, while an agent exiting can
  still bring the composer back.

### Fixed

- The skill picker scanned the frozen cache copy of a `directory`-sourced Claude Code marketplace
  rather than the live directory the harness actually loads plugins from, so it offered whatever
  skill set existed at the last `claude plugin update`. Directory marketplaces now resolve to their
  live `skills` directory; `github` and `git` marketplaces are untouched, because their cache copy
  is what the harness loads. A malformed registry degrades to the cached roots rather than dropping
  a plugin.
- A native file drop was broadcast to every mounted composer, so one drop attached to all of them.
  A drop now carries the tab and pane it landed on, and a composer ignores one addressed elsewhere.
- Live plugin-marketplace discovery inside WSL kept working across upstream's move to a single
  `wsl.exe` runner. The read now goes through that runner instead of spawning `wsl.exe` itself.

### Changed

- The upstream sync no longer runs the test suite locally before opening its pull request. That run
  went to a single shared Docker host, where sharding it produced timeout, perf-budget, and
  temp-file failures on a different random subset each time — none of them caused by the code. The
  pull request's own CI, which runs the same suite on clean hosted runners, is now the only test
  gate.

## [1.4.189-rc.0.zy02] - 2026-08-26

Synced to upstream [v1.4.188](https://github.com/stablyai/orca/releases/tag/v1.4.188).

### Changed

- Upstream syncs now land through a pull request rather than pushing `main` directly, so the fork
  ownership guard and the rest of PR CI run on every resolution before `main` moves. The sync
  procedure also gained a fix policy that separates failures a run may resolve on its own from ones
  that have to stop and ask a person.
- `pnpm test` no longer starts Vitest on a developer machine. It refuses unless it is running in CI,
  in a container, or under an explicit opt-out, and points at the sandboxed shard runner instead;
  where it does run, the worker pool is capped at half the host's cores.

## [1.4.189-rc.0.zy01] - 2026-08-24

Synced to upstream [v1.4.188](https://github.com/stablyai/orca/releases/tag/v1.4.188).

### Fixed

- Closing the docked composer no longer leaves a dead strip below the terminal. The pane's geometry
  effect used to re-run after the composer's own cleanup had zeroed the slot and write the gutter
  height straight back, so the terminal never grew into the space it had just been given.
- The docked composer no longer shows "No terminal session" over a live pane. It reads the pane's
  PTY id during render, and a reattach that lands on the id the layout already holds — recovery
  remount, tab move, web-mirror remount — used to produce no re-render at all, stranding the
  composer on the value it read while the attach was still pending.
- The fork's skill release ledger is now declared fork-owned, so a sync can no longer replace it
  with upstream's rows. Those rows name tags that exist only on `stablyai/orca`, which killed the
  skill-update roundtrip check across every matrix job the last time a sync took them.

### Changed

- The agent composer's draft, history, and attachment caches are built from one shared scope cache
  instead of three copies, the terminal-dock gutter clamp lives in one module rather than six call
  sites, and the dock-state merge paths are collapsed onto a single routine. Net 195 lines removed,
  with no behaviour change.

## [1.4.188-rc.0.zy01] - 2026-08-22

Synced to upstream [v1.4.187](https://github.com/stablyai/orca/releases/tag/v1.4.187).

### Added

- A rich-input composer can now be docked beneath a terminal pane running a supported coding-agent
  CLI, so a prompt can be drafted, edited, and sent without typing into the TUI, with the terminal
  still visible underneath as a fallback. Send and Stop are separate controls rather than one button
  that flips, and the pane quarantines input after its PTY endpoint is replaced so a send cannot land
  in the wrong session. Behind an experimental flag.
- `pnpm test:sandbox` runs the test suite in throwaway Docker containers, sharded, either locally or
  on a remote host. Shards no longer see each other's temp files, git config, or build output.

### Changed

- File ownership across the fork is now declared in `config/fork-ownership.json` and enforced in CI,
  instead of being inferred from commit authorship. Each fork change belongs to one of four tiers,
  and a PR that adds a fork file matching no manifest entry fails the ownership guard. This is what
  keeps a fork change from being silently reset the next time upstream is merged.
- The upstream-sync procedure now lives in a git-tracked skill rather than an automation prompt, so
  there is a single copy under test.
- Release builds register the `orca://` URL scheme, matching upstream.
- The release pipeline now runs least-privileged: the workflow's default token grants read-only
  access to repository contents, with write scoped to the single job that needs it.

### Fixed

- The workspace sidebar's tighter row spacing is applied again. Upstream moved the module holding it
  during a refactor, and because the fork still claimed the old path, the build had been shipping
  upstream's roomier spacing while the fork's copy sat unused. Drop targets line up with the rows as
  drawn once more.
- Reconnecting an SSH terminal surfaces the underlying error again, and native-chat panes hosted on
  a remote machine keep reading transcripts over this fork's relay through upstream's module split.
- Cross-repo worktree groups, the docked composer, and per-pane chat width all survive upstream's
  restructuring of the sidebar into ~105 modules; their behavior is unchanged.

## [1.4.185-rc.0.zy01] - 2026-08-17

Synced to upstream [v1.4.184](https://github.com/stablyai/orca/releases/tag/v1.4.184).

### Changed

- Native Chat continues to read transcripts over this fork's SSH relay. Upstream replaced that path
  with a WSL filesystem admission gate, which this build does not adopt, so reading transcripts from
  a remote host behaves exactly as it did before the sync.
- The workspace sidebar keeps this fork's tighter row spacing rather than upstream's roomier
  virtual-row gap, so drag-and-drop drop targets stay aligned with the rows as drawn.
- Index checks in two fork-owned files were rewritten to satisfy lint rules upstream newly enabled.
  No behavior changes; it keeps future upstream syncs from stalling on a toolchain change alone.

## [1.4.183-rc.0.zy01] - 2026-08-14

Synced to upstream [v1.4.182](https://github.com/stablyai/orca/releases/tag/v1.4.182).

### Added

- The native chat transcript is colored. Each recognized agent tool takes its own glyph and hue on
  its line, and a collapsed run of tool calls shows one dot per distinct kind of work in the order
  it first appeared — so a folded run says what happened without being expanded. Code blocks and
  inline code in chat are syntax-highlighted, the user bubble and reasoning rule are tinted, and
  every new color is held to a contrast floor in both themes. Tool names are matched exactly, so an
  agent whose vocabulary Orca does not know renders exactly as before rather than being assigned a
  color that claims something untrue about the call. Glyphs carry the same distinction as the hues,
  so color is never the only signal.

### Fixed

- Electron downloads that fail with an HTTP status response are retried instead of failing the run.
  The transient-error check read only `statusCode`, but the error raised for a rejected fetch
  carries `status`, so release-CDN 503s aborted on the first attempt and took several test lanes
  down at once.

### Changed

- Upstream code the fork does not own now tracks v1.4.182 directly. Where this release extended the
  same code the fork's SSH-relay chat feature touches, both sides are kept: upstream's transcript
  read cancellation, subscription teardown, quick-command matching, and cross-device workspace
  filtering are back alongside the fork's relay work. Files the fork does own — the workspace card,
  the live chat session hook, and the macOS-only signed build configuration — stay on the fork's
  versions, and three upstream tests that assert behavior this fork deliberately does not carry
  were dropped.

## [1.4.181-rc.0.zy03] - 2026-08-13

Synced to upstream [v1.4.180](https://github.com/stablyai/orca/releases/tag/v1.4.180).

### Fixed

- Chat view now reads transcripts over the SSH relay when a pane is hosted on a remote machine.
  Previously it always read from local disk, so an SSH-hosted conversation showed a read error and
  the first message only appeared after toggling to the terminal and back. A transcript that does
  not exist yet is treated as an empty conversation rather than a failure, oversized snapshots are
  clipped to a wire byte budget instead of being lost, byte-bounded pagination can reach older
  history, subscriptions re-arm when the relay reconnects so an idle pane recovers on its own,
  retained sessions are keyed by SSH connection so rebinding a pane between hosts cannot show the
  previous host's messages, and read failures surface inline with a retry option.
- CI retries the Electron download failures it actually hits — refused HTTP/2 streams and 5xx
  responses are now classified as transient, with a retry budget long enough to outlast observed
  CDN degradations.

## [1.4.181-rc.0.zy02] - 2026-08-12

Synced to upstream [v1.4.180](https://github.com/stablyai/orca/releases/tag/v1.4.180).

### Added

- An architecture reference for the plugin subsystem, covering the trust tiers, the contribution
  types a manifest can declare, the host API available to each runtime, and the limits that apply
  to plugin workers and panels.

### Fixed

- Skill updates verify again. The v1.4.180 sync adopted upstream's skill ledger, whose release rows
  name upstream tags that do not exist on this fork, so the roundtrip check failed outright. The
  ledger is now rebuilt from the fork's own release tags, and the check stands down for a skill that
  has only one recorded revision to move between — it reactivates on its own as fork releases
  accumulate.
- The upstream-sync skill is tracked in git again. It lived under a gitignored path, so the sync
  automation would have called a skill its checkout could not see.

### Changed

- Local memsearch index data is ignored instead of surfacing as untracked files.

## [1.4.181-rc.0.zy01] - 2026-08-11

Synced to upstream [v1.4.180](https://github.com/stablyai/orca/releases/tag/v1.4.180).

### Added

- Worktrees can be placed in a project group independently of the group their repo belongs to, so
  the sidebar can group related work across repositories. Grouping is presentational — running
  commands stays scoped to each worktree's own repo.

### Fixed

- The native chat view no longer blanks to a loading pane when an agent finishes its turn. Session
  retention could discard messages the live view had already committed to showing; it now only ever
  adds to that list.
- Deleting a provider session from the AI Vault is available again, together with upstream's fixes
  that block deletion of a live session and contain deletion on WSL. The fork had been carrying an
  upstream revert of this feature that upstream itself had already superseded.
- The Cmd+J palette picks up upstream's current open-tab search, recent chats and terminals, and
  digit shortcuts. The fork had been holding an earlier draft of the same work.

### Changed

- Upstream code the fork does not modify now tracks each upstream stable release directly, instead
  of preserving whatever variant an earlier sync happened to inherit. Several subsystems had drifted
  onto stale copies that upstream had since reworked.

## [1.4.178-rc.0.zy01] - 2026-08-09

Synced to upstream [v1.4.177](https://github.com/stablyai/orca/releases/tag/v1.4.177).

## [1.4.177-rc.0.zy01] - 2026-08-07

Synced to upstream [v1.4.176](https://github.com/stablyai/orca/releases/tag/v1.4.176).

### Added

- Native chat panes have a configurable reading column. Pick a width from the new menu in the pane
  header, or set the default for every pane from the experimental chat settings. The tier names and
  descriptions are translated into Spanish, Japanese, Korean, and Chinese.
- A checked-in `.nvmrc` pinning Node 24, so `nvm use` matches the version the project already
  requires. Upstream removed the file; the fork keeps it.

### Fixed

- The chat width menu no longer appears in the pane header when the experimental native chat
  surface is switched off. It read the tab's raw view mode rather than the mode actually in effect,
  so a chat-only control could surface on a plain terminal pane.

### Changed

- The fork no longer carries its own copy of the orchestration subsystem. It was restored here
  after upstream pulled it from the v1.4.161 release branch, but upstream has since shipped a newer
  version of the same code, so the fork now tracks upstream's directly. This brings creator-dispatch
  task attribution and the newer worker-release handling that the fork's copy never had.
- Two upstream fixes the fork had picked up early — the relay's refusal to fall back silently when
  a pairing invite fails, and the new-workspace flicker when typing ahead of search — are dropped in
  favour of upstream v1.4.176's versions of those files. They return when upstream ships them.

## [1.4.163-rc.0.zy01] - 2026-07-30

Synced to upstream [v1.4.162](https://github.com/stablyai/orca/releases/tag/v1.4.162).

### Added

- Orchestration is back. Upstream pulled its orchestration primitives and connected-server workers
  out of the v1.4.161 release branch, and the fork inherited that removal when it synced. Upstream
  shipped the subsystem again in v1.4.162, so the orchestration CLI, runtime, and federation
  workers return with it.

### Fixed

- The macOS permission-prompt watcher new in v1.4.162 now recognises this fork. It counts the
  consent dialogs macOS raises in Orca's name, but matched only upstream's bundle identifiers, so on
  a fork build it silently counted nothing.
- Mobile pairing screens no longer break the Spanish, Japanese, Korean, and Chinese catalogs.
  Upstream shipped these strings in English only; the fork carries English placeholders for them,
  matching the fallback already shown at runtime, until upstream ships translations.

## [1.4.162-rc.0.zy01] - 2026-07-29

Synced to upstream [v1.4.161](https://github.com/stablyai/orca/releases/tag/v1.4.161).

### Fixed

- The `orca` command-line tool works again on this fork. Its launcher looked for a binary named
  `Orca` inside the app bundle, but fork builds ship it as `Orca Dev` so the app can install beside
  official Orca — so every invocation failed with "No such file or directory". The launcher now
  reads the bundle's own executable name instead of assuming upstream's.

### Changed

- Upstream's new local-build compatibility contract is pinned to this fork's application identity
  (`com.zpyoung.orca`). Locally-built artifacts are validated against the fork rather than upstream,
  so a local build installs over a fork build instead of being rejected as foreign.

## [1.4.160-rc.0.zy06] - 2026-07-28

Synced to upstream [v1.4.159](https://github.com/stablyai/orca/releases/tag/v1.4.159).

This build re-bases the fork on upstream's stable v1.4.159. Earlier `zy` builds were cut from
upstream trunk, which had already moved past 1.4.159 and carried an unreleased regression that left
a stale terminal pane painted over file tabs. The fork now follows upstream stable tags only, so
this release intentionally carries _older_ upstream code than 1.4.160-rc.0.zy05 despite the higher
version number.

### Added

- A `release` skill that records fork-owned changes in this changelog and dispatches the release
  pipeline, so fork cuts no longer collide with upstream's inherited rc numbering.

### Changed

- Releases are signed, notarized, macOS-only, and published to this fork, so a second Mac
  auto-updates from `zpyoung/orca` instead of upstream. The build installs under its own identity
  ("Orca Dev", `com.zpyoung.orca`) and runs alongside official Orca.
- Mac artifacts are arm64-only. Each architecture is a separate ~40-minute notarization submission
  under this fork's new Developer ID team, and no fork machine runs Intel.
- The left-sidebar workspace list is denser — tighter row gaps, shorter card padding, and a shorter
  section header — without changing worktree-to-worktree spacing.
- Telemetry transport is compiled out. The fork ships no PostHog project, and leaving it enabled
  failed the mac release build only after signing and notarization had already run.
- Release versions anchor on the newest upstream stable tag reachable from `main` rather than the
  trunk merge base, which would otherwise freeze once the sync tracks stable releases.

### Fixed

- Release builds no longer die mid-notarization. Apple takes ~43 minutes for this fork where
  upstream clears in ~9, so job and attempt timeouts are sized for the slower queue.
- The homebrew tap bump no longer runs on the fork, which has neither the upstream tap nor the app
  credentials it authenticates with.
- Settings-search keywords carrying the Ghostty brand name are allowlisted, so the localization
  coverage check passes.
- Sidebar host headers no longer overlap the row beneath them at the tighter row gap, and the focus
  ring on repo-header action buttons is no longer clipped.
