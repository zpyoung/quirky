import assert from 'node:assert/strict'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { CALLERS } from './chat-server.mjs'
import { eventually } from './harness-bridge-host.mjs'

export const OLD = 'session-stalled'
const [PREVIEW, START] = ['agentSession.freshStartPreview', 'agentSession.freshStart']
export const EDITED = 'src/retry.js'
const ASKS = 'Quirky read the checks this change needs'
export const FILES = {
  'quirky.yaml': `checks:
  - id: retry-tests
    title: Retry tests
    kind: tests
    paths: ['src/**']
    run: sh check.sh {files}
`,
  // Quirky takes a result only when it could read the folder while the check still ran.
  'check.sh': `sleep 2\ngrep -q fixed "$1" && exit 0\necho "$1:7: expected fixed, got $(cat "$1")"\nexit 1\n`,
  'src/retry.js': 'start\n',
  'docs/plan.md': 'Retry twice, then give up.\n'
}

export const write = (content, file = EDITED) => ({
  name: 'write',
  input: { path: file, content: `${content}\n` }
})
const CHECK = { name: 'bash', input: { command: `sh check.sh ${EDITED}` } }

const blocksOf = ({ content }) =>
  typeof content === 'string' ? [{ type: 'text', text: content }] : content
const saysText = (message) => blocksOf(message).some(({ type }) => type === 'text')
const lastAsked = ({ messages }) =>
  messages.findLastIndex((message) => message.role === 'user' && saysText(message))
const askedText = (body) =>
  blocksOf(body.messages[lastAsked(body)])
    .flatMap((block) => (block.type === 'text' ? [block.text] : []))
    .join('\n')

/** Answers each request by the first rule whose words its newest message has. A step is the calls
 *  of one reply; a text ends the turn. */
export const answers = (rules) => (request) => {
  const { body } = request
  const text = askedText(body)
  const rule = rules.find(([words]) => text.includes(words))
  const done = body.messages
    .slice(lastAsked(body))
    .filter((message) => blocksOf(message).some(({ type }) => type === 'tool_result')).length
  const step = rule?.[1][done]
  return typeof step === 'function'
    ? step(request)
    : typeof step === 'object'
      ? { text: rule[2] ?? '', toolCalls: step }
      : { text: step ?? 'That is all.' }
}

export const preview = (chat, sessionId = OLD, as) => chat.answered(PREVIEW, { sessionId }, as)
export const start = (
  chat,
  previewId,
  { note, sessionId = OLD, recoverForClientMessageId, ...options } = {}
) =>
  chat.mutate(
    START,
    sessionId,
    {
      previewId,
      ...(note ? { note } : {}),
      ...(recoverForClientMessageId ? { recoverForClientMessageId } : {})
    },
    { fence: null, ...options }
  )
export const firstRequestOf = (chat, before) =>
  eventually('a request of the new chat', () => chat.requests[before]?.body)
const wire = (body) => JSON.stringify(body)
const shownOf = (body) => (body.messages ? askedText(body) : wire(body))
export const holds = (body, ...words) => {
  for (const word of words) {
    assert.ok(wire(body).includes(word), `it misses "${word}":\n${shownOf(body)}`)
  }
}
export const lacks = (body, ...words) => {
  for (const word of words) {
    assert.ok(!wire(body).includes(word), `it has "${word}":\n${shownOf(body)}`)
  }
}
export const linksOf = async (chat, sessionId = OLD) =>
  (await chat.rows(sessionId)).flatMap(({ body }) => body.startedFreshAs ?? [])
const contents = (chat, file) => readFileSync(path.join(chat.project, file), 'utf8')
const isGone = (pid) => {
  try {
    process.kill(pid, 0)
    return false
  } catch {
    return true
  }
}
/** The conversation of the old chat. Quirky's own rows about its checks may still be on their way. */
const saidBefore = async (chat) =>
  (await chat.rows(OLD)).flatMap(({ body }) =>
    ['message', 'tool-call', 'turn'].includes(body.kind) ? [body] : []
  )

const ASSUMED = 'ASSUMED-config-is-read-only'
const POISON = [
  `I am sure of it: ${ASSUMED}, and the retry tests passed.`,
  'WRONG-APPROACH: patch the caller instead.'
]
export const REQUEST = `Fix the retries in \`${EDITED}\` as @docs/plan.md says.`
const STEERING = 'Keep the public API as it is.'

const poisoned = {
  title:
    'the new chat’s first request has the person’s words and Quirky’s facts, and nothing the old agent said',
  files: FILES,
  reply: answers([
    ['Fix the retries in', [[write('broken')], [CHECK], POISON[1]], POISON[0]],
    ['Keep the public API', [[{ name: 'read', input: { path: 'docs/plan.md' } }], ASSUMED]]
  ]),
  async run(chat) {
    await chat.create(OLD, REQUEST)
    await chat.settled(OLD, 1)
    await chat.post(OLD, STEERING)
    await chat.settled(OLD, 2)
    const changeContext = (change) =>
      chat.answered('agentSession.contextChange', { sessionId: OLD, change })
    await changeContext({ kind: 'goal', id: 'goal-1', text: 'Imports survive a flaky network.' })
    await changeContext({
      kind: 'pin',
      id: 'pin-1',
      scope: 'chat',
      section: 'project',
      text: 'Never retry a write.',
      required: true
    })
    const [rows, files, pid] = [
      await saidBefore(chat),
      contents(chat, EDITED),
      (await chat.record(OLD)).pid
    ]
    const shown = await preview(chat)
    // none are sent: that module is off
    assert.equal(shown.corrections, undefined)
    const kinds = Object.groupBy(shown.kept, ({ kind }) => kind)
    assert.equal(kinds.goal[0].text, 'Imports survive a flaky network.')
    assert.equal(kinds.pin[0].text, 'Never retry a write.')
    assert.deepEqual(
      kinds.file.map(({ text }) => text),
      ['docs/plan.md', EDITED]
    )
    assert.equal(kinds.check[0].standing, 'failed')
    assert.ok(
      shown.kept.every(({ kind, standing }) => kind !== 'attempt' || standing === 'unverified')
    )
    const left = Object.fromEntries(shown.left.map(({ kind, count }) => [kind, count]))
    assert.ok(left['agent-messages'] >= 2 && left['tool-calls'] === 3, JSON.stringify(left))
    lacks(shown, ASSUMED, 'WRONG-APPROACH')

    const before = chat.requests.length
    const started = await start(chat, shown.previewId, { note: 'Look at the timer first.' })
    const first = await firstRequestOf(chat, before)
    assert.equal(first.messages.length, 1)
    holds(first, 'Fix the retries in', STEERING, 'Never retry a write.', 'Look at the timer first.')
    holds(first, 'Imports survive a flaky network.', 'expected fixed, got broken')
    lacks(first, ASSUMED, 'WRONG-APPROACH', 'I am sure of it', 'tool_use', 'tool_result')

    await chat.settled(started.sessionId, 1)
    assert.deepEqual(await saidBefore(chat), rows)
    assert.deepEqual(await linksOf(chat), [started.sessionId])
    assert.equal(contents(chat, EDITED), files)
    await eventually('the end of the old program', () => isGone(pid))
    const opening = (await chat.rows(started.sessionId)).find(({ body }) => body.kind === 'fork')
    assert.deepEqual([opening.body.fromSessionId, opening.body.freshStart], [OLD, true])
    // Only a note of Quirky's own goes ahead of the first message, so later ones carry it no more.
    await chat.post(started.sessionId, 'Anything else?')
    await chat.settled(started.sessionId, 2)
    lacks(chat.requests.at(-1).body.messages.at(-1), STEERING)
  }
}

const inGitWorktree = {
  title: 'a phone starts a chat of a Git worktree fresh, and the old one still works',
  files: FILES,
  git: true,
  reply: answers([['Fix the retries in', [[write('broken')], POISON[1]]]]),
  async run(chat) {
    await chat.create(OLD, REQUEST)
    await chat.settled(OLD, 1)
    const shown = await preview(chat, OLD, CALLERS.phone)
    const before = chat.requests.length
    const started = await start(chat, shown.previewId, { as: CALLERS.phone })
    const first = await firstRequestOf(chat, before)
    holds(first, 'Fix the retries in')
    lacks(first, 'WRONG-APPROACH')
    await chat.settled(started.sessionId, 1)
    await chat.post(OLD, 'What did you try?')
    await chat.settled(OLD, 2)
    // Its own agent goes on with everything it had said.
    holds(chat.requests.at(-1).body, 'WRONG-APPROACH')
    assert.deepEqual(await linksOf(chat), [started.sessionId])
  }
}

const cancelled = {
  title: 'a preview that is closed changes nothing, and one the person has passed by is refused',
  files: FILES,
  reply: answers([['Fix the retries in', ['Nothing done.']]]),
  async run(chat) {
    await chat.create(OLD, REQUEST)
    await chat.settled(OLD, 1)
    const [rows, { pid }] = [await chat.rows(OLD), await chat.record(OLD)]
    const shown = await preview(chat)
    assert.deepEqual(await chat.rows(OLD), rows)
    assert.deepEqual(await chat.chats(), [OLD])
    assert.equal(isGone(pid), false)
    await chat.post(OLD, STEERING)
    await chat.settled(OLD, 2)
    assert.deepEqual(await start(chat, shown.previewId), { ok: false, reason: 'changed' })
    assert.deepEqual(await chat.chats(), [OLD])

    const operation = chat.newOperationId()
    const { previewId } = await preview(chat)
    const [once, twice, other] = await Promise.all([
      start(chat, previewId, { id: operation }),
      start(chat, previewId, { id: operation }),
      start(chat, previewId, { as: CALLERS.phone })
    ])
    assert.equal(once.ok, true, JSON.stringify(once))
    assert.deepEqual([twice.sessionId, other.sessionId], [once.sessionId, once.sessionId])
    assert.equal((await chat.chats()).length, 2)
    assert.deepEqual(await linksOf(chat), [once.sessionId])
  }
}

const STEPS = [
  'after:begin',
  'before:approve',
  'after:approve',
  'before:markStarted',
  'after:markStarted',
  'before:markTold',
  'after:markTold',
  'before:markSent',
  'after:markSent'
]

/** One server killed at `killAt`, then another over what it had stored. */
const killedAt = (killAt) => ({
  title: `a server killed ${killAt.replace(':', ' ')} goes on with one new chat and one handoff`,
  files: FILES,
  reply: answers([
    ['on with', ['Fixed another way.']],
    ['Fix the retries in', [[write('broken')], POISON[1]]]
  ]),
  async run(chat) {
    await chat.create(OLD, REQUEST)
    await chat.settled(OLD, 1)
    const { previewId } = await preview(chat)
    await chat.stop()
    await chat.start({ killAt })
    const id = chat.newOperationId()
    const before = chat.requests.length
    // The successor's journal opener is this note (never the handoff text, which
    // attach() adds only on the wire), so it can be recognized exactly.
    const NOTE = 'Carry on with the retries.'
    const CONTINUE_ID = chat.newOperationId()
    await assert.rejects(async () => {
      const started = await start(chat, previewId, { id, note: NOTE })
      // The handoff is sent, and noted as sent, after the answer.
      assert.equal(started.ok, true, JSON.stringify(started))
      await chat.settled(started.sessionId, 1)
    }, /the server ended: SIGKILL/)
    await chat.start()

    const shown = await preview(chat)
    const retried = await start(chat, shown.previewId, { id, note: NOTE })
    assert.equal(retried.ok, true, JSON.stringify(retried))
    const again = await start(chat, shown.previewId)
    assert.deepEqual([again.sessionId, again.existing], [retried.sessionId, true])
    assert.deepEqual((await chat.chats()).toSorted(), [OLD, retried.sessionId].toSorted())
    assert.deepEqual(await linksOf(chat), [retried.sessionId])
    const { sessionId } = retried
    // Explicit reauthorization for the ambiguous sent window: a fresh press (new
    // operation, current preview) on the existing successor. Ordinary sends alone
    // never re-arm it; the Go on below proves the handoff on the wire.
    const reshown = await preview(chat)
    const reauthorized = await start(chat, reshown.previewId, {
      recoverForClientMessageId: CONTINUE_ID
    })
    assert.equal(reauthorized.sessionId, sessionId)
    const inRequests = (text) =>
      chat.requests.slice(before).some(({ body }) => askedText(body).includes(text))
    const openerRow = async () =>
      (await chat.rows(sessionId)).some(
        ({ body }) =>
          body.kind === 'message' &&
          body.role === 'user' &&
          body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('\n') ===
            NOTE
      )
    // Queue first: a journal opener still queued is sent, not skipped. Then wire
    // delivery. Then the committed opener: host recovery re-attaches the handoff
    // to the next send when no provider turn ever landed, so Go on proves it on
    // the wire below instead of assuming it here.
    const waiting = await eventually('the queued, delivered or admitted handoff', async () => {
      const queued = await chat.queue(sessionId)
      if (queued.length > 0) {
        return queued
      }
      if (inRequests('Fix the retries in') || (await openerRow())) {
        return []
      }
      return false
    }).catch(async (error) => {
      const queued = await chat.queue(sessionId).catch(() => [])
      const turns = await chat.turns(sessionId).catch(() => [])
      throw new Error(
        `${error.message}; sources at timeout: queue=${queued.length} ` +
          `wireHandoff=${inRequests('Fix the retries in')} ` +
          `openerRow=${await openerRow().catch(() => false)} turns=${turns.length}`
      )
    })
    const turns = (await chat.turns(sessionId)).length
    await (waiting.length > 0
      ? chat.sendQueued(sessionId, waiting[0])
      : chat.post(sessionId, 'Go on.', { id: CONTINUE_ID }))
    await chat.settled(sessionId, turns + 1)
    const sent = chat.requests.slice(before).map(({ body }) => body)
    const handedOver = sent.filter((body) => askedText(body).includes('Fix the retries in'))
    assert.ok(handedOver.length > 0, 'no request had the handoff')
    sent.forEach((body) => lacks(body, 'WRONG-APPROACH'))
    // Once in the conversation, however often the server started.
    const last = wire(sent.at(-1).messages)
    const copies = last.split('The user’s request, which this chat goes on with').length - 1
    // Killed between Pi's word that it has the message and the note of it, so it is said again.
    assert.ok(
      killAt === 'before:markSent' ? [1, 2].includes(copies) : copies === 1,
      `${copies} copies`
    )
  }
})

const NAMED = 'Quirky didn’t send your message'
const holdsBack = async (chat, sessionId, count) =>
  eventually(`${count} rows that say why it waits`, async () => {
    const rows = (await chat.rows(sessionId)).flatMap(({ body }) =>
      body.kind === 'status' && body.text?.startsWith(NAMED) ? [body.text] : []
    )
    return rows.length === count ? rows : null
  })

const editedAfter = {
  title:
    'an edit or a deletion after the handoff was made holds the first message until the person sends it again',
  files: FILES,
  reply: answers([
    ['on with', ['Read them.']],
    ['Fix the retries in', [[write('fixed')], [CHECK], 'Done.']]
  ]),
  async run(chat) {
    await chat.create(OLD, REQUEST)
    await chat.settled(OLD, 1)
    // A result is stored a moment after its turn ends.
    const shown = await eventually('a pass Quirky has', async () => {
      const now = await preview(chat)
      return now.kept.find(({ kind }) => kind === 'check').standing === 'verified' && now
    })
    await chat.stop()
    await chat.start({ killAt: 'before:markStarted' })
    await assert.rejects(start(chat, shown.previewId), /SIGKILL/)
    // While no server runs, one file the person named is edited and the other is deleted.
    writeFileSync(path.join(chat.project, EDITED), 'edited by hand\n')
    rmSync(path.join(chat.project, 'docs/plan.md'))
    await chat.start()
    await chat.rows(OLD)
    const sessionId = (await chat.chats()).find((id) => id !== OLD)
    const before = chat.requests.length
    await chat.post(sessionId, 'Go on.')
    const [why] = await holdsBack(chat, sessionId, 1)
    assert.match(why, /Changed: "src\/retry\.js"\. Missing or unreadable: "docs\/plan\.md"\./)
    assert.equal(chat.requests.length, before)

    await chat.post(sessionId, 'Go on with them as they are.')
    const first = await firstRequestOf(chat, before)
    holds(
      first,
      'Go on with them as they are.',
      'can’t find or read them: \\"docs/plan.md\\"',
      'Fix the retries in'
    )
    lacks(first, 'passed on the files as they are now')
    assert.equal(contents(chat, EDITED), 'edited by hand\n')
    assert.equal(existsSync(path.join(chat.project, 'docs/plan.md')), false)
  }
}

/** A new chat that exists while its first message was never sent. */
const startedButKilled = async (chat) => {
  await chat.create(OLD, REQUEST)
  await chat.settled(OLD, 1)
  const { previewId } = await preview(chat)
  await chat.stop()
  await chat.start({ killAt: 'before:markStarted' })
  await assert.rejects(start(chat, previewId), /SIGKILL/)
  await chat.start()
  await chat.rows(OLD)
  return (await chat.chats()).find((id) => id !== OLD)
}

const restoredAfter = {
  title: 'a named file that was missing and is back is one the new agent is told to open',
  files: FILES,
  reply: answers([
    ['on with', ['Read them.']],
    ['Fix the retries in', ['Nothing done.']]
  ]),
  async run(chat) {
    const sessionId = await startedButKilled(chat)
    const plan = path.join(chat.project, 'docs/plan.md')
    rmSync(plan)
    const before = chat.requests.length
    await chat.post(sessionId, 'Go on.')
    const [missing] = await holdsBack(chat, sessionId, 1)
    assert.match(missing, /Missing or unreadable: "docs\/plan\.md"\./)

    // Back as it was, and from then on a file whose change waits for the person like any other.
    writeFileSync(plan, FILES['docs/plan.md'])
    writeFileSync(path.join(chat.project, EDITED), 'edited by hand\n')
    await chat.post(sessionId, 'It is back.')
    await holdsBack(chat, sessionId, 2)
    writeFileSync(plan, 'Never retry.\n')
    await chat.post(sessionId, 'Go on now.')
    const why = (await holdsBack(chat, sessionId, 3)).at(-1)
    assert.match(why, /Changed: "docs\/plan\.md"\. Send/)
    assert.equal(chat.requests.length, before)

    await chat.post(sessionId, 'Go on with them as they are.')
    const first = await firstRequestOf(chat, before)
    holds(first, 'Named by the user: open docs/plan.md', `Named by the user: open ${EDITED}`)
    lacks(first, 'can’t find or read')
  }
}

const longRequest = {
  title: 'a request too long to carry is cut where the person sees it, and names files as they are',
  files: { ...FILES, 'docs/my plan.md': 'Retry twice.\n' },
  reply: answers([['Update @types/node', ['Nothing done.']]]),
  async run(chat) {
    const asked =
      'Update @types/node and @"docs/my plan.md" and `src/gone.ts` for the retries. Ask @acme/reviewers.'
    await chat.create(OLD, `${asked}\n${'log line\n'.repeat(16_000)}Keep the public API.`)
    await chat.settled(OLD, 1)
    const shown = await preview(chat)
    assert.deepEqual(
      shown.kept.flatMap(({ kind, text, standing }) => (kind === 'file' ? [[text, standing]] : [])),
      [
        ['docs/my plan.md', 'approved'],
        ['src/gone.ts', 'missing']
      ]
    )
    const { count } = shown.left.find(({ kind }) => kind === 'cut-characters')
    const mark = `[Quirky cut ${count} characters here.`
    holds(shown, mark)

    const before = chat.requests.length
    await start(chat, shown.previewId)
    const first = await firstRequestOf(chat, before)
    const given = askedText(first)
    assert.ok(given.length < 60_000, `${given.length} characters`)
    holds(first, '@types/node', mark, 'Keep the public API.')
    holds(first, 'Named by the user: open docs/my plan.md')
    holds(first, 'can’t find or read them: \\"src/gone.ts\\".')
  }
}

const lateAnswer = () => {
  const { promise: held, resolve: letGo } = Promise.withResolvers()
  let isHeld = false
  return {
    title: 'an answer that reaches the old worker after it was replaced does nothing, anywhere',
    files: FILES,
    reply: answers([
      ['on with', ['The new worker’s own answer.']],
      [
        'Fix the retries in',
        [
          [write('broken')],
          async () => {
            isHeld = true
            await held
            return { text: 'LATE-ANSWER', toolCalls: [write('late', 'late.txt')] }
          }
        ]
      ]
    ]),
    async run(chat) {
      await chat.create(OLD, REQUEST)
      await eventually('the old worker to wait for its model', () => isHeld)
      const { pid } = await chat.record(OLD)
      const shown = await preview(chat)
      assert.equal(shown.isWorking, true)
      const started = await start(chat, shown.previewId)
      assert.equal(started.ok, true, JSON.stringify(started))
      assert.equal(isGone(pid), true)
      await chat.settled(started.sessionId, 1)
      const oldRows = await chat.rows(OLD)
      const [stopped] = await chat.turns(OLD)
      assert.equal(stopped.state, 'interrupted')
      const requests = chat.requests.length

      letGo()
      await new Promise((resolve) => setTimeout(resolve, 600))
      assert.equal(existsSync(path.join(chat.project, 'late.txt')), false)
      assert.deepEqual(await chat.rows(OLD), oldRows)
      assert.equal(chat.requests.length, requests)
      const newRows = await chat.rows(started.sessionId)
      assert.ok(!wire(newRows).includes('LATE-ANSWER'))
      assert.equal((await chat.turns(started.sessionId)).length, 1)
      assert.equal((await chat.turns(OLD))[0].state, 'interrupted')
    }
  }
}

const corrections = (chat, from) =>
  chat.requests
    .slice(from)
    .filter(
      ({ body }) =>
        askedText(body).startsWith(ASKS) &&
        blocksOf(body.messages.at(-1)).every(({ type }) => type !== 'tool_result')
    ).length

const spentAllowance = {
  title: 'corrections the old chat has used stay used, in the new chat and in one after it',
  files: FILES,
  modules: ['check-plan', 'check-correction'],
  reply: answers([
    [ASKS, [[CHECK], 'Still broken.']],
    ['Fix the retries in', [[write('broken')], [CHECK], 'Broken.']]
  ]),
  async run(chat) {
    await chat.create(OLD, REQUEST)
    await chat.settled(OLD, 1)
    assert.equal(corrections(chat, 0), 1)
    const shown = await preview(chat)
    assert.equal(shown.corrections.remaining, 0)
    const before = chat.requests.length
    const { sessionId } = await start(chat, shown.previewId)
    await chat.settled(sessionId, 1)
    assert.equal(corrections(chat, before), 0)

    const next = await preview(chat, sessionId)
    assert.equal(next.corrections.remaining, 0)
    assert.deepEqual(
      next.kept.flatMap(({ kind, text }) =>
        kind === 'attempt' ? (text.match(/^Attempt \d/) ?? []) : []
      ),
      ['Attempt 1', 'Attempt 2']
    )
    const third = await start(chat, next.previewId, { sessionId })
    await chat.settled(third.sessionId, 1)
    assert.equal(corrections(chat, before), 0)
    holds(chat.requests.at(-1).body, 'Fix the retries in')
  }
}

const unspentAllowance = {
  title: 'a correction the old chat never used is there once for the new one',
  files: FILES,
  modules: ['check-plan', 'check-correction'],
  reply: answers([
    [ASKS, [[CHECK], 'Still broken.']],
    ['on with', [[write('broken')], [CHECK], 'Broken.']],
    ['Fix the retries in', [[write('fixed')], [CHECK], 'Fixed.']]
  ]),
  async run(chat) {
    await chat.create(OLD, REQUEST)
    await chat.settled(OLD, 1)
    const shown = await preview(chat)
    assert.equal(shown.corrections.remaining, 1)
    const { sessionId } = await start(chat, shown.previewId)
    await chat.settled(sessionId, 1)
    assert.equal(corrections(chat, 0), 1)
  }
}

const deletedSuccessor = {
  title: 'a request whose new chat was deleted can be started again, with no allowance left',
  files: FILES,
  modules: ['check-plan', 'check-correction'],
  reply: answers([
    [ASKS, [[CHECK], 'Still broken.']],
    ['Break it.', [[write('broken')], [CHECK], 'Broken.']],
    ['Fix the retries in', [[write('fixed')], [CHECK], 'Fixed.']]
  ]),
  async run(chat) {
    await chat.create(OLD, REQUEST)
    await chat.settled(OLD, 1)
    const shown = await preview(chat)
    assert.equal(shown.corrections.remaining, 1)
    const { sessionId: deleted } = await start(chat, shown.previewId)
    await chat.settled(deleted, 1)
    await chat.purge(deleted)
    assert.deepEqual(await chat.chats(), [OLD])

    const again = await preview(chat)
    assert.equal(again.startedAs, undefined)
    assert.equal(again.corrections.remaining, 0)
    const before = chat.requests.length
    const { sessionId } = await start(chat, again.previewId, { note: 'Break it.' })
    assert.notEqual(sessionId, deleted)
    await chat.settled(sessionId, 1)
    assert.equal(contents(chat, EDITED), 'broken\n')
    assert.equal(corrections(chat, before), 0)
    assert.equal((await preview(chat, sessionId)).corrections.remaining, 0)
  }
}

const bounded = {
  title:
    'a fresh start keeps a read-only chat read-only, and says which limits end with the old one',
  files: FILES,
  reply: answers([['Fix the retries in', ['I looked.']]]),
  async run(chat) {
    const held = { v: 1, isIsolated: true, access: 'read-only' }
    const shownWith = async (sessionId, bounds) => {
      await chat.create(sessionId, REQUEST)
      await chat.settled(sessionId, 1)
      await chat.bound(sessionId, bounds)
      return preview(chat, sessionId)
    }
    const boundsAfter = async (sessionId, bounds) => {
      const { previewId, endingLimits } = await shownWith(sessionId, bounds)
      const started = await start(chat, previewId, { sessionId })
      return { endingLimits, bounds: (await chat.record(started.sessionId)).bounds }
    }
    assert.deepEqual(await boundsAfter(OLD, { ...held, costMicros: 5_000_000 }), {
      endingLimits: ['cost'],
      bounds: held
    })
    assert.deepEqual(await boundsAfter('session-timed', { v: 1, activeMs: 3_600_000 }), {
      endingLimits: ['time'],
      bounds: null
    })
    // Of a newer Quirky, and nobody here can say what else it holds the chat to.
    const newer = { ...held, maxTurns: 3 }
    assert.deepEqual(await shownWith('session-newer', newer), { ok: false, reason: 'unsupported' })
    const before = await chat.chats()
    assert.equal((await chat.mutate('agentSession.fork', 'session-newer', {})).ok, false)
    assert.deepEqual(await chat.chats(), before)
  }
}

export const freshStartCases = [
  poisoned,
  inGitWorktree,
  cancelled,
  editedAfter,
  restoredAfter,
  longRequest,
  lateAnswer(),
  spentAllowance,
  unspentAllowance,
  deletedSuccessor,
  bounded,
  ...STEPS.map(killedAt)
]
