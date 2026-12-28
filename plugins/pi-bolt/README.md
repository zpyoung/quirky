# Pi-Bolt (`quirky.pi-bolt`)

Adds [Pi-Bolt](https://github.com/opensec-git/Pi-Bolt), a compiled build of the Pi coding
agent, as a chat agent in Quirky, with its own chat view. The view is the built-in conversation
plus a strip showing what Pi's extensions report. The plugin has no worker.

## Install Pi-Bolt first

The plugin doesn't include the program. Install it and sign in on each computer that will
run chats:

```sh
brew install opensec-git/tap/pi-bolt
pi-bolt   # then use /login
```

Versions 1.5.0 up to, but not including, 2.0.0 are supported.

## Add the plugin

The chat view is built from `src/`, so build the plugin before you link it. Put a copy of the
plugin SDK in `sdk/` (`quirky plugin create` writes one into a new project), then run these in
this folder:

```sh
npm ci --ignore-scripts
quirky plugin dev   # builds, and rebuilds when you edit
```

Turn on the plugin system in Settings → Plugins, then link this folder with
`quirky plugin link`, or install a release made with `quirky plugin pack`. Choose **Review** on
the Pi-Bolt agent and allow it. On a server with no window, run
`quirky plugin approve quirky.pi-bolt` there instead.

**Pi-Bolt runs with full access.** It runs tools without asking first, and it shares your Pi
folder (`~/.pi/agent`): sign-ins, settings, extensions and sessions.

The chat view is approved separately, on the computer that shows the chat, because **it runs as
part of the Quirky app**. Until you allow it, Pi-Bolt chats use Quirky's built-in view.

## Start Pi-Bolt

Choose **New agent → Pi-Bolt** on desktop or tap **Pi-Bolt** in **New Tab** on your phone.
You can also run `quirky agent launch --agent pi-bolt`. Pi-Bolt always opens a chat,
even when other agents open in a terminal.

In **Settings → Agents**, choose Pi-Bolt as the default agent or set its model and effort.
To assign a keyboard shortcut, search for **New Pi-Bolt tab** in **Settings → Shortcuts**.
If the agent is missing, check that the computer running the workspace has the program
installed and the plugin approved.

## Modules inside Pi-Bolt

The plugin also brings an extension that Quirky can load into Pi-Bolt. Its modules are all off
until you turn them on, and the agent works the same without them:

| Module              | What it does                                                                                                                                                                                                                                                                       | Access        |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| `run-summary`       | Counts each run's tool calls and shows the chat's totals.                                                                                                                                                                                                                          | Reads         |
| `check-plan`        | Shows how many checks are open, and names the test files a run wrote so Quirky can plan a check for them.                                                                                                                                                                          | Reads         |
| `check-correction`  | [Sends the agent back once](#correct-a-failed-check) when a check it ran failed.                                                                                                                                                                                                   | Makes changes |
| `trajectory`        | Observes tool calls, model requests and children for an activity trace and [what they cost](../../docs/reference/trace-observation.md#cost-and-prompt-reuse). Until you turn on [Observe](../../docs/reference/trace-observation.md) for the project, it only asks whether it may. | Reads         |
| `shorter-output`    | [Sends long build logs and outdated file reads shorter](#shorter-output).                                                                                                                                                                                                          | Makes changes |
| `pinned-context`    | Adds what you pin to each request, and checks what was sent.                                                                                                                                                                                                                       | Makes changes |
| `tool-selection`    | [Shows the model only the tools a task needs](#choose-tools-for-a-task).                                                                                                                                                                                                           | Makes changes |
| `present`           | Gives the agent a `present` tool that shows a short report with tables and numbers, or a decision, review, plan, benchmark or live progress card, and can ask you to choose from its items.                                                                                        | Makes changes |
| `language-tools`    | Gives the agent [definitions, uses, types and new compiler errors](#ask-about-code) in TypeScript and JavaScript.                                                                                                                                                                  | Makes changes |
| `edit-versions`     | [Saves what a file held](#versions-of-edited-files) before and after each edit by the agent.                                                                                                                                                                                       | Reads         |
| `change-impact`     | Lets the agent find [the code, tests and checks that depend on a change](#see-what-a-change-affects). Needs the Code Intelligence plugin.                                                                                                                                          | Makes changes |
| `delegation`        | Lets the agent [hand bounded tasks to specialists](#delegate-bounded-tasks): investigations, independent reviews, and edits in a copy.                                                                                                                                             | Makes changes |
| `ownership`         | Shows the agent [who owns what it changes](#ask-the-owners-of-a-change), has them asked, and holds the work until areas that need a decision have one. Needs the Ownership plugin.                                                                                                 | Makes changes |
| `project-knowledge` | [Remembers what chats on a project established](#project-knowledge) and sends the few approved entries that fit the work.                                                                                                                                                          | Makes changes |

The checklist itself is a row Quirky writes in every chat whose repository lists
[checks](../../docs/site/content/docs/model/quirky-yaml.mdx#checks), so it stays when `check-plan` is
off or the chat uses another agent.

`present` changes no files, but it adds a tool to what the model is sent. You choose
[when it shows a report](#when-to-show-reports). If another of your extensions has a tool named `present` when the
agent starts on a message, that one stays and this one isn't added. Pi doesn't tell Quirky about a
tool that is added later: it stays hidden until you turn `present` off and the chat starts again.
`project-knowledge` adds a tool named `project_knowledge`, `delegation` one named `delegate` and `ownership` one
named `change_owners` under the same rules.

Choose **Review** on **Modules inside Pi-Bolt** in Settings → Plugins. On a server with no window,
run this there:

```sh
quirky plugin approve quirky.pi-bolt --extension pi-bolt --module run-summary
quirky plugin approve quirky.pi-bolt --extension pi-bolt --cards text
quirky plugin approve quirky.pi-bolt --extension pi-bolt --off
```

A module runs only on a Pi-Bolt version that Quirky tested on the same kind of computer. On any
other version it stays off and the chat says so. **Allow untested versions** (`--allow-untested`)
lets modules that only read run there anyway, and the chat keeps saying that the version is
untested. Quirky has tested Linux on x64 so far, not macOS, so the modules that make changes don't
run on a Mac yet: a module that changes something never runs on an untested version, whatever you allow.

### When to show reports

**When to show reports** stands under **Reports** in the same dialog, and is `--cards` on a server:

| Choice                          | What the agent does                                                                        |
| ------------------------------- | ------------------------------------------------------------------------------------------ |
| **Text only** (`text`)          | Never gets the `present` tool, so every answer is text.                                    |
| **When you ask** (`on-request`) | Is told to show a report only when you ask for one. This is what you get until you choose. |
| **Automatic** (`automatic`)     | May also show one by itself, at most one for each message you send.                        |

Open chats follow a change from the agent's next run on, and you can change it back the same way.
Reports that are already in a chat stay, and you can still answer one that asks.

Quirky itself makes sure of these:

- In text only there is no tool to call. The same goes for a chat that can't show reports.
- In automatic, a second report with the same title replaces the first, and any other is refused with
  a note to answer in text. A report that asks you something is never replaced.
- A report always comes with its summary as ordinary text, and never answers a permission prompt or
  holds one back.

The rest is guidance that a model can get wrong: waiting to be asked, keeping short answers, single
errors and status replies in text, and staying in text when you ask for prose or say that cards are
hard for you to use. Text only is the choice that doesn't depend on it.

Automatic stays a choice because nothing shows yet that it helps.
[The comparison](../../docs/reference/cards-and-prose.md) says what was measured and what wasn't.

### Pinned context

**Context** in a chat's header holds the chat's goal, your pins and what the last request held:

- A pin applies to this chat, to every chat in the workspace, or until the goal changes. A new goal
  replaces the old one, along with the pins that belonged to it. A fork starts with copies,
  and changing one copy leaves the other alone. Removing a workspace removes its pins.
- Pins come after Pi-Bolt's own instructions and your project's `AGENTS.md`. Required ones are sent even
  when they're over the limit; optional ones wait for room, and the sheet says which.
- What an agent pins, with `quirky rpc agentSession.contextChange`, is a suggestion until you choose
  **Pin it**.
- **Last request** is read from the request Pi-Bolt was about to send. Token counts are estimates. Your own
  extensions run after the check and can still change the request.
- Text that looks like a password or key is refused, and so is a link with a user name in it. Pins are
  stored on the computer that runs the chat, not in Pi's session files.

On a phone, a line in the chat says how many pins the last request held.

### Correct a failed check

With `check-correction` on, Quirky reads the checklist as the agent is about to stop. If a check that ran
for your message fails, the agent gets one message with the failure, its location, the expected
outcome and the evidence, and continues once. The checklist then says how that went. It counts as
passed only if the failed checks pass on the final files and no other check fails.

- Each of your messages gets at most one correction. Quirky stores it before the agent hears of it, so
  a reload, a second device or a restart can't start another. If the answer gets lost, Quirky doesn't send it again.
- Your stop, or a message you send, comes before a correction. Pi's saved chat then keeps a line that
  one was offered, not what it asked for, so it can't come back when you turn the module off.
- The agent doesn't wait for a check that is still running or that only CI runs.
- Quirky starts none if the same check already failed on the same files, or once your message took 30
  minutes of work or cost $5. Runs the agent opened itself since your message count too.
- A correction that reaches one of these limits ends before its next model call, and the checklist says
  so. A model call or command that is under way finishes first, so it can go past the limit. The cost
  covers the chat's own model calls, not those of subagents, and is unlimited when Pi doesn't know the
  model's price.

### Versions of edited files

With `edit-versions` on, Quirky saves what a file held before and after each call of the agent's `edit` and
`write` tools. The card under a turn then lists those files under "Edited by Pi", with Undo on the desktop
and on the phone. Undo takes back only these edits. Later changes on other lines stay, and a file changed again on
the same or neighboring lines is left alone. Without the module, or once the versions are gone, the card says why
Undo isn't available. While Pi works, Undo is off until it finishes. The chat stays as it is, and the agent hears
of an undo with your next message.

- Quirky reads the files itself, on the computer that runs the chat, with or without Git. It keeps the versions
  only when the call accounts for the whole change. If you or a program saved the file in the same moment,
  the change can only be reviewed.
- What a shell command writes isn't saved. That includes a specialist's patch, which the agent applies with
  `git apply`. If a command or you change a file between two edits, both edits
  are still kept apart from that.
- A row in the chat says `Not captured` when there is no version: a file over 5 MB, one that isn't UTF-8 text,
  one outside the workspace, one that may hold secrets such as `.env` or anything in `.git`, or an edit Pi
  matched only loosely. The edit itself always goes ahead.
- Versions stay in Quirky's own storage until you delete the chat, for its last 50 turns and up to 32 MB. The
  oldest turns go first. A fork starts without any.
- If a program saves a file and Pi overwrites it before Quirky could look, Quirky may not notice, because
  nothing of that save is left. On Linux Quirky looks within moments. macOS can tell of a change in a folder
  later than that, and this hasn't been tried with Pi-Bolt on a Mac yet.

### Ask about code

With `language-tools` on, the agent gets five tools for TypeScript and JavaScript, served by the language
server that is part of Quirky. They only read files, but they add to what the model is sent, so like
every module that does, this one runs only on tested versions:

| Tool                     | What it answers                                                          |
| ------------------------ | ------------------------------------------------------------------------ |
| `quirky_symbol`          | The type, signature and documentation of a name                          |
| `quirky_definition`      | Where a name is defined                                                  |
| `quirky_references`      | Every use of a name                                                      |
| `quirky_implementations` | What implements an interface, abstract class or method                   |
| `quirky_diagnostics`     | Compiler errors, with the ones the agent's edits brought in listed apart |

- Every answer names the files, lines and columns from 1, and the version of each file it was read from. It
  says when it covers only part of the code or left something out. An answer about a text that changed
  meanwhile is thrown away and asked again.
- "New" means since the agent first used `edit` or `write` on a file, counted anew when Pi-Bolt starts again. What a shell command changed isn't
  followed, so once one ran after an edit, a check says it can't be sure which errors are older. Half a
  second after the agent stops editing, Pi-Bolt's strip shows how many new errors there are. Only
  `quirky_diagnostics` tells the agent.
- The settings come from the nearest `tsconfig.json` or `jsconfig.json`. If that one doesn't list the file, they
  come from the first project it refers to that does. When none does, errors are listed but never called new.
- Quirky looks through up to 20,000 script and JSON files of a workspace, plus the file asked about. Past that an
  answer says that it is partial, and nothing is checked by itself. A project that is too much for the server's 3
  GB of memory gets no answer. After a question that failed or took too long, checks wait until one works. In a
  folder without git, a file past the first 100,000 may not be found, and the tool says so.
- Chats share one server for each workspace and project file with each other and with plugins that ask through
  `languageNavigation`, and none sees another's unsaved or earlier text. Code Intelligence keeps its own index
  and uses no server, so the tools work with it turned off. A server stops after five minutes without a
  question.
- When there is no answer, the tool says why and tells the agent to use `grep`, `find` and `read`. That is so for
  another language, for a server that stopped, and for a workspace on another computer.
- The tools are there from the next message on once the workspace has such a file.

### See what a change affects

With `change-impact` on, the agent gets two more tools for TypeScript and JavaScript. The
[Code Intelligence plugin](../code-intelligence/README.md) answers them, so it has to be on, at least
version 1.1.0 and granted to the chat's project or folder. The plugin owns the index; Pi-Bolt keeps none.

| Tool                   | What it answers                                                                  |
| ---------------------- | -------------------------------------------------------------------------------- |
| `quirky_change_impact` | What depends on the agent's edits, or on a function, type or message             |
| `quirky_trace_flow`    | Which code handles a function's calls and messages, across processes and plugins |

- For its own edits the agent gets the names whose signature changed apart from those where only the code
  inside did, the code that uses them by surface (such as desktop, mobile and runtime), new compiler errors in
  up to eight of those files, likely tests, the [checks](../../docs/site/content/docs/model/quirky-yaml.mdx#checks) that cover
  them and the rules of `config/ownership-map.json` if the project has one.
- A class counts as changed when other code has to follow, such as for a new abstract member. A change in a
  type is followed through every type of the same file made of it. A comment or another layout changes nothing.
- **These are suggestions.** Nothing in an answer was run, passed or approved.
- Each step names the line that says so. One that the code doesn't settle is marked as inferred, with the reason and
  the other targets it could have. The language server says what it finds for up to three such calls.
- An answer lists what it doesn't cover, such as calls that are only known when the code runs, or users of a
  function whose type the compiler infers from changed code. A long one goes on
  with a cursor, and a step can be opened on its own. If the source, the index or the grant changes, both end.
- The first question indexes the workspace, which takes minutes in one with many thousand files. If the plugin
  has no room for all of it or reading it takes too long, the folder around the edits or the path is indexed
  instead, and the answer says so.
- The same answer isn't sent twice in a row: the agent is told that nothing changed. After a compaction that took the
  answer away it is sent in full again.
- Without the plugin or its grant the agent doesn't have these tools, and Pi-Bolt's strip says why. A grant given or taken
  back counts for the tools after the agent's next answer, and for each question at once: it then says what is
  missing and lists the direct uses the language server knows.
- With [`tool-selection`](#choose-tools-for-a-task) on, the plugin's own tools of the same name aren't added a second time.

### Delegate bounded tasks

With `delegation` on, the agent gets a tool named `delegate`. It hands one to four tasks to specialists, and
stays responsible for what it does with their answers.

| Kind          | What the specialist does                                                                                                      |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `investigate` | Answers a question. It only reads.                                                                                            |
| `review`      | Judges a finished edit task, or the uncommitted changes in the workspace, and ends with accept or change. It only reads.      |
| `edit`        | Changes files in its own copy of the workspace, uncommitted work included. The result is a patch. Nothing applies it for you. |

Each specialist is a new session of the same Pi-Bolt, with a card in the chat on the computer and on the phone. The
card shows its state, model and cost, opens what it did, and stops it. Quirky holds it to its task, whatever
its model does:

- It gets the files and tools the agent named, and never a tool the agent doesn't have at that moment. A link never
  leads it out of the workspace or its copy. There is no shell, no way to delegate further, and no extension, skill or MCP server.
- It stops at its deadline (10 minutes unless the agent names another, at most 15) and at its budget (1 dollar, at most 5).
  The reply that goes over the budget is the last one it pays for. A model without a price stops only at the deadline.
- Each task counts as a consult, also when it stops at its budget or fails later on. When one of your messages leads to
  more than **Settings → Peers → Consults per message** allows, the chat asks you first.
- A review never runs in a session that wrote what it reviews. If it used the same model, the answer says so.
- Before the answers, the agent reads which reviews contradict each other, which patches don't fit together, and which
  no longer fit the workspace.
- A chat that a plugin started with a limit, or without your own settings, gets no specialists, because its bounds
  would not hold them.
- When a review is missing, the agent is told to go on alone and to name it to you. That also holds when delegation
  can't work here.

If you stop the agent, what it waits for stops too, and closing the chat stops all of its specialists. So does
**Start fresh**: the new chat starts once their programs are proven gone, and it is told how many answered but nothing they
wrote. What they cost and the consults they used still count. Turning the module off, or declining the extension, stops
the specialists of every chat too, and the agent gets nothing they hadn't answered it with. Results of background tasks come with your next message. If
Quirky quits, it ends the programs that are left when it starts again and tells the agent once what is
missing; edits that weren't finished are lost.

**Your other Pi extensions don't watch the specialists.** If one of them blocks files or commands, a specialist
isn't held to that. It doesn't know models that an extension adds either.

Edits need a workspace that is the top folder of a Git checkout. In any other folder the agent can delegate only
investigations and reviews.

### Ask the owners of a change

With `ownership` on, the agent gets a tool named `change_owners`. The [Ownership plugin](../ownership/README.md) answers it,
so it has to be on, at least version 1.1.0 and granted to the chat's project or folder, with a map you accepted.
The plugin keeps the owners, rules and decisions. Quirky reads the files and decides what still holds the work.

The agent says what it will change with `plan`. For each area it then reads the constraints, what is decided and
which other open changes conflict. An area it edits without a plan is added by itself. Where no rule, answer
or exception of yours covers the work, Quirky has the owners asked, all at once. An owner that the plugin starts is
another agent session, which costs what any session costs.

| How an area takes part | When                                                                                        | What it does                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Advice                 | Always, until you choose more                                                               | The agent reads it. It holds nothing.                                                                          |
| A decision             | You turned enforcement on for the area in Ownership                                         | The work stays open on the chat's [checklist](#correct-a-failed-check) until someone else agrees.              |
| Only specialists       | The agent asked for it, `delegation` is on and the workspace is a Git checkout's top folder | Its files count only as an [edit specialist](#delegate-bounded-tasks) left them. Anything else holds the work. |

- **Quirky compares the files themselves**, so an edit by a shell command, a background program or another chat counts too. It looks
  when the agent stops, and again every 45 seconds, later every five minutes, for up to a day after the last activity.
- An approval is for the exact files it was given for. When those change, it no longer counts, and the owners are asked again, also ones that nobody
  had thought of. A constraint stays visible.
- **No answer is never an approval**, and neither is the agent's own review. After an objection the agent gets one run to act on it, then
  the question goes to you. An unanswered one goes to you after 30 minutes.
- No rule in Pi could keep other programs out of an area, so _only specialists_ doesn't rest on one: specialists work in
  copies, and Quirky compares their patches with your files. It doesn't stop another edit; it shows it and holds the work.
  Where it can't compare, it refuses and says why. The agent can't take it back, not even by closing the change. You can, with an
  exception or by closing the change in Ownership.
- A specialist's patch counts for a file only if its copy began with what the area held when it was left to them, or with other
  specialists' work. Undo another edit first, or their patch hands it back. A program that writes into a specialist's copy while
  it works passes as that specialist.
- One chat sends at most 12 questions a day. For advice an area is asked at most twice.
- An open decision doesn't stop the agent, block a commit or a merge, or start a correction. For a merge, call `ownership_gate`
  from a pipeline check.
- What holds the work, and why, is in the chat on the computer and on the phone. You answer in Workstreams, also on a phone.
- In a folder without Git only planned files can be compared, so a required decision always goes to you there. Files that Git ignores aren't seen.
- On a remote host the plugin has to be on and granted there. When you turn the module, the plugin or its grant off, the chat works as it
  did before and nothing is held. If the plugin only fails to answer, what it required stays open, and so does work it hasn't looked at yet,
  unless it said that nothing in the project needs a decision. Work from before you granted the plugin counts too.

### Project knowledge

With `project-knowledge` and `pinned-context` on, the agent can propose what later chats on the same
project should know: a decision, something that must always hold, a known failure, guidance, a
pattern or a preference. Each entry names the files and code it is about, where it came from, how
sure it is and when to stop trusting it.

- **A proposal is sent to no chat** until you approve it, or until a check from `quirky.yaml` that the
  agent named fails before the chat's change and passes after it. That shows the change worked, not that
  the agent worded the entry well, and Quirky says so next to it. An answer from `language-tools` or
  `change-impact` never counts as that check. A check never replaces an entry you approved.
  Preferences, decisions, guidance and entries taken from a linked source always need you. The check counts
  only once the agent changed one of the entry's `paths` with `edit` or `write`: Quirky can't tell which
  files a `bash` command changed.
- **Each request gets a few entries**, at most 8 and about 1,200 tokens, after your pins and only in
  the room they leave. Quirky picks them by the words of your last message and the goal, and by the
  files and names the chat changed. A message you send while the agent works counts from the next request.
- **An entry that was sent stays** while it may be sent, until one that fits the work better needs its
  place. Entries are always sent in the same order. The block stands at the start of the chat, so each
  time it changes, the provider reads the messages after it again.
- **An entry is held back, not rewritten,** where a name it is about is gone, a file it watches changed,
  its check fails, its source changed or was withdrawn, or it goes against your pins or an
  `AGENTS.md` or `CLAUDE.md`. For the last one, the agent has to quote the instruction and Quirky looks for the
  quote. Files are read in the chat's own folder, so a branch holds nothing back elsewhere. **Still
  true** counts for that folder only; every other worktree keeps judging by its own files.
- **An undo counts too.** If it brings back files the entry's check failed on, the entry is held back until
  the files match a pass again.
- **A pass during a [correction](#correct-a-failed-check) doesn't count yet.** Until the agent's turn ends,
  it puts no proposal in use and brings no entry back.
- **Quirky watches single files that are there.** It refuses a proposal that asks it to watch a folder or a
  pattern such as `src/**`.
- **Context** on the desktop, and **Project knowledge** below the messages on a phone, show every entry
  with its source, its history and why it is or isn't sent. Approve, correct, reject or delete it
  there. You can add your own on the desktop. If an entry changed since you opened the list, your choice
  isn't applied and you see it as it is now. With the module off, a phone shows this only while entries are left.
- **An entry that would replace another shows its words first.** If you reject or delete the
  new one, the old one comes back.
- **Deleting removes the words** from the entry and its history on the computer that runs the chat. Messages in
  chats stay as they are, and removing a bookmark an entry was taken from deletes nothing here.
  Removing a folder workspace, or a project without a Git remote, deletes its entries. A project with a
  remote has them again once you add it back, and removing a worktree keeps its project's.

Measured on the requests themselves, with a local stand-in for the model, twelve entries, and a file read
after each message:

| Replay, without and with the module       | All requests           | Bytes a cache can't reuse | Chat read again |
| ----------------------------------------- | ---------------------- | ------------------------- | --------------- |
| Nine messages about one thing             | 390 KB → 459 KB (+18%) | 35 KB → 39 KB (+11%)      | 0 → 0 times     |
| Nine messages that go round three things  | 390 KB → 464 KB (+19%) | 35 KB → 50 KB (+45%)      | 0 → 2 times     |
| Twelve messages, each about something new | 632 KB → 742 KB (+17%) | 44 KB → 270 KB (+513%)    | 0 → 11 times    |

A chat that turns to something new with every message is the expensive one: each new entry makes the
provider read the chat again. The table is for Pi-Bolt 1.7.2. On 1.5.0 and 1.6.0 each of these chats is read
once more, because the system prompt names a module's tool only from the second request on. Whether a real
model works better with the entries isn't measured. The numbers are in
[`project-knowledge-measurements`](../../config/scripts/pi-bolt-probe/project-knowledge-measurements).

Entries stay on the computer that runs the chats, in that project or folder. No other project sees
them, and an agent can't read or change them through `quirky rpc`. Text that looks like a password,
a key or an agent's private reasoning is refused.

### Choose tools for a task

With `tool-selection` on, type one of these in a Pi-Bolt chat. The answer shows in the status strip of
Pi-Bolt's chat view; Quirky's built-in view and the phone don't show it:

| Command                    | Tools the model is shown                                                    |
| -------------------------- | --------------------------------------------------------------------------- |
| `/quirky-tools explore`    | `read`, `grep`, `find`, and the code tools without `quirky_diagnostics`     |
| `/quirky-tools edit`       | `read`, `grep`, `find`, `edit`, `write` and all code tools                  |
| `/quirky-tools verify`     | `read`, `grep`, `bash`, `quirky_diagnostics`                                |
| `/quirky-tools review`     | `read`, `grep`, `find`, all code tools, and `bash` in a git worktree        |
| `/quirky-tools all`        | Everything the chat started with, which is also what you get until you pick |
| `/quirky-tools pin <tool>` | Keeps that tool in every task; `unpin` undoes it                            |
| `/quirky-tools`            | Changes nothing and says what is held back, added and pinned                |

The code tools are those of [`language-tools`](#ask-about-code), when that module is on. The two of
[`change-impact`](#see-what-a-change-affects) stay in every task but `verify`, which keeps only `quirky_change_impact`.
`present` is held back by every task but `all`, unless reports are automatic.

The model also gets `quirky_find_tools`. It brings back a tool that is held back, and it adds reads
that plugins declare and that you granted to the chat's own project or folder. When its words match
nothing, it names what there is, so the model can ask by name. It never adds a tool that makes
changes: it only names it.

A grant you give or take back counts from your next message. Quirky also checks it again on every
call, so a tool found earlier stops working when you take the grant back. A pinned tool comes back
when you grant it again. If a plugin doesn't answer, the chat keeps the tools it had from it.

**This isn't a permission.** A tool that is held back still runs if the model calls it by name.
Tools you or another extension turned on are never held back, nor are `change_owners`, `delegate`,
`project_knowledge` and `quirky_recall_output`, and none is replaced: if a name is already taken, the chat says so.

Pick a task before you start, not in the middle. Measured on the requests themselves, with a local
stand-in for the model, exploring, verifying and reviewing sent about 28% fewer bytes and editing
3% fewer. But each change in the middle of a chat makes the provider read the tools, the prompt and
the messages again: a chat that explored, edited and then verified had more than twice as many
bytes that a prompt cache couldn't reuse. Finding a tool that is held back costs as much: an edit
that then had to find `bash` sent 37 to 49% more bytes, about twice as many of them not reusable,
and 76 to 88% more when the first search missed. With no task picked, the extra tool adds about 5%.
Whether a model picks better or worse with fewer tools isn't measured. The numbers are in
[`tool-selection-measurements`](../../config/scripts/pi-bolt-probe/tool-selection-measurements).

### Shorter output

With `shorter-output` on, three kinds of tool output go to the model shorter. Only the request
changes; Pi's saved chat keeps every output whole.

| Output                                                       | What the model gets                                                                                   |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| A build, test or install log of more than 4,000 characters   | How it ended, its first and last lines, and the lines that name errors and places. Gaps are numbered. |
| A file read again without a change                           | A note that it is the same as before                                                                  |
| An earlier read of a file that was read again after a change | A note with the revision of the earlier text. The newer text stays whole.                             |

Nothing else is shortened: not your messages, your pins, project knowledge, a failed read, or a command
that shows content, such as `cat`, `grep` or `git diff`. That includes `head` or `tail` of a file beside a build,
and a build tool asked to print its settings or a list. A command Quirky doesn't know counts as content.

A shell can hide that a build failed, as in `npm run build | tail`, `npm test || true` or
`make; echo done`. For such a command the model is told that the exit status can't be relied on, never
that it succeeded. If any line names a problem, it gets as many lines as for a failed build.

**Reading it back.** Quirky first stores the original on the computer that runs the chat; if it can't,
the output goes out whole. The model gets `quirky_recall_output`, which returns the lines it asks
for, by operation, or by file and revision. Only the chat that made an output can read it. An
original expires after a week, or sooner when a chat has more than 4 million characters of them or
the computer more than 64 million. Quirky deletes expired text when its chat host starts and every
hour while it runs, even if you turned the module off. An expired original is called expired, never
replaced by something else. An output over 262,144 characters, or with a line over 8,000, is never shortened.

**When it steps back.** If the provider refuses a shortened request, Pi repeats it unchanged in the
same turn. If that works, the chat sends everything whole until its process ends, and says so. The
one trace in Pi's saved chat is a sentence added to the refused reply's error. If you turned off Pi's
retries, your next message goes out whole instead. A request with a compaction that the provider made
or signed is never touched, because no tested build has been shown to handle one.

A prompt cache only repeats a request up to its first change. New logs are therefore short from
their first request on, and an outdated read is replaced only once that saves twice what the
provider has to read again, or when the chat fills half its context window.

Replayed in the real program with a stand-in that acts only on what each request shows:

| Replay, with whole and with shorter output       | All requests    | Bytes a cache can't reuse | Outcome                           |
| ------------------------------------------------ | --------------- | ------------------------- | --------------------------------- |
| A long successful build, then five questions     | 64% fewer bytes | 58 to 68% fewer           | Same                              |
| The same, then a question about a line left out  | 53 to 54% fewer | 56 to 65% fewer           | Same, with one more request       |
| A long failed build, fixed one error at a time   | 74% fewer       | 75 to 79% fewer           | Same: both errors found and fixed |
| Eight edits of one file, each followed by a read | 49% fewer       | 19 to 24% **more**        | Same: all eight edits made        |

With a cache write at 1.25 and a read at 0.1 of the price of plain input, the edits still come out 18 to
20% cheaper. The extra tool makes a chat's first request 9 to 12% larger, so a chat with no long
output costs slightly more. Whether a real model works as well this way, and how often it reads
something back, isn't measured. The numbers are in
[`shorter-output-measurements`](../../config/scripts/pi-bolt-probe/shorter-output-measurements).
The [harness benchmark](../../docs/reference/harness-benchmark.md) can measure outcomes with a real
model, but its Pi-Bolt arm runs Pi without Quirky, so it first needs an arm that turns this module on.

Your own Pi installation, settings and extensions aren't changed: Quirky names its extension only
when it starts a chat. [Agent extensions](../../docs/readme/plugin-sdk.md#agent-extensions)
explains approval, the connection to Quirky and how to add a module.

[Agent harnesses](../../docs/readme/plugin-sdk.md#agent-harnesses) and
[Chat views](../../docs/readme/plugin-sdk.md#chat-views) explain approval, server limits and
where plugin agents are offered.

## Publish a release

Pack it with the `quirky` command of the oldest released Quirky it should run on. `quirky plugin pack`
writes that version into `engines.quirky`, so an older Quirky asks for an update instead of failing on
a manifest it can't read. Quirky 2026.1224.0 and earlier can't read the `extension` field, and a build
from source still carries the last release's number, so don't publish what one of those packed.

## Test the plugin

With `sdk/` in place:

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
quirky plugin pack --json > release.json
node --test release.test.mjs
```
