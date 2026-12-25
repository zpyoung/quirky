# Pi Durable (`quirky.pi-durable`)

A separate, experimental agent for trying work that survives a killed worker, a crash or a restart.

**It calls no AI model.** Its answers are fixed practice text, it asks for no sign-in, and its edits
only touch a file in its own session folder. Every chat says so in its first line. Use it to try the
recovery, not to get work done. As for any other chat, Quirky itself can ask the agent you chose
under Settings to name a chat from its first message. Turn off automatic chat names to stop that.

It is not Pi-Bolt. The two share no program, settings, sessions or approval, and installing or removing
this one changes nothing for the other.

## Turn it on

The plugin is not bundled with Quirky, and it does nothing until a person on the host that runs the
chats allows its agent:

1. Turn on the plugin system in Settings → Plugins.
2. Link this folder with `quirky plugin link`, or install a release made with `quirky plugin pack`.
3. Choose **Review** on the agent and allow it. On a server with no window, run
   `quirky plugin approve quirky.pi-durable` there.

The host needs the `pi-durable` driver and its `agentHarness.durable` contract. A host from before the
driver refuses the plugin, and its message names `driver` and the ones it does know. It never runs the agent
some other way.

## Try it

Any message gets a practice reply. A message that starts with `plan:` picks the steps:

| Message                        | What it does                                             |
| ------------------------------ | -------------------------------------------------------- |
| `plan: stream`                 | Answers slowly, so there is time to steer, queue or stop |
| `plan: edit:first`             | Makes one edit in the session folder                     |
| `plan: edit:first \| edit:two` | Makes two edits, one after the other                     |
| `plan:`                        | Ends the plan, and gets a practice reply                 |

Stop the worker's process while one of these runs, then send another message. The work goes on where it
was, and nothing is sent or edited twice. If the worker died during an edit, nobody can tell whether the
edit happened. The chat then asks you, and every later edit waits for your answer.

## What it cannot do

- **Fork or rewind a saved session.** Quirky starts a new saved session from the visible messages, and the
  chat says so.
- **Choose a model, add images, compact the chat or show token use.** There is no model behind it.
- **Go on without its saved session.** If the file is gone, the chat says so and stays readable.

## Files

| Path                        | Contents                                                                |
| --------------------------- | ----------------------------------------------------------------------- |
| `bin/pi-durable-worker.mjs` | The program that runs, built from `worker/`. Don't edit it.             |
| `bin/bundle-record.json`    | Its digest, and the version and license of every package inside it      |
| `worker/`                   | The worker: its guards, tools, practice model and the feed Quirky reads |
| `build-worker.mjs`          | Builds the program. `--check` compares it with its sources              |

The program is committed as one file, because the library installs 92 packages (105 MB) and one of them has
an install script. The app does not depend on any of them. To change the worker:

```sh
npm ci --ignore-scripts
npm run build
node ../../config/scripts/pi-durable-prototype/run-recovery-cases.mjs --sweep 6
```

`npm ci` makes this folder too large to link. To try your change, run `quirky plugin dev` here and then link it: Quirky
then loads a copy of only the files the manifest names.

The last command kills and reopens the built program at every recorded point. It fails on lost input, a
repeated or unauthorized edit, a second writer, or an uncertain edit that nobody was told about.

Each chat's database is on the host that runs the chat, beside its other session data:
`pi-durable-sessions/<chat>/<saved session>/session.sqlite`. It never goes into the workspace.
