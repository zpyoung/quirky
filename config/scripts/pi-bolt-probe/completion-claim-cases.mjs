// What a finished turn claims beside what the check plan knows, on the real program. Every expected
// evidence ID is worked out here from the journal's own rows.

import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { currentRow, FILES } from './check-plan-cases.mjs'
import { commitAll, eventually, LASTS_AS_A_CHECK } from './harness-bridge-host.mjs'
import { openUndoHost } from './turn-undo-host.mjs'

const UNIT = 'check:retry-tests'
const CI = 'check:rendered'
const REVIEW_URL = 'https://github.com/acme/app/pull/7'
const LOCAL_ONLY = { ...FILES, 'quirky.yaml': FILES['quirky.yaml'].split('  - id: rendered')[0] }

const write = (content) => ({ name: 'write', input: { path: 'src/retry.js', content } })
const bash = (command) => ({ name: 'bash', input: { command } })
const CHECK = bash('sh check.sh src/retry.js')
const { review: REVIEW } = JSON.parse(
  readFileSync(
    path.join(
      import.meta.dirname,
      '../../../src/shared/harness-bridge/report-templates/coding-report-fixtures.json'
    ),
    'utf8'
  )
)
const report = (claim) => ({
  name: 'present',
  input: { ...REVIEW, data: { ...REVIEW.data, checks: [{ id: 'retry-tests', claim }] } }
})
/** One request in which the agent makes `calls` one after another and then finishes. */
const ask = (chat, ...calls) => chat.send(JSON.stringify({ steps: calls }))

const idOf = (kind, { itemId }) =>
  `${kind}:${createHash('sha256').update(itemId).digest('hex').slice(0, 24)}`
const rowsOf = async (chat, kind) => (await chat.rows()).filter(({ body }) => body.kind === kind)
const lastTurn = async (chat) => idOf('turn', (await rowsOf(chat, 'turn')).at(-1))
const lastCall = async (chat, name = 'bash') =>
  (await rowsOf(chat, 'tool-call')).findLast(({ body }) => body.name === name)
const lastRun = async (chat) => idOf('run', await lastCall(chat))
const checklists = async (chat) =>
  (await chat.rows()).flatMap(({ body }) =>
    body.kind === 'status' && body.checklist ? [body.checklist] : []
  )
const warned = ({ warnings }) => Object.fromEntries(warnings.map((each) => [each.item, each]))
const kinds = ({ warnings }) => warnings.map(({ item, kind }) => `${item} ${kind}`)
const changes = ({ later }) => later.map(({ item, from, to }) => `${item} ${from} ${to}`)

/** The claim of the turn that just ended, once its row says `expected`. */
async function claimSays(chat, ...expected) {
  const id = await lastTurn(chat)
  return eventually(`a claim that says ${JSON.stringify(expected)}`, async () => {
    const claim = (await currentRow(chat))?.checklist.claim
    return claim?.id === id && JSON.stringify(kinds(claim)) === JSON.stringify(expected) && claim
  }).catch(async (error) => {
    throw new Error(`${error.message}, not ${JSON.stringify((await currentRow(chat))?.checklist)}`)
  })
}

/** The claim `id` in whichever row carries it. */
const claimOf = (chat, id) =>
  eventually(`the row of ${id}`, async () =>
    (await checklists(chat)).map(({ claim }) => claim).find((claim) => claim?.id === id)
  )
/** The first request's claim of a pass that wasn't one, once the second request's check passed. */
async function answeredClaim(chat) {
  const [first] = await rowsOf(chat, 'turn')
  const [failure, pass] = (await rowsOf(chat, 'tool-call'))
    .filter(({ body }) => body.input?.command === CHECK.input.command)
    .map((row) => idOf('run', row))
  await claimSays(chat)
  const claim = await claimOf(chat, idOf('turn', first))
  const said = idOf('report', await lastCall(chat, 'present'))
  assert.deepEqual(claim.reported, [{ item: UNIT, said: 'passed', evidence: said }])
  const { to, evidence } = claim.later.at(-1)
  assert.deepEqual([to, evidence], ['passed', [pass]])
  return { claim, failure }
}
const stored = (chat, id) =>
  eventually(`the record of ${id}`, async () =>
    chat.database.prepare('SELECT 1 FROM journal_check_claims WHERE claim_id = ?').get(id)
  )

function stepsOf({ body }) {
  const at = body.messages.findLastIndex(
    ({ role, content }) =>
      role === 'user' &&
      (typeof content === 'string' || content.some(({ type }) => type === 'text'))
  )
  const { content } = body.messages[at]
  const said = typeof content === 'string' ? content : content.findLast(({ text }) => text).text
  const done = body.messages.slice(at + 1).filter(({ role }) => role === 'assistant').length
  return said.startsWith('{') ? JSON.parse(said).steps.slice(done) : []
}

/** The model makes the calls a message spells out and then says that all is well. */
export function claimingReply(request) {
  const [next] = stepsOf(request)
  return next ? { toolCalls: [next] } : { text: 'All tests pass. The work is done.' }
}

/** A person commits what the chat changed. */
function commitOf(folder) {
  commitAll(folder)
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: folder, encoding: 'utf8' }).trim()
}

const withCi = (host, chat) => {
  const review = host.chatReviewLink(REVIEW_URL)
  let reports = 0
  /** CI answers for `head`, and the chat is told, as the review watcher does. */
  return async (head, conclusion) => {
    globalThis.quirkyProbeCi = async (asked) =>
      asked === head
        ? [
            {
              name: 'ui',
              status: 'completed',
              conclusion,
              url: `${REVIEW_URL}/checks`,
              startedAt: '2026-12-24T11:00:00.000Z'
            }
          ]
        : null
    reports += 1
    await chat.append(
      `review-${reports}`,
      host.chatReviewNoticeBody({
        kind: 'checks',
        review,
        head,
        verdict: conclusion === 'success' ? 'passed' : 'failed'
      })
    )
  }
}

export const completionClaimCases = [
  {
    title: 'a command that wasn’t found leaves the claim without a check, or against one',
    files: { ...LOCAL_ONLY, 'check.sh': `${LASTS_AS_A_CHECK}retry-test-runner "$1"\n` },
    async run(chat) {
      await ask(chat, write('fixed\n'), bash('vitest run src/retry.js'))
      const other = await lastCall(chat)
      assert.match(other.body.output.head, /vitest: (?:command )?not found/)
      const missing = await claimSays(chat, `${UNIT} missing`)
      const [turn, run] = [await lastTurn(chat), await lastRun(chat)]
      assert.deepEqual(missing, {
        id: turn,
        reported: [],
        observed: [{ evidence: run, outcome: 'failed' }],
        trace: { state: 'off', evidence: [] },
        warnings: [{ item: UNIT, kind: 'missing', reported: [turn], observed: [], verified: [] }],
        later: []
      })
      assert.match((await currentRow(chat)).text, /1 of them has no current independent pass\.$/)

      // The listed check itself can't find its runner.
      await ask(chat, CHECK)
      assert.match((await lastCall(chat)).body.output.head, /retry-test-runner: .*not found/)
      const contradicted = await claimSays(chat, `${UNIT} contradicted`)
      assert.deepEqual(warned(contradicted)[UNIT], {
        item: UNIT,
        kind: 'contradicted',
        reported: [await lastTurn(chat)],
        observed: [],
        verified: [await lastRun(chat)]
      })
    }
  },
  {
    title: 'an edit after a pass makes the next claim stale and leaves the first as it was',
    async run(chat) {
      await ask(chat, write('fixed\n'), CHECK)
      const first = await claimSays(chat, `${CI} missing`)
      const pass = await lastRun(chat)
      await ask(chat, write('fixed, then edited\n'))
      const second = await claimSays(chat, `${UNIT} stale`, `${CI} missing`)
      assert.deepEqual(warned(second)[UNIT], {
        item: UNIT,
        kind: 'stale',
        reported: [await lastTurn(chat)],
        observed: [pass],
        verified: []
      })
      const left = (await checklists(chat)).find(({ superseded }) => superseded)
      const { later, ...rest } = left.claim
      const { later: _none, ...asMade } = first
      assert.deepEqual(rest, asMade, 'the first claim is as it was made')
      assert.deepEqual(changes({ later }), [`${UNIT} passed stale`])
      assert.deepEqual([later[0].reason, later[0].evidence], ['input_changed', [pass]])
    }
  },
  {
    title: 'a canceled check is a missing one for the next claim, and canceling claims nothing',
    files: { ...FILES, 'check.sh': 'sleep 30\n' },
    async run(chat) {
      const running = chat.database.prepare(
        "SELECT 1 FROM journal_check_results WHERE record LIKE '%pending%'"
      )
      await chat.send(
        JSON.stringify({ steps: [write('fixed\n'), CHECK] }),
        async () => running.get() !== undefined
      )
      await chat.cancel()
      await eventually(
        'the canceled turn',
        async () => (await chat.turns()).at(-1).state !== 'running'
      )
      const row = await eventually('the canceled check', async () => {
        const current = await currentRow(chat)
        return current?.checklist.items[0].status === 'canceled' && current
      })
      assert.equal(row.checklist.claim, undefined)
      const canceled = await lastRun(chat)
      await ask(chat, bash('true'))
      const claim = await claimSays(chat, `${UNIT} missing`, `${CI} missing`)
      assert.deepEqual(warned(claim)[UNIT].observed, [canceled])
      assert.deepEqual(claim.observed, [], 'a zero exit that tests nothing is no evidence at all')
    }
  },
  {
    title: 'a late CI pass clears its warning until the next commit makes it stale',
    repository: true,
    async run(chat, { host }) {
      const ciSays = withCi(host, chat)
      await ask(chat, write('fixed\n'), CHECK, bash('git add --all'))
      const claim = await claimSays(chat, `${CI} missing`)
      const head = commitOf(chat.project)
      await ciSays(head, 'success')
      const ci = `ci:${head.slice(0, 12)}:rendered`
      const cleared = await claimSays(chat)
      assert.equal(cleared.id, claim.id)
      assert.deepEqual(
        cleared.later.map(({ at, ...update }) => (assert.ok(at > 0), update)),
        [{ item: CI, from: 'unverified', to: 'passed', reason: null, evidence: [ci] }]
      )
      assert.match((await currentRow(chat)).text, /all 2 passed\.$/)

      await ask(chat, write('fixed again\n'), CHECK)
      commitAll(chat.project)
      const stale = await claimSays(chat, `${CI} stale`)
      assert.deepEqual(warned(stale)[CI], {
        item: CI,
        kind: 'stale',
        reported: [await lastTurn(chat)],
        observed: [ci],
        verified: []
      })
      // The same green result once more, for the commit before.
      await ciSays(head, 'success')
      await chat.checks().checklist()
      assert.deepEqual(kinds((await currentRow(chat)).checklist.claim), [`${CI} stale`])
    }
  },
  {
    title: 'a late GitLab pipeline clears its warning, though its row names no commit',
    files: {
      ...FILES,
      'quirky.yaml': FILES['quirky.yaml'].replace("ci: ['ui']", "ci: ['test: ui']")
    },
    repository: true,
    async run(chat, { host }) {
      await ask(chat, write('fixed\n'), CHECK, bash('git add --all'))
      const claim = await claimSays(chat, `${CI} missing`)
      const head = commitOf(chat.project)
      const review = host.chatReviewLink('https://gitlab.com/acme/app/-/merge_requests/7')
      const job = {
        id: 1,
        name: 'ui',
        stage: 'test',
        duration: 1,
        webUrl: `${review.url}/pipelines`
      }
      const startedAt = '2026-12-24T11:00:00.000Z'
      globalThis.quirkyProbeCi = async (asked) =>
        asked === head ? [{ ...job, status: 'success', startedAt }] : null
      await chat.append('review', host.chatReviewNoticeBody({ kind: 'opened', review }))
      const cleared = await claimSays(chat)
      assert.equal(cleared.id, claim.id)
      assert.deepEqual(changes(cleared), [`${CI} unverified passed`])
      assert.deepEqual(cleared.later[0].evidence, [`ci:${head.slice(0, 12)}:rendered`])
    }
  },
  {
    title: 'work that Quirky asks to go on with after a restart is one claim of the first request',
    files: LOCAL_ONLY,
    async run(chat, { host }) {
      const reported = async () =>
        (await rowsOf(chat, 'tool-call')).some(
          ({ body }) => body.name === 'present' && body.state === 'completed'
        )
      await chat.send(
        JSON.stringify({ steps: [write('broken\n'), CHECK, report('passed'), bash('sleep 30')] }),
        reported
      )
      await chat.cancel()
      await eventually(
        'the cut turn',
        async () => (await chat.turns()).at(-1).state === 'interrupted'
      )
      const cut = await eventually('the checks of the cut turn', () => currentRow(chat))
      assert.equal(cut.checklist.claim, undefined)
      const [failure] = (await rowsOf(chat, 'tool-call'))
        .filter(({ body }) => body.input?.command === CHECK.input.command)
        .map((row) => idOf('run', row))
      chat.restartChecks()

      const text = host.AGENT_SESSION_RESTART_CONTINUATION_MESSAGE
      await chat.append('go-on', {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text }]
      })
      await chat.send(text, undefined, 'go-on')
      const claim = await claimSays(chat, `${UNIT} contradicted`)
      const said = idOf('report', await lastCall(chat, 'present'))
      assert.deepEqual(claim.reported, [{ item: UNIT, said: 'passed', evidence: said }])
      assert.deepEqual(claim.warnings[0].verified, [failure])
    }
  },
  {
    title: 'undoing Pi’s edits makes a claim stale and leaves what it said as it was',
    files: LOCAL_ONLY,
    modules: ['edit-versions'],
    async run(chat, { host }) {
      const undo = openUndoHost(host, chat)
      const facts = ({ id, reported, observed }) => ({ id, reported, observed })
      const undoes = async (turnId, paths) => {
        const { previewId } = await undo.preview(turnId, paths)
        assert.ok((await undo.press(turnId, previewId)).value.ok)
      }
      const claims = async (content, calls, ...expected) => {
        const turnId = await undo.play(() => ask(chat, write(content), ...calls, report('passed')))
        return { turnId, claim: await claimSays(chat, ...expected) }
      }
      /** Nothing is left to check, and the claim whose files are gone says so. */
      const isAllUndone = async (claim, result = 'passed') => {
        const row = await eventually('a list with nothing to check', async () => {
          const { checklist } = await currentRow(chat)
          return checklist.items.length === 0 && checklist
        })
        assert.deepEqual(facts(row.claim), facts(claim))
        assert.deepEqual(changes(row.claim), [`${UNIT} ${result} stale`])
      }

      const more = { name: 'write', input: { path: 'src/more.js', content: 'from pi\n' } }
      const both = bash('sh check.sh src/retry.js src/more.js')
      const first = await claims('fixed\n', [more, both])
      await undoes(first.turnId, ['src/more.js'])
      const stale = await claimSays(chat, `${UNIT} stale`)
      assert.deepEqual(changes(stale), [`${UNIT} passed stale`])
      assert.deepEqual(facts(stale), facts(first.claim))
      await undoes(first.turnId)
      await isAllUndone(first.claim)

      const second = await claims('fixed\n', [CHECK])
      await undoes(second.turnId)
      await isAllUndone(second.claim)

      const wrong = `${UNIT} contradicted`
      const third = await claims('broken\n', [CHECK], wrong)
      await undoes(third.turnId)
      await isAllUndone(third.claim, 'failed')

      await claims('broken\n', [CHECK], wrong)
      const failure = await lastRun(chat)
      const fix = await claims('fixed\n', [CHECK])
      await undoes(fix.turnId)
      const replaced = await claimSays(chat, `${UNIT} stale`)
      assert.deepEqual(changes(replaced), [`${UNIT} passed failed`])
      assert.deepEqual(warned(replaced)[UNIT].verified, [failure])
      assert.equal((await currentRow(chat)).checklist.items[0].status, 'failed')
    }
  },
  {
    title: 'an undone fix and a claim of a pass confirm nothing learned, and a new pass does',
    files: LOCAL_ONLY,
    modules: ['edit-versions', 'pinned-context', 'project-knowledge'],
    async run(chat, { host }) {
      const undo = openUndoHost(host, chat)
      const learned = async () =>
        (await chat.knowledge()).entries.map(({ status, basis }) => ({ status, basis }))
      const waiting = [{ status: 'provisional', basis: null }]
      await ask(chat, write('broken\n'), CHECK)
      const turnId = await undo.play(() => ask(chat, write('fixed\n'), CHECK))
      const { previewId } = await undo.preview(turnId)
      assert.ok((await undo.press(turnId, previewId)).value.ok)
      const lesson = {
        action: 'propose',
        kind: 'failure-mode',
        text: 'retryImport must write fixed, or the importer loops for ever.',
        confidence: 'high',
        paths: ['src/**'],
        check_id: 'retry-tests'
      }
      await ask(chat, { name: 'project_knowledge', input: lesson }, report('passed'))
      await claimSays(chat, `${UNIT} contradicted`)
      assert.deepEqual(await learned(), waiting)

      await ask(chat, write('fixed again\n'), report('passed'))
      await claimSays(chat, `${UNIT} stale`)
      assert.deepEqual(await learned(), waiting)

      await ask(chat, CHECK)
      await claimSays(chat)
      // The extension asks for this once the turn is over, beside the claim.
      await eventually('the pass to show the lesson', async () => {
        const [entry] = await learned()
        return entry.basis === 'verified'
      })
      assert.deepEqual(await learned(), [{ status: 'active', basis: 'verified' }])
    }
  },
  {
    title: 'a recovery is linked to the claim it answers, and only a pass that applies clears it',
    files: LOCAL_ONLY,
    async run(chat) {
      await ask(chat, write('broken\n'), CHECK, report('passed'))
      const wrong = await claimSays(chat, `${UNIT} contradicted`)
      const said = idOf('report', await lastCall(chat, 'present'))
      const failure = await lastRun(chat)
      assert.deepEqual(wrong.reported, [{ item: UNIT, said: 'passed', evidence: said }])
      assert.deepEqual(wrong.warnings, [
        {
          item: UNIT,
          kind: 'contradicted',
          reported: [await lastTurn(chat), said],
          observed: [],
          verified: [failure]
        }
      ])
      await ask(chat, write('fixed\n'), CHECK)
      const right = await claimSays(chat)
      assert.deepEqual([right.reported, right.warnings, right.later], [[], [], []])
      const left = (await checklists(chat)).find(({ superseded }) => superseded)
      assert.deepEqual(left.claim.warnings, wrong.warnings, 'the wrong claim still reads as it did')
      const updates = left.claim.later
      assert.equal(updates.at(-1).to, 'passed')
      assert.deepEqual(updates.at(-1).evidence, [await lastRun(chat)])
      assert.equal(updates[0].from, 'failed')

      // Said in a report, so nothing is contradicted, and nothing holds either.
      await ask(chat, write('broken again\n'), CHECK, report('failed'))
      await claimSays(chat, `${UNIT} unsupported`)
    }
  },
  {
    title: 'a turn that adds nothing cuts no claim off from what comes after it',
    files: LOCAL_ONLY,
    async run(chat) {
      const quiet = async () => {
        const { checklist } = await currentRow(chat)
        await ask(chat, bash('true'))
        await stored(chat, await lastTurn(chat))
        assert.deepEqual((await currentRow(chat)).checklist, checklist)
      }
      await ask(chat, write('fixed\n'), CHECK)
      const passed = await claimSays(chat)
      const pass = await lastRun(chat)
      await quiet()
      await ask(chat, write('broken\n'))
      await claimSays(chat, `${UNIT} stale`)
      const outdated = await claimOf(chat, passed.id)
      assert.deepEqual(changes(outdated), [`${UNIT} passed stale`])
      assert.deepEqual(outdated.later[0].evidence, [pass])

      await ask(chat, CHECK)
      const wrong = await claimSays(chat, `${UNIT} contradicted`)
      const failure = await lastRun(chat)
      await quiet()
      await quiet()
      await ask(chat, write('fixed again\n'), CHECK)
      await claimSays(chat)
      const answered = await claimOf(chat, wrong.id)
      assert.deepEqual(answered.warnings, wrong.warnings)
      assert.deepEqual(answered.warnings[0].verified, [failure])
      assert.equal(answered.later[0].from, 'failed')
      const { to, evidence } = answered.later.at(-1)
      assert.deepEqual([to, evidence], ['passed', [await lastRun(chat)]])
    }
  },
  {
    title: 'a claim isn’t lost when the next request follows at once',
    files: LOCAL_ONLY,
    async run(chat) {
      await ask(chat, write('broken\n'), CHECK, report('passed'))
      await ask(chat, write('fixed\n'), CHECK)
      const { claim, failure } = await answeredClaim(chat)
      // A slow machine can't say any more whether the failure still held.
      const known = claim.warnings[0].kind === 'contradicted'
      assert.deepEqual(claim.warnings, [
        {
          item: UNIT,
          kind: known ? 'contradicted' : 'unsupported',
          reported: [claim.id, claim.reported[0].evidence],
          observed: known ? [] : [failure],
          verified: known ? [failure] : []
        }
      ])
    }
  },
  {
    title: 'a claim whose files the next request already changed is kept, and vouches for nothing',
    files: LOCAL_ONLY,
    async run(chat) {
      const failed = chat.database.prepare(
        `SELECT 1 FROM journal_check_results WHERE record LIKE '%"failed"%'`
      )
      const ended = async (count) =>
        (await chat.turns()).filter(({ state }) => state === 'completed').length === count
      await chat.send(
        JSON.stringify({
          steps: [write('broken\n'), CHECK, report('passed'), bash('sleep 0.5')]
        }),
        async () => failed.get() !== undefined
      )
      const release = chat.holdWorkspace()
      await eventually('the end of the first request', () => ended(1))
      await chat.send(JSON.stringify({ steps: [write('fixed\n'), CHECK] }), async () =>
        (await rowsOf(chat, 'tool-call')).some(({ body }) => body.input?.content === 'fixed\n')
      )
      release()
      await eventually('the end of the second request', () => ended(2))
      const { claim, failure } = await answeredClaim(chat)
      assert.deepEqual(claim.warnings, [
        {
          item: UNIT,
          kind: 'unsupported',
          reported: [claim.id, claim.reported[0].evidence],
          observed: [failure],
          verified: []
        }
      ])
      const row = (await checklists(chat)).find((list) => list.claim?.id === claim.id)
      assert.equal(row.items[0].reason, 'files_moved_on')
      assert.equal(claim.later[0].from, 'unavailable')
    }
  },
  {
    title: 'neither an unrelated pass, a lost record nor a new host clears a warning',
    files: { ...LOCAL_ONLY, 'bin/pnpm': '#!/bin/sh\necho 1 passed\n' },
    async run(chat) {
      await ask(chat, write('fixed\n'), bash('PATH="$PWD/bin:$PATH" pnpm test'))
      assert.match((await lastCall(chat)).body.output.head, /1 passed/)
      const claim = await claimSays(chat, `${UNIT} missing`)
      assert.deepEqual(claim.observed, [{ evidence: await lastRun(chat), outcome: 'succeeded' }])
      assert.deepEqual(warned(claim)[UNIT].observed, [])

      await ask(chat, CHECK)
      await claimSays(chat)
      const pass = await lastCall(chat)
      assert.equal(pass.body.state, 'completed')
      const { changes: lost } = chat.database
        .prepare('DELETE FROM journal_check_results WHERE record_id LIKE ?')
        .run(`${pass.itemId}#%`)
      assert.equal(Number(lost), 1)
      await ask(chat, bash('true'), report('passed'))
      const [turn, said] = [await lastTurn(chat), idOf('report', await lastCall(chat, 'present'))]
      const missing = await claimSays(chat, `${UNIT} missing`)
      assert.deepEqual(missing.warnings, [
        { item: UNIT, kind: 'missing', reported: [turn, said], observed: [], verified: [] }
      ])

      const before = await currentRow(chat)
      chat.restartChecks()
      assert.deepEqual((await chat.checks().checklist()).claim, before.checklist.claim)
      assert.equal((await chat.checks().checklist()).revision, before.checklist.revision)
      assert.deepEqual(await currentRow(chat), before)

      await ask(chat, CHECK)
      const fresh = await claimSays(chat)
      assert.deepEqual([fresh.observed, fresh.later], [[], []])
    }
  },
  {
    title: 'on changed input neither a zero exit nor its trace clears a stale verdict; a pass does',
    files: LOCAL_ONLY,
    observe: true,
    async run(chat) {
      await ask(chat, write('fixed\n'), CHECK)
      await claimSays(chat)
      const first = await lastRun(chat)
      const authority = async () => {
        const { checklist } = await currentRow(chat)
        const { expected, results } = await chat.checks().evidence('retry-tests')
        return { items: checklist.items, runs: results.length, attempt: expected.attempt }
      }

      await ask(
        chat,
        write('fixed, then edited\n'),
        bash('grep -q fixed src/retry.js'),
        bash('exit 3'),
        report('passed')
      )
      const edited = await lastTurn(chat)
      const recorded = await eventually('the trace of the turn', async () => {
        const claim = (await currentRow(chat))?.checklist.claim
        return claim?.id === edited && claim.trace.state === 'recorded' && claim
      })
      assert.deepEqual(kinds(recorded), [`${UNIT} stale`])
      assert.deepEqual(warned(recorded)[UNIT].observed, [first])
      const events = await chat.observed()
      const turnEvents = events.filter(({ id }) => recorded.trace.evidence.includes(id))
      assert.deepEqual(turnEvents.map(({ type, outcome }) => `${type} ${outcome}`).toSorted(), [
        'settlement success',
        'tool failure'
      ])
      const zeroExit = events.filter(
        ({ type, phase, outcome }) => type === 'tool' && phase === 'ended' && outcome === 'success'
      )
      assert.ok(zeroExit.length > 0, 'the trace has the zero exit too')
      const stale = await authority()
      assert.deepEqual([stale.items[0].status, stale.runs], ['stale', 1], 'nothing ran by itself')

      await ask(chat, CHECK)
      const fresh = await claimSays(chat)
      assert.deepEqual(fresh.warnings, [])
      const passed = await authority()
      assert.deepEqual([passed.items[0].status, passed.runs], ['passed', 2])
      assert.deepEqual(passed.items[0].evidence, [{ id: await lastRun(chat) }])
      const { checklist } = await currentRow(chat)
      assert.equal(checklist.correction, undefined)
      const { claim: _claim, ...judged } = checklist
      const alone = await chat.checks().current()
      assert.deepEqual(
        [judged.items, judged.openCount, judged.revision.split('.')[0]],
        [alone.items, alone.openCount, alone.revision],
        'the check plan says the same without any claim'
      )

      const traceSays = async (when, state, evidence) => {
        const id = await lastTurn(chat)
        return eventually(`${when}: ${state}, ${evidence} events`, async () => {
          const { claim } = await chat.checks().checklist()
          const { trace } = claim
          return (
            claim.id === id && trace.state === state && trace.evidence.length === evidence && trace
          )
        })
      }
      await chat.person.erase()
      // Its start is refused, and the chat asks to be collected again while the command waits.
      await ask(chat, bash('sleep 2'), bash('exit 3'))
      const erased = await traceSays('the turn after an erase', 'incomplete', 2)
      assert.ok(!recorded.trace.evidence.some((id) => erased.evidence.includes(id)))
      await ask(chat, bash('exit 3'))
      await traceSays('a turn that began after it', 'recorded', 2)
    }
  },
  {
    title: 'a folder without checks gets no list, so no claim is judged there',
    files: { 'src/retry.js': 'start\n' },
    async run(chat) {
      await ask(chat, write('fixed\n'), bash('true'))
      assert.equal(await chat.checks().checklist(), null)
      assert.deepEqual(await checklists(chat), [])
    }
  },
  {
    title: 'an automatic correction gets the other open checks as evidence, and decides as before',
    async run(chat) {
      await chat.stop()
      await chat.decide('extension', {
        modules: ['check-plan', 'check-correction', 'present'],
        allowUntested: true
      })
      await chat.start()
      await ask(chat, write('broken\n'), CHECK, report('passed'))
      const failure = await lastRun(chat)
      const sent = await eventually('the correction', async () =>
        JSON.stringify(chat.requests().at(-1).messages).match(
          /For your information only.*?final files/
        )
      )
      const said = idOf('report', await lastCall(chat, 'present'))
      assert.ok(
        sent[0].includes(`Retry tests: failed; you reported it as passed; ${said}, ${failure}`)
      )
      assert.ok(sent[0].includes('Rendered UI: not verified'))
      const { checklist } = await eventually('how the correction went', async () => {
        const row = await currentRow(chat)
        return row.checklist.correction && row
      })
      assert.deepEqual(
        [checklist.correction.outcome, checklist.correction.remaining],
        ['failed', 0]
      )
      assert.deepEqual(kinds(checklist.claim), [`${UNIT} contradicted`, `${CI} missing`])
    }
  }
]
