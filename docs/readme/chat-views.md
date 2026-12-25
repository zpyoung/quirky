# Views in chat: a guide for producers

A producer is an agent, or a script an agent runs, that shows something in its own chat with
`quirky view`. This guide covers a read-only comparison, one explicit choice, a grouped form and a
card about a resource. It works the same from every agent Quirky runs as a chat, and needs no plugin.

An agent gets the same steps, plus every component and what its host supports, from
`quirky view guide`.

## Show a view

Start from a shipped example. `--example` prints a spec, needs no running Quirky, and works in any shell:

```sh
quirky view guide --example choice > "$QUIRKY_CHAT_SCRATCH_DIR/view.json"
quirky view open --spec "@$QUIRKY_CHAT_SCRATCH_DIR/view.json" --json
```

`QUIRKY_CHAT_SCRATCH_DIR` is the chat's own folder, set while **Settings > Chat > Inline visuals** is on.
Without it, use a temporary folder, so these files don't end up in the project.

| Example                | What it shows                                                       |
| ---------------------- | ------------------------------------------------------------------- |
| `comparison`           | A read-only table and a recommendation. It takes no answer.         |
| `choice`               | One decision. Each button is an answer.                             |
| `form`                 | Questions in sections, answered together with one button.           |
| `resource`             | Values from a provider, with where and when they were read.         |
| `resource-unavailable` | The same card when the provider can't be read: the reason, no data. |

`quirky view open` runs inside a chat and shows the card there. Its result has the `viewId` and
`version` you need to change the card later. This is `choice`:

```json
{
  "title": "Shrink the login bundle",
  "interaction": {
    "version": 1,
    "mode": "action",
    "text": "Shrink the login bundle: lazy-load zxcvbn, or keep it as it is?"
  },
  "root": {
    "type": "stack",
    "children": [
      {
        "type": "markdown",
        "props": {
          "text": "Lazy-loading saves **14 KB** on first paint."
        }
      },
      {
        "type": "button",
        "props": {
          "label": "Lazy-load zxcvbn",
          "action": "lazy-load",
          "variant": "primary"
        }
      },
      {
        "type": "button",
        "props": {
          "label": "Keep it",
          "action": "keep"
        }
      }
    ]
  }
}
```

`interaction` is what makes a card ask. `mode` is `action`, where each button answers, or `form`,
where one button submits every field. `text` is the question in plain words. Quirky shows it wherever
the buttons can't be drawn. Leave `interaction` out for a card that only informs.

### Say it in the message too

Always write the gist in your message, and for a question, the options. Someone on an older app gets a
read-only card or a line of text. When the result has `nextSteps`, the card can't be answered on this
host, so the message is the only way to ask.

Never ask for a password, token or key in a view.

## Change a view

Send the version you read. If someone else changed the card first, nothing happens to it:

```sh
quirky view patch --id <viewId> --expected-version 1 --patch @patch.json --json
```

```json
{
  "ops": [
    {
      "op": "replace",
      "path": "/root/children/0/props/text",
      "value": "Lazy-loading saves **16 KB** on first paint."
    }
  ]
}
```

A patch applies whole or not at all, and the patched card must still be valid. `--expected-version`
is required for a card with an `interaction`.

| Result                                            | What to do                                                                                                    |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `stale-version`                                   | Nothing changed. Run `quirky view get`, look at the card again, then decide whether to retry.                 |
| `answered` or `closed`                            | The card is final. Open a new one for a new question.                                                         |
| `agent_session_operation_unknown`                 | The reply was lost. Run the same command again with `--operation-id <id>` from the error. It can't run twice. |
| `version-required`                                | The card asks a question and you left out `--expected-version`. Nothing changed.                              |
| `invalid_spec`, `invalid-spec` or `invalid_patch` | Fix what the error names. Nothing changed.                                                                    |

`quirky view close --id <viewId> --expected-version 2` ends a card that no longer applies. A read-only
card can't become a question later.

## Read the answer

An answer arrives as an ordinary user message that starts with `My answer to`, once. End your turn after
asking: no view command waits. If the person replies in their own words instead, use that.

Four things look alike and mean different things:

| What the person sees                                           | What it is                                               | Who waits for it                 |
| -------------------------------------------------------------- | -------------------------------------------------------- | -------------------------------- |
| A card they submitted                                          | A choice, recorded on the card and sent as their message | Nobody. A new turn starts.       |
| A message they typed                                           | An ordinary message, whether or not a card is open       | Nobody. It leaves the card open. |
| A question from `quirky ask`, or the agent's own question tool | A dialog in a running turn                               | The agent, until it's answered   |
| A tool or permission prompt                                    | An approval                                              | The tool                         |

**Submitting a view never approves anything.** A button named "Deploy" is a message saying the person
chose Deploy. The deploy command still asks for its own approval, and a pending approval stays pending.

## HTML pages stay separate

An agent can also write an HTML page to its chat's scratch folder and put a
`::quirky-visual{file="…"}` line in its reply. That path is unchanged. The page runs in a sandbox with no
network requests, isn't versioned, and can't take an answer. Use a view for anything the person should
answer.

## Cards about a resource, and what may be saved

Three things can show the same data. They differ in what is kept and who agreed to it:

| Kind                                             | What is kept                                                       | Who agrees                                                            |
| ------------------------------------------------ | ------------------------------------------------------------------ | --------------------------------------------------------------------- |
| A card in a chat                                 | The spec, in that chat's history                                   | Nobody. It's a message, and it holds the values it was opened with.   |
| A read-only definition for a project             | The approved definition and the resources it names, never the data | The owner reviews a preview and saves it                              |
| A plugin's [chat view](plugin-sdk.md#chat-views) | Code from the plugin                                               | The owner allows it on each desktop, because it runs with full access |

A card can't be turned into a definition, or into a plugin, by saving its spec. Keep the spec yourself and
open it again if you need it.

### Definitions a project keeps

An agent proposes a definition with `resource_view_preview`, a tool of any plugin that offers
[agent-authored views](plugin-sdk.md#agent-authored-views). `quirky view guide` describes it on hosts that
support it, and `quirky view guide --example definition` prints this one:

```json
{
  "version": 1,
  "title": "Run progress",
  "description": "Shows how many stages of one pipeline run are done, and what it cost so far.",
  "sources": [
    {
      "id": "run",
      "provider": "quirky.pipelines",
      "type": "run-delivery",
      "key": "run_7f3a",
      "schema": 1
    }
  ],
  "blocks": [
    {
      "template": "progress",
      "label": "Stages done",
      "done": {
        "source": "run",
        "record": "summary",
        "field": "progress.done"
      },
      "total": {
        "source": "run",
        "record": "summary",
        "field": "progress.total"
      }
    },
    {
      "template": "metric",
      "label": "Cost so far",
      "value": {
        "source": "run",
        "record": "summary",
        "field": "cost.micros",
        "format": "money",
        "currency": "cost.currency"
      }
    }
  ]
}
```

Each source names a resource type that a plugin registers, and each value names one field of it. The
definition holds no values. `description` is the fallback text: an app without saved views shows it, with the
names of the sources and fields, and offers no way to approve.

| Step    | What happens                                                                                                                                                                                     |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Preview | It opens in the agent's chat, with today's values, and saves nothing. The tool returns its `viewId`. It is gone after a day, or when the host restarts.                                          |
| Decline | The preview closes and nothing was saved.                                                                                                                                                        |
| Approve | The host keeps the definition under the same `viewId`, as `revision` 1. If the definition or its access changed since it was opened, nothing is saved and the owner looks again.                 |
| Reopen  | The host reads the values again under today's access. A field that was withdrawn is named, without its value. A source whose plugin was removed shows no values.                                 |
| Change  | The agent proposes a new definition with `revises` set to the `viewId`. The saved one stays until the owner approves. Bringing back an earlier version also makes a new `revision`.              |
| Remove  | The view and its earlier versions are gone, and opening it answers `unavailable`, `missing`, as for one that was never saved. The chat, the resources and each plugin's access stay as they are. |

Only the owner approves, declines, restores or removes. They do it in the chat card, or under **Saved views**
in the workspace's `+` menu or on the phone. No command, tool or worker call does it for them.

A definition can't run code. One with a script, a link, markup or a template of its own is refused whole.

### What may be saved

A plugin that reads [live resources](plugin-sdk.md#live-resources) can keep a reference to one:

- **Save** the resource's `address`, as `readResourceAddress` returns it. It names the host, provider,
  project, type, key and schema version, and grants nothing.
- **Don't save** a cursor, subscription, `grant`, credential, plugin generation, view operation ID or
  the values themselves. A card's `viewId` is only good in the chat that opened it.

Once the owner has approved a definition, you can also save its `viewId` and `revision`, with the key of the
plugin that proposed it. Don't save the `viewId` of a preview, or a review token. Both expire, and neither
shows that the owner agreed.

Opening a saved address checks today's access, every time. `resource` shows the values it gets.
When there are none, whether the grant was withdrawn, the provider removed or the resource deleted, show
`resource-unavailable`. Don't fall back to values from before: the person may no longer be allowed to
see them. Nothing in an address can restore access, and an address with any extra field is refused.

Comparisons, choices and forms need no provider, so they work without any of this.

## When something goes wrong

- **The command fails.** It prints an error code and what to do next, and exits non-zero. A refused spec
  lists each problem by path.
- **The card says the answer wasn't sent.** An accepted answer is `queued`, `sending`, `sent`, `failed`,
  `canceled` or `unconfirmed`. The card shows which. It keeps the answer in all of them, and only one is
  ever accepted.
- **Look for refusals in the log.** Each host writes them to `logs/main.trace.ndjson` in the desktop's
  data folder, or `logs/quirkyd.trace.ndjson` on a headless host. Look for `agentSession.view-reply` and
  `agentSession.view-publish`. An entry has the reason and a method or outcome, never a title, value or
  view ID. The same refusal is written once in five minutes, with the number of repeats in
  `suppressed`.

## Turn answers off

Answers are on by default. To stop a host from taking them, turn off **Settings > Chat > Answers from
cards** there, or run this with `--environment` for a paired host:

```sh
quirky settings set nativeChatViewReplies false
```

It takes effect at once, needs no restart, and changes no history:

- Cards still open, and answered cards still show their answer. New answers are refused, and nothing is
  sent to the agent.
- `quirky view open` returns `nextSteps`, so agents ask in their message. People reply there.
- A chat that was already open can keep its buttons until it's reopened. Using one says the answer wasn't
  sent.
- Only this host's own chats are affected. A phone that reaches another host through this desktop can still
  answer there.
- HTML pages and read-only views aren't affected.

Set it to `true` to turn answers back on. Cards nobody answered can then be answered again. A host
from before this setting refuses the command. To go back to an older Quirky, there is nothing to
migrate: it reads the same history and draws the same cards, but takes no answer from them.

## Which versions work together

Each side says what it supports, and neither calls a method the other lacks.

| Host    | App or phone | What the person gets                                                   |
| ------- | ------------ | ---------------------------------------------------------------------- |
| Current | Current      | Cards they can answer                                                  |
| Current | Older        | The question, options and any answer as text. They reply in a message. |
| Older   | Current      | A read-only summary. The agent is told to ask in its message.          |

The checks behind this run in CI. A pass is recorded with its run in
[`config/ui-scoreboard.json`](../../config/ui-scoreboard.json); a row here says what is tested, not that
the current commit passed.

| What                                                                       | Test                                                                                   |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| These examples, in a folder and a worktree, as a paired machine reads them | `tests/e2e/chat-view-publishing-cli.unit.test.ts`                                      |
| Claude and Codex, restart, HTML pages, turning answers off                 | `tests/e2e/chat-view-producer-guide.spec.ts`                                           |
| A headless host with phones, a folder and a worktree                       | `tests/e2e/headless-phone-decision-card.spec.ts`                                       |
| A paired desktop and a paired browser                                      | `tests/e2e/paired-decision-card.spec.ts`, `tests/e2e/paired-web-decision-card.spec.ts` |
| Revisions, two devices at once, an older phone                             | `tests/e2e/native-chat-decision-card.spec.ts`                                          |
| Keyboard, themes, a form across a restart                                  | `tests/e2e/native-chat-decision-form.spec.ts`                                          |
| Reviewing, saving, reopening and removing a definition                     | `tests/e2e/resource-view-review.spec.ts`                                               |
| The example definition, access, versions and refusals, over real run data  | `src/main/plugins/pipeline-resource-view.test.ts`                                      |
| A definition's preview in the agent's chat                                 | `src/main/native-chat/agent-session-wire/resource-view-chat-card.test.ts`              |
| A plugin's chat view and the built-in one                                  | `tests/e2e/plugin-chat-view.spec.ts`                                                   |
| A released build on either side                                            | `tests/e2e/cross-version-wire/cross-version-agent-session-views.unit.test.ts`          |
| A card from a saved address, and its fallback                              | `src/main/plugins/live-resource-card.test.ts`                                          |

Other agents that run as chats use the same command and the same history, but no test here drives a card
from them.
