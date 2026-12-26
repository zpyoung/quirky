# Pi Durable (`quirky.pi-durable`)

A separate, experimental agent for trying work that survives a killed worker, a crash or a restart.

**It calls no AI model unless you approve one.** Until then its answers are fixed practice text and it asks
for no sign-in. Its practice edits only touch a file in its own session folder. With an approved model it can
also read and write files in the chat's workspace, but only through this computer: each write waits for your
approval of that exact edit, never overwrites a file that changed since it was read, and is refused when the
workspace moved or the chat was stopped. Every chat says which it is in its first
line. Use it to try the recovery, not to get work done. As for any other chat, Quirky itself can ask the agent you chose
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
| `plan: wait:600 \| edit:later` | Waits ten minutes, then makes an edit                    |
| `plan:`                        | Ends the plan, and gets a practice reply                 |

Stop the worker's process, or Quirky itself, while one of these runs. The work goes on by itself where it
was, and nothing is sent or edited twice. If the worker died during an edit, nobody can tell whether the
edit happened. The chat then asks you, and every later edit waits for your answer.

## When it goes on by itself

Saved work needs no open window and no message. Quirky starts the worker again when its computer has Quirky
running and a wait is over, a worker died, or Quirky itself restarted.

- **A chat that only waits uses no process.** After the usual idle time Quirky ends its worker, and the chat says
  until when it waits. A wait that ends while the computer sleeps or Quirky is closed is taken up afterwards, once.
- **A worker that keeps dying is not started forever.** After three starts in a row, spread over about
  three minutes, the chat says so and waits for a message.
- **Stop stays stopped, and a closed chat stays closed.** Neither goes on until you send a message.
- **An answer that was cut off is written again, whole.** It takes the place of what there was of it, and the chat
  says where it was cut off.
- **Model work follows the approval.** A model that isn't approved for unattended work isn't asked by itself. That
  chat goes on with your next message. If you remove a model while its chat waits, the work stays saved, and it goes
  on about a minute after you approve the model again. The same goes for a spending record that can't be read and
  then can. The chat says when it can't.

## When it refuses

The chat says why, nothing in the saved session changes, and Quirky doesn't try again by itself:

- The plugin is older than the one that saved the chat, or lacks a kind of task the chat still has to run. Update
  the plugin, then send a message.
- Another computer, profile or chat saved the session, or a newer worker has it.
- The disk is full, read-only or damaged. Fix that, then send a message.

## Use an AI model

A person approves each model on the computer that runs the chats, and gives that computer its own API key:

```sh
quirky plugin approve-model quirky.pi-durable --model anthropic/<model> --context-window 200000 \
  --effort low --effort high --daily-limit 5
quirky plugin models quirky.pi-durable
quirky plugin remove-model quirky.pi-durable --model anthropic/<model>
```

The first one asks you to type `yes`, and then asks for the key without showing it. It works for `quirkyd`, and
for `quirky serve` with no window. The desktop app can't approve models yet.

- **Choosing.** The approved models then show in the chat's model picker, on the desktop, on the phone and for a
  paired computer. A chat keeps the practice model until you pick another, and Quirky never picks a different
  one for you.
- **Cost.** Quirky checks the spending limits before each request, including retries, compaction and work given to a
  child conversation, and counts each request once. It needs a price: its own list has some models, and
  `--rates input,output` gives one for the rest. The amount is an estimate, not your provider's bill.
- **Unattended work.** A model answers messages a person sent. Work that a restart resumes, or that an agent or a
  script asked for, is refused unless you pass `--allow-unattended`. A message that had no whole answer yet when
  Quirky or the agent ended counts as such work, so send it again. A model billed by use needs a spending limit
  as well. One approved with `--flat` doesn't, because Quirky counts no cost for it.
- **Keys.** A key is sealed on the computer you typed it on. The agent's program never gets it: Quirky adds it to
  each request on the way out. Another computer needs its own approval and key.
- **Not supported.** Subscription sign-ins, and the sign-ins Pi or Pi-Bolt has. Quirky doesn't read those.

A chat says why it could not use a model: no usable key, a model that isn't approved on that computer, a
subscription, no price, a limit, a key the provider refused, its rate limit, or a lost connection. Each request
is recorded in `model-requests.jsonl` beside the chat's database: what was chosen, what the provider says
answered, its limits, price source and amount. It has no message text and no key.

## What it cannot do

- **Fork or rewind a saved session.** Quirky starts a new saved session from the visible messages, and the
  chat says so.
- **Add images, compact the chat when you ask, or show token use.** With an approved model it compacts a long chat
  itself.
- **Go on without its saved session.** If the file is gone, the chat says so and stays readable.
- **Run shell commands or load extensions.** Its only workspace tools are reading and writing one text file at a
  time, through this computer. There is no shell to escape the workspace boundary or to redo a write nobody
  can prove happened.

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
