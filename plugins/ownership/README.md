# Ownership (`quirky.ownership`)

Finds who already owns the code and behavior a change touches, records what they decided, and can
hold changes nobody covered. It reuses the [ownership lookup](../../docs/reference/ownership-lookup.md)
from the plugin SDK, and asks its questions through [Workstreams](../workstreams/README.md).

It only advises until you turn something on. An owner advises, sets constraints or takes a part. The
lead still delivers the whole change.

## Build and package

The plugin builds on its own. Put a copy of the plugin SDK in `sdk/` (`quirky plugin create` writes
one into a new project), then run:

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json > release.json
node --test release.test.mjs
```

`quirky plugin pack` prints the release folder. Publish only its contents.

## Install

Ownership doesn't ship with Quirky, and nothing in Quirky needs it. Leave it out of
[`config/plugin-projects.json`](../../config/plugin-projects.json).

1. Install the release folder, or link this folder with `quirky plugin link` while developing.
2. In Settings → Plugins, approve Ownership and choose its projects or folders.
3. Allow Workstreams to use the same projects. It needs a version with the `scope.consult@2` routes.
   With an older one, none, or one without that project, the lookup, plans, checks, rules and
   exceptions still work. Questions stay unsent and say why.
4. Open **Ownership** from Settings.

## Use it

1. Ask an agent to propose a map with `ownership_map_propose`, then accept it in the panel. For
   Quirky itself, the file is `config/ownership-map.json`.
2. An agent calls `ownership_plan` before it edits and `ownership_check` before it asks for a review.
   The check reads the real changes in the worktree, so it finds owners the plan missed.
3. Record in the panel whether each check helped. After five reviewed changes you can turn on:
   - **enforcement** for one domain, when at least five of the reviewed changes touched it.
     `ownership_gate` then fails until a rule, an answer or your exception covers the exact files.
     Quirky doesn't block a merge itself, so call the gate from a pipeline check.
   - **automatic consultation**, which starts the domain's owner agent when a decision is needed.

With [Pi-Bolt's `ownership` module](../pi-bolt/README.md#ask-the-owners-of-a-change) on, a chat does step 2 by itself. It plans and checks
as it works, asks at once whoever a decision is missing from, and shows what an enforced domain still holds in the chat.

Turn either off at any time. The map, rules, decisions and exceptions stay.

| Work                                                 | What covers it                          |
| ---------------------------------------------------- | --------------------------------------- |
| Files in a domain, or use of its behavior as planned | An accepted rule, an answer or you      |
| The code that owns a behavior, or a contract         | An answer for these exact files, or you |
| A second version of an owned behavior                | An answer for these exact files, or you |
| Something the map can't confirm (stale, ambiguous)   | An answer for these exact files, or you |
| The same behavior in an earlier open change          | You                                     |
| Work the owner led or wrote part of                  | You                                     |
| Changes a folder can't show                          | You                                     |

Any edit to the covered files, the map entry or a conflicting change asks again. An owner agent has
30 minutes, then the question goes to you in Workstreams for 24 hours. After that it's marked overdue
and stays open. Waiting never approves anything.

## Agents

Owners aren't standing bots. Each question starts a session in the change's workspace, which calls
`ownership_resume` to read the domain's rules, notes, earlier decisions and conflicts, then
`ownership_answer` once. The next one starts fresh from the same records.

With [Code Intelligence](../code-intelligence/README.md) on for the same project, and a current index of
the change's workspace, `ownership_resume` also cites what depends on the code in question. Nothing
is decided from it. Without it the answer says why and the owner goes on.

A session that leads or wrote a change can't answer for it. A domain that took part of the work can't
approve it either. That goes to you.

## Chats

A Pi-Bolt chat may call `ownership_lookup`, `ownership_targets`, `ownership_status`, `ownership_plan`, `ownership_check` and
`ownership_consult`. It can't accept a map or a rule, make an exception, answer a question or turn anything on.

| Tool                       | Reads files | Saves               | Asks someone                                             |
| -------------------------- | ----------- | ------------------- | -------------------------------------------------------- |
| `ownership_targets`        | No          | Nothing             | No                                                       |
| `ownership_status`         | No          | Nothing             | No                                                       |
| `ownership_plan`, `_check` | Yes         | The change's review | With automatic consultation on. `consult: false` doesn't |
| `ownership_consult`        | No          | The question        | Yes. `domains` names several to ask at once              |

`ownership_status` also says whether a person closed the change in the panel, which an agent's `ownership_close` doesn't count as.
`ownership_targets` answers from the last plan or check, so it is quick enough to call before an edit.

## Update from 1.0.0

Version 1.1.0 lets chats call the tools above. That is a new permission, `avatarActions` and `avatarReadActions`, so Quirky asks
you to approve the plugin again. Until you do it stays off, and chats work as they did. It asks for no
other permission, and the database stays as it is: there is no step to run and 1.0.0 can still open it. The other
tools and `lookup@1` answer as before.

## Remote hosts, folders and phones

- On a remote host, the plugin runs and stores its data there, next to the worktrees it reads.
- A folder has no history to compare, so only the planned files can be checked. The rest is marked
  unconfirmed and needs you.
- A phone or another computer can read the panel but not change it. You can answer an ownership
  question on a phone, because it's an ordinary Workstreams decision.

## For other plugins

`lookup@1` answers who owns a path, behavior or contract at one commit, from what this host already
read. [`ownership-lookup-v1.ts`](src/contracts/ownership-lookup-v1.ts) is the contract and
[`ownership-lookup-v1.examples.json`](src/contracts/ownership-lookup-v1.examples.json) has sample
answers to test against. An unknown member, a lost grant and a member with no map all answer `denied`
with nothing else. Cache an answer by its `basis`, which changes with the map, commit, grant, owners,
rules and decisions behind it. An answer isn't an approval, a claim or a right to edit.

A consumer must be listed in this manifest and must keep working when the plugin is absent. Listing a
key doesn't mean that plugin calls the route yet. `quirky.heimdall` isn't a plugin: it's the app's own
[objective review](../../docs/reference/heimdall-watcher.md#ownership-review), which is off by default.

## Stored data

Everything is in `plugin-data/quirky.ownership/ownership.db` in the Quirky profile: maps, rules, notes,
plans, changed paths with blob IDs, decisions and reviews. It holds no file contents, transcripts or
credentials. File digests read from a repository are dropped when the project's grant ends.

**Delete ownership data** removes one project. It also turns enforcement off there and withdraws open
questions if Workstreams answers. To remove everything, uninstall the plugin, then delete
`plugin-data/quirky.ownership/`.

## Limits

- A host confirms that an answer came from a separate agent session, not that it came from the exact
  session this plugin started. An agent on the same host could answer for a domain. Use a person
  where that matters.
- Reading files needs the broad `workspaces:manage` grant. The plugin uses it only for that.
- Editing a file that merely uses an owned behavior is listed, not reviewed.
- Changes that can't be read, such as a very large diff, hold an enforced change and can't be given an
  exception. Turn enforcement off for the domain, or split the change.
- Automatic proposals from failures, technical debt work and experiments aren't built.
