---
name: quirky-consult
description: >-
  Get a second opinion from another model inside a Quirky chat with `quirky consult`. Use when a
  decision is risky or contested (concurrency, security, data loss, an API you're unsure of), when
  you've gone around the same bug twice, or when the owner asks you to check with a peer such as
  @@neon. Not for routine edits, and never from a peer session.
user-invocable: false
---

# Quirky consult

`quirky consult` sends a brief to one or more peer models and returns their replies. Each peer runs
read-only in its own session on this host and can read the workspace itself. Each reply also lands
in the chat as a card the owner sees. Peers reply only to you; they never edit files.

## When to consult

- Before committing to a risky or hard-to-reverse change: locking, concurrency, migrations, auth,
  deleting data, a public API.
- When you're stuck: the same fix failed twice, or two plausible causes remain.
- When the owner names a peer or asks for a second opinion.

Don't consult for routine work. The owner sets a budget of consults per message. Going past it posts
a question to the owner and waits for their answer.

## Writing the brief

Peers see only your brief. They don't see the chat, your tool calls or the files you read. Make the
brief stand alone:

- State the question in one sentence, and what you'd decide with the answer.
- Name the files and symbols to read, such as `src/main/pty/reattach.ts` and `renewLease()`. The peer
  reads them itself, so don't paste whole files.
- Say what you already believe and why, so the peer can argue with it.

## Running it

```sh
quirky consult neon fable "Is setting the quarantine flag before swapPty() safe? See src/main/pty/reattach.ts"
quirky consult codex/gpt-6 "<brief>"          # ad hoc: harness/model, nothing saved
quirky consult --fresh fable "<brief>"        # end fable's session and start a new one
```

- A peer is a saved peer name or `harness/model`. The first word that is neither starts the brief, so
  quote the brief.
- A follow-up to the same peer reuses its session, with your earlier exchange in context. Use
  `--fresh` for a clean look.
- It prints `{"status":"started","consultId":"..."}`, then one envelope as bare JSON:
  - `done`: `replies` holds each peer's `reply`, or its `failure`.
  - `pending`: still running. Run the `instruction` it gives (`quirky consult wait --id <consultId>`).
  - `declined`: the owner chose not to allow it. Carry on without it.
- Peers can take minutes. Run the command in the background and keep working, then read its output
  when it finishes. The cards land in the chat either way.

If it fails, the exit code says why. `not_found` (3) means no peer has that name. `unavailable` (6)
means the peer's harness isn't installed here or can't be a peer, or that the loop this chat works for
starts no more agents. `incompatible_runtime` means this Quirky host predates consults.

## After the replies

In your next message, name which points you accept and which you reject, and why. Check claims
against the code before you accept them. A peer can be wrong too.

If you and a peer still disagree on something that matters, record it for the owner to settle:

```sh
quirky consult open-point neon "neon says renewLease holds the lock throughout; I think it releases it before the await"
```

## Codex leads

Inside the Codex sandbox the Quirky socket is blocked, so `quirky consult` fails with
`runtime_access_denied` or `EPERM`. Run the exact standalone `quirky consult ...` command with
escalated permissions. Don't chain it with `&&`, `;` or pipes, and don't redirect its output. Quirky
approves a standalone consult command on its own in Ask mode. In Auto mode, Codex's reviewer decides.
Never run `quirky open` or restart Quirky to get around the sandbox.
