// What became of the work of real chats: from the program, through the chat's records, Observe and
// the plugin contract, into the report of Evaluations. One host does all of it, one step after another.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { workEvidenceFile } from '../harness-benchmark/export-work-evidence.mjs'
import { FILES } from './check-plan-cases.mjs'
import { claimingReply } from './completion-claim-cases.mjs'
import { isTask, onDelegatingHost, plan, playPlan, says, uses } from './delegating-chat.mjs'
import { delegates, task as handedOut } from './delegation-cases.mjs'
import { EVALUATIONS_STORE, loadEvaluations, openEvaluations } from './evaluations-over-host.mjs'
import {
  commitAll,
  eventually,
  loadHost,
  openHost,
  shippedExtension,
  WORKSPACE_IDS
} from './harness-bridge-host.mjs'
import { personOf, startObserve } from './observed-chat.mjs'
import { standinCi } from './standin-ci.mjs'

const DAY_MS = 24 * 60 * 60_000
/** In a file, a command and a prompt, and so in nothing that leaves the host. */
const MARKER = 'zebra-quartz'
const PROJECT = WORKSPACE_IDS.folder
/** Dollars for a million tokens. The stand-in reports one of each for a request. */
const REQUEST_MICROS = 18
const PRICED = { cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 } }
const PULL_REQUEST = 'https://github.com/shop/app/pull/7'
const BASELINE = path.join(
  import.meta.dirname,
  '../harness-benchmark/fixtures/pipeline-exercise/baseline.json'
)
const LOCAL_ONLY = FILES['quirky.yaml'].split('  - id: rendered')[0]

const write = (content) => ({ name: 'write', input: { path: 'src/retry.js', content } })
const bash = (command) => ({ name: 'bash', input: { command } })
const CHECK = bash('sh check.sh src/retry.js')
/** The chats share a folder, so each has to change something of its own. */
const fix = (name) => write(`fixed ${MARKER} ${name}\n`)

const micros = ({ totals }) => totals.reduce((sum, total) => sum + Number(total.micros), 0)

/** The stand-in can change a file before a busy host has read what the chat started from, and then
 *  the host can't say what a check covers. No model answers that fast. */
async function open(chat, sessions) {
  await chat.start()
  await eventually('the files the chat starts from', () =>
    sessions.checkPlan.records.plan(chat.sessionId)
  )
}

/** Asks for `calls` one after another and waits until the claim at the end is stored. */
const work = (chat, sessions, ...calls) =>
  claimed(chat, sessions, () => chat.post(JSON.stringify({ steps: calls })))

async function claimed(chat, sessions, ask) {
  const before = (await chat.ended()).length
  const claims = sessions.chatRecords.workFacts.of(chat.sessionId)?.claims.kept ?? 0
  await ask()
  await chat.settled(before + 1)
  await eventually('the claim of the turn', () => {
    return sessions.chatRecords.workFacts.of(chat.sessionId).claims.kept > claims
  })
}

const steps = [
  {
    title: 'a chat works, claims and is checked before Evaluations ever asks',
    async run({ chats, sessions, person, evaluations }) {
      await person.enable({ exportTo: [] })
      const chat = chats.early
      await open(chat, sessions)
      await work(chat, sessions, fix(chat.sessionId), CHECK)
      assert.deepEqual(evaluations.calls, [])
      assert.equal(evaluations.source().state, 'never')
      const facts = sessions.chatRecords.workFacts.of(chat.sessionId)
      assert.deepEqual(
        facts.claims.newest.claim.standings.map(({ status }) => status),
        ['passed']
      )
    }
  },
  {
    title: 'a grant can share a trace with Evaluations only once it has asked on this host',
    async run({ person, evaluations, taskOf }) {
      await assert.rejects(person.enable({ exportTo: [EVALUATIONS_STORE] }))
      assert.equal((await evaluations.follow(true)).outcome, 'complete')
      const task = taskOf('early')
      assert.equal(task.state, 'verified')
      assert.equal(task.firstPass, true)
      assert.equal(task.delivery, 'unknown')
      assert.equal(task.attempts[0].trace, 'not-shared')
      const { cost, perVerified } = evaluations.work().report.work
      assert.deepEqual(cost.totals, [])
      assert.equal(perVerified.state, 'no-cost')
      await person.enable({ exportTo: [EVALUATIONS_STORE] })
    }
  },
  {
    title:
      'a shared trace gives a standalone chat its cost, delivery stays unknown, and no trace from before is shared',
    async run({ evaluations, taskOf, observedMicros, sessions, chats }) {
      const chat = chats.standalone
      await open(chat, sessions)
      await work(chat, sessions, fix(chat.sessionId), CHECK)
      await evaluations.check()
      const task = taskOf('standalone')
      assert.deepEqual([task.state, task.firstPass, task.delivery], ['verified', true, 'unknown'])
      assert.equal(task.attempts[0].trace, 'recorded')
      assert.equal(task.interventions, 0)
      assert.ok(task.configuration, 'the attempt names what it ran with')
      const spent = await observedMicros(chat)
      assert.ok(spent > 0)
      const { work: total } = evaluations.work().report
      assert.equal(micros(total.cost), spent)
      assert.equal(micros(total.attempts.cost), spent)
      assert.deepEqual(total.states, { verified: 2, failed: 0, unknown: 0 })
      assert.equal(taskOf('early').attempts[0].trace, 'missing')
      assert.equal(total.perVerified.missingCharges, 1)

      const before = JSON.stringify(evaluations.work())
      evaluations.calls.length = 0
      await evaluations.check()
      assert.deepEqual(evaluations.calls, ['list'], 'nothing changed, so nothing is read')
      assert.equal(JSON.stringify(evaluations.work()), before)
    }
  },
  {
    title: 'a program killed in the middle of its work leaves an unknown task with its cost',
    async run({ chats, sessions, evaluations, taskOf, observedMicros }) {
      const chat = chats.interrupted
      await open(chat, sessions)
      await chat.post(JSON.stringify({ steps: [write('start\n'), bash('sleep 30'), CHECK] }))
      await eventually('the slow command', async () =>
        (await chat.rows()).some(
          ({ body }) => body.kind === 'tool-call' && body.input?.command === 'sleep 30'
        )
      )
      process.kill(chat.programPid(), 'SIGKILL')
      await eventually(
        'the end of the program',
        () => !['live', 'reserved'].includes(chat.record().lease.claimStatus)
      )
      await evaluations.check()
      const task = taskOf('interrupted')
      assert.deepEqual([task.state, task.reason], ['unknown', 'interrupted'])
      assert.equal(task.firstPass, null)
      const { work: total } = evaluations.work().report
      assert.deepEqual(total.states, { verified: 2, failed: 0, unknown: 1 })
      assert.equal(
        micros(total.cost),
        (await observedMicros(chat)) + (await observedMicros(chats.standalone))
      )
      // The interrupted work is paid for by what was verified, and isn't left out.
      assert.equal(total.perVerified.amounts[0].micros, String(micros(total.cost) / 2))
    }
  },
  {
    title: 'its replacement is another task until a pipeline or an issue names both',
    async run({ chats, sessions, evaluations, taskOf }) {
      const chat = chats.replacement
      await open(chat, sessions)
      await work(chat, sessions, fix(chat.sessionId), CHECK)
      await evaluations.check()
      const apart = evaluations.work().report.work
      assert.deepEqual([apart.tasks, apart.states.verified, apart.states.unknown], [4, 3, 1])
      assert.equal(taskOf('interrupted').state, 'unknown')

      const { outcomes } = evaluations
      const run = (runId, more) => ({
        runId,
        startedAt: new Date(chat.record().createdAt).toISOString(),
        finishedAt: new Date().toISOString(),
        ...more
      })
      outcomes.commit(
        'SHOP-1',
        run('run-1', {
          status: 'stopped',
          startedAt: new Date(chats.interrupted.record().createdAt).toISOString(),
          cost: evaluations.usd('3000000')
        }),
        {
          stages: [evaluations.stageIn(chats.interrupted.sessionId, 3_000_000, { checks: [] })],
          reviews: []
        }
      )
      outcomes.commit('SHOP-1', run('run-2', { cost: evaluations.usd('1000000') }), {
        stages: [evaluations.stageIn(chat.sessionId, 1_000_000)],
        pullRequest: { provider: 'github', repo: 'shop/app', number: 9 }
      })
      await outcomes.sync()
      outcomes.pullRequest(9, { state: 'merged' })

      const joined = evaluations.work()
      const task = joined.tasks.find(({ issues }) => issues.includes('linear:SHOP-1'))
      assert.equal(task.state, 'verified')
      assert.equal(task.firstPass, false)
      assert.equal(task.delivery, 'merged')
      assert.equal(task.attempts.length, 2)
      const { work: total } = joined.report
      assert.deepEqual([total.tasks, total.states.verified, total.attempts.total], [3, 3, 4])
      assert.ok(total.states.verified <= apart.states.verified, 'a join adds no success')
      // Pipelines owns the cost of its runs, so what Observe saw of the two chats isn't added.
      const own = joined.tasks.find(({ id }) => id.includes('standalone'))
      assert.equal(
        micros(total.cost),
        4_000_000 + Number(own.charges.reduce((sum, { cost }) => sum + Number(cost.micros), 0))
      )
    }
  },
  {
    title: 'a pull request passes, is merged and then reverted, as one task and one spend',
    async run({ host, chats, sessions, evaluations, taskOf, observedMicros }) {
      const chat = chats['pull-request']
      await open(chat, sessions)
      await work(chat, sessions, fix(chat.sessionId), CHECK)
      const review = host.chatReviewLink(PULL_REQUEST)
      await chat.append('review', host.chatReviewNoticeBody({ kind: 'opened', review }))
      await evaluations.check()
      const { outcomes } = evaluations
      const seen = () => [taskOf('pull-request').state, taskOf('pull-request').delivery]
      outcomes.pullRequest(7, { state: 'open' })
      assert.deepEqual(seen(), ['verified', 'open'])
      outcomes.clock = Date.now()
      outcomes.pullRequest(7, { state: 'merged' })
      assert.deepEqual(seen(), ['verified', 'merged'])
      const passed = evaluations.work().report.work

      outcomes.clock = Date.now()
      outcomes.pullRequest(8, { state: 'merged' }, 'Reverts shop/app#7')
      assert.deepEqual(seen(), ['failed', 'reverted'])
      const reverted = evaluations.work().report.work
      assert.equal(reverted.tasks, passed.tasks)
      assert.equal(reverted.states.verified, passed.states.verified - 1)
      assert.equal(reverted.escaped.found, 1)
      assert.deepEqual(reverted.cost, passed.cost)
      const [charge] = taskOf('pull-request').charges
      assert.equal(Number(charge.cost.micros), await observedMicros(chat))
    }
  },
  {
    title: 'a repair verifies the reverted work, and only another merge delivers it',
    async run({ host, chats, sessions, evaluations, taskOf }) {
      const chat = chats['pull-request']
      const { outcomes } = evaluations
      const before = evaluations.work().report.work
      await work(chat, sessions, fix('the repair'), CHECK)
      const review = host.chatReviewLink(PULL_REQUEST.replace('/7', '/12'))
      await chat.append('repair', host.chatReviewNoticeBody({ kind: 'opened', review }))
      await evaluations.check()
      const seen = () => [taskOf('pull-request').state, taskOf('pull-request').delivery]
      assert.deepEqual(seen(), ['verified', 'reverted'])
      outcomes.clock = Date.now()
      outcomes.pullRequest(12, { state: 'open' })
      assert.deepEqual(seen(), ['verified', 'reverted'])
      outcomes.pullRequest(12, { state: 'merged' })
      assert.deepEqual(seen(), ['verified', 'merged'])
      const { work: after } = evaluations.work().report
      assert.deepEqual([after.tasks, after.escaped], [before.tasks, before.escaped])
    }
  },
  {
    title: 'a conversation that was lost and replaced is a second attempt, never a second success',
    async run({ chats, sessions, evaluations, taskOf, observedMicros }) {
      const chat = chats.replaced
      const before = evaluations.work().report.work
      await open(chat, sessions)
      await work(chat, sessions, fix('at first'), CHECK)
      await chat.restartPiBolt()
      const { path: agentDir } = chat.record().accountHome
      rmSync(path.join(agentDir, 'sessions'), { recursive: true })
      await work(chat, sessions, fix(chat.sessionId), CHECK)
      await evaluations.check()
      const task = taskOf('replaced')
      assert.deepEqual(
        task.attempts.map(({ end, verdict }) => [end, verdict?.state ?? null]),
        [
          ['replaced', null],
          ['open', 'verified']
        ]
      )
      assert.deepEqual([task.state, task.firstPass], ['verified', false])
      const spent = task.charges.reduce((sum, { cost }) => sum + Number(cost.micros), 0)
      assert.equal(spent, await observedMicros(chat))
      const { work: total } = evaluations.work().report
      assert.equal(total.tasks, before.tasks + 1)
      assert.equal(total.states.verified, before.states.verified + 1)
      assert.equal(total.firstPass.passed, before.firstPass.passed)
      assert.equal(total.attempts.replaced, before.attempts.replaced + 1)
    }
  },
  {
    title: 'a chat that goes on with another agent keeps its first attempt and what that cost',
    async run({ chats, sessions, evaluations, taskOf, observedMicros }) {
      const before = evaluations.work().report.work
      const goOn = async (chat) => {
        await chat.moveToOtherAgent()
        await chat.post('Go on.')
        await eventually('the other agent', () => chat.record().providerHandleChain.length > 0)
      }
      const { moved, unread } = chats
      const spent = new Map()
      for (const chat of [moved, unread]) {
        await open(chat, sessions)
        await work(chat, sessions, fix(chat.sessionId), CHECK)
        spent.set(chat, await observedMicros(chat))
      }
      await goOn(unread)
      await evaluations.check()
      assert.deepEqual([taskOf('moved').state, taskOf('moved').firstPass], ['verified', true])
      await goOn(moved)
      await evaluations.check()
      for (const [name, chat] of Object.entries({ moved, unread })) {
        const task = taskOf(name)
        assert.deepEqual(
          [task.state, task.reason, task.firstPass],
          ['unknown', 'not-claimed-since', false]
        )
        assert.deepEqual(
          task.attempts.map(({ end, trace }) => [end, trace]),
          [
            ['replaced', 'recorded'],
            ['open', 'off']
          ]
        )
        const [first, second] = task.charges.map(({ cost }) => cost.micros)
        assert.deepEqual([Number(first), second], [spent.get(chat), null])
      }
      const { work: total } = evaluations.work().report
      assert.deepEqual(
        [total.tasks, total.states.verified, total.states.unknown],
        [before.tasks + 2, before.states.verified, before.states.unknown + 2]
      )
    }
  },
  {
    title: 'a chat whose program fails to start is an unknown task, not a missing one',
    async run({ chats, evaluations, taskOf, startWith }) {
      const before = evaluations.work().report.work
      const chat = chats.broken
      startWith(process.execPath)
      await assert.rejects(chat.start())
      startWith(null)
      assert.deepEqual(chat.record().providerHandleChain, [])
      await evaluations.check()
      const task = taskOf('broken')
      assert.deepEqual([task.state, task.firstPass], ['unknown', null])
      assert.deepEqual(
        task.charges.map(({ cost }) => cost.micros),
        [null]
      )
      const { work: total } = evaluations.work().report
      assert.deepEqual(
        [total.tasks, total.attempts.total, total.states.unknown, total.states.verified],
        [
          before.tasks + 1,
          before.attempts.total + 1,
          before.states.unknown + 1,
          before.states.verified
        ]
      )
      assert.equal(evaluations.source().unreadable, 0)
      evaluations.calls.length = 0
      await evaluations.check()
      assert.deepEqual(evaluations.calls, ['list'])
    }
  },
  {
    title: 'what a specialist did and cost is its lead’s, in the task and in the attempt',
    async run({ chats, sessions, evaluations, taskOf, observedMicros }) {
      const before = evaluations.work().report.work
      const chat = chats.handing
      await open(chat, sessions)
      const asked = handedOut('investigate', 'Read it', [
        uses('read', { path: 'src/retry.js' }),
        says('Read.')
      ])
      const { name, input } = fix(chat.sessionId)
      await claimed(chat, sessions, () =>
        chat.post(
          plan(delegates([asked]), uses(name, input), uses(CHECK.name, CHECK.input), says('Done.'))
        )
      )
      const specialist = sessions.deps.store.listRecords().find(({ peerOf }) => peerOf?.task)
      assert.equal(specialist.peerOf.leadSessionId, chat.sessionId)
      await evaluations.check()
      assert.ok(evaluations.exchanged.at(-1).includes(`"delegatedBy":"${chat.sessionId}"`))
      const task = taskOf('handing')
      assert.deepEqual([task.state, task.firstPass, task.attempts.length], ['verified', true, 1])
      const spent = task.charges.reduce((sum, { cost }) => sum + Number(cost.micros), 0)
      const ofSpecialist = chat.requests().filter(isTask).length * REQUEST_MICROS
      assert.ok(ofSpecialist > 0)
      assert.equal(spent, (await observedMicros(chat)) + ofSpecialist)
      const { work: total } = evaluations.work().report
      assert.deepEqual(
        [total.tasks, total.attempts.total, total.states.verified, total.cost.unpriced],
        [
          before.tasks + 1,
          before.attempts.total + 1,
          before.states.verified + 1,
          before.cost.unpriced
        ]
      )
      assert.equal(micros(total.cost), micros(before.cost) + spent)
      assert.equal(micros(total.attempts.cost), micros(before.attempts.cost) + spent)
    }
  },
  {
    title: 'a chat that a person started fresh is a second attempt at the same task',
    async run({ chats, sessions, evaluations, taskOf }) {
      const { stalled, fresh } = chats
      await open(stalled, sessions)
      await work(stalled, sessions, write('broken\n'), CHECK)
      await evaluations.check()
      const before = evaluations.work().report.work
      assert.equal(taskOf('stalled').state, 'failed')

      const { name, input } = fix(fresh.sessionId)
      const again = plan(uses(name, input), uses(CHECK.name, CHECK.input), says('Done.'))
      await claimed(fresh, sessions, () => stalled.startFresh(fresh, again))
      await evaluations.check()
      const task = taskOf('fresh')
      assert.deepEqual(
        task.units.map(({ id }) => id),
        [stalled, fresh].map(({ sessionId }) => `chat:${sessionId}`)
      )
      assert.deepEqual([task.state, task.firstPass, task.attempts.length], ['verified', false, 2])
      const { work: total } = evaluations.work().report
      assert.deepEqual(
        [total.tasks, total.states.verified, total.firstPass.passed],
        [before.tasks, before.states.verified + 1, before.firstPass.passed]
      )
    }
  },
  {
    title: 'one task stays one when a chat in the middle of its fresh starts is deleted',
    async run({ chats, sessions, evaluations, taskOf }) {
      const { stalled, fresh, freshest } = chats
      const { name, input } = fix(freshest.sessionId)
      const again = plan(uses(name, input), uses(CHECK.name, CHECK.input), says('Done.'))
      await claimed(freshest, sessions, () => fresh.startFresh(freshest, again))
      await evaluations.check()
      const { tasks, states } = evaluations.work().report.work
      assert.equal(taskOf('freshest').attempts.length, 3)

      await sessions.purgeConversation(fresh.sessionId, async () => undefined)
      await evaluations.check()
      const task = taskOf('freshest')
      assert.deepEqual(
        task.units.map(({ id }) => id),
        [stalled, freshest].map(({ sessionId }) => `chat:${sessionId}`)
      )
      assert.deepEqual([task.state, task.firstPass, task.attempts.length], ['verified', false, 2])
      const { work: total } = evaluations.work().report
      assert.deepEqual([total.tasks, total.states], [tasks, states])
    }
  },
  {
    title: 'a late CI result verifies the claim, and a conflicting one after it takes that back',
    async run({ host, project, chats, sessions, evaluations, taskOf }) {
      const chat = chats.late
      execFileSync('sh', ['-c', 'cat > quirky.yaml'], { cwd: project, input: FILES['quirky.yaml'] })
      commitAll(project, 'init')
      await open(chat, sessions)
      await work(chat, sessions, fix('late'), CHECK)
      const said = async () => {
        await evaluations.check()
        return [taskOf('late').state, taskOf('late').reason]
      }
      assert.deepEqual(await said(), ['unknown', 'checks-open'])

      commitAll(project)
      const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: project, encoding: 'utf8' })
      const review = host.chatReviewLink(PULL_REQUEST.replace('/7', '/11'))
      const ciSays = async (name, conclusion) => {
        globalThis.quirkyProbeCi = async (asked) =>
          asked === head.trim()
            ? [
                {
                  name: 'ui',
                  status: 'completed',
                  conclusion,
                  url: `${review.url}/checks`,
                  startedAt: new Date().toISOString()
                }
              ]
            : null
        const verdict = conclusion === 'success' ? 'passed' : 'failed'
        const before = sessions.chatRecords.workFacts.of(chat.sessionId).claims.newest.updates
          .length
        await chat.append(
          name,
          host.chatReviewNoticeBody({ kind: 'checks', review, head: head.trim(), verdict })
        )
        await eventually(
          `the claim to hear of ${conclusion}`,
          () =>
            sessions.chatRecords.workFacts.of(chat.sessionId).claims.newest.updates.length > before
        )
      }
      await ciSays('ci-1', 'success')
      assert.deepEqual(await said(), ['verified', 'checks-passed'])
      await ciSays('ci-2', 'failure')
      assert.deepEqual(await said(), ['failed', 'checks-failed'])
      delete globalThis.quirkyProbeCi
    }
  },
  {
    title: 'a retried benchmark attempt and a second import add no success and no spend',
    async run({ evaluations }) {
      const stored = JSON.parse(readFileSync(BASELINE, 'utf8'))
      const file = workEvidenceFile([stored])
      assert.deepEqual((await evaluations.importFile(file)).imported, {
        saved: 60,
        duplicate: 0,
        conflict: 0
      })
      const { work: total, benchmarks } = evaluations.work().report
      const scripted = benchmarks.find(({ arm }) => arm.startsWith('pi-bolt-scripted'))
      const passed = stored.records.filter(({ final }) => final?.verified).length
      const spent = stored.records.reduce((sum, { cost }) => sum + Number(cost.micros ?? 0), 0)
      assert.equal(scripted.tasks, 15)
      assert.equal(scripted.states.verified, passed)
      assert.equal(micros(scripted.cost), spent)
      const others = benchmarks.filter((arm) => arm !== scripted)
      assert.ok(others.every(({ tasks, states }) => tasks === 15 && states.unknown === 15))

      const before = JSON.stringify(evaluations.work())
      assert.equal((await evaluations.importFile(file)).imported.duplicate, 60)
      assert.equal(JSON.stringify(evaluations.work()), before)

      const first = file.records.find(({ attempts }) => attempts[0].end === 'completed')
      const retry = {
        ...first,
        id: `${first.id}-retry`,
        attempts: first.attempts.map((attempt) => ({ ...attempt, id: `${attempt.id}-retry` }))
      }
      await evaluations.importFile({ ...file, records: [retry] })
      const after = evaluations.work().report
      const again = after.benchmarks.find(({ arm }) => arm === scripted.arm)
      assert.deepEqual([again.tasks, again.states], [scripted.tasks, scripted.states])
      assert.equal(again.attempts.total, scripted.attempts.total + 1)
      assert.equal(again.firstPass.passed, scripted.firstPass.passed - 1)
      assert.equal(micros(again.cost), spent + Number(first.attempts[0].spend.prices[0].micros))
      assert.deepEqual(after.work, total, 'a benchmark is never counted with real work')
    }
  },
  {
    title:
      'Evaluations is turned off: chats go on, and what it holds can’t be erased behind its back',
    async run({ chats, sessions, evaluations, person, erasedFrom }) {
      evaluations.turnOff()
      evaluations.calls.length = 0
      const chat = chats.standalone
      await work(chat, sessions, fix('once more'), CHECK)
      assert.deepEqual(evaluations.calls, [])
      await person.erase(200)
      assert.equal(await erasedFrom(EVALUATIONS_STORE), false)
      assert.ok(evaluations.collections().length > 0)
    }
  },
  {
    title: 'an erased trace leaves Evaluations at its next pass, and its cost is missing, not zero',
    async run({ evaluations, erasedFrom, taskOf }) {
      await evaluations.check()
      assert.deepEqual(evaluations.collections(), [])
      await evaluations.check()
      assert.equal(await erasedFrom(EVALUATIONS_STORE), true)
      const task = taskOf('pull-request')
      assert.equal(task.attempts[0].trace, 'erased')
      assert.equal(task.charges[0].cost.micros, null)
      const { work: total } = evaluations.work().report
      assert.equal(total.tasks, 11)
      assert.ok(total.cost.unpriced > 0)
      assert.equal(total.perVerified.missingCharges, total.cost.unpriced)
    }
  },
  {
    title: 'an expired trace is dropped by its own date without the host',
    async run({ chats, sessions, evaluations, person, taskOf }) {
      await person.enable({ exportTo: [EVALUATIONS_STORE] })
      const chat = chats.expiring
      await open(chat, sessions)
      await work(chat, sessions, fix('for good'), CHECK)
      await evaluations.check()
      assert.match(taskOf('expiring').attempts[0].trace, /^(recorded|partial)$/)
      const { state, reason } = taskOf('expiring')
      const { tasks, states } = evaluations.work().report.work
      evaluations.expire(Date.now() + 15 * DAY_MS)
      assert.deepEqual(evaluations.collections(), [])
      const task = taskOf('expiring')
      assert.equal(task.attempts[0].trace, 'expired')
      assert.deepEqual([task.state, task.reason], [state, reason])
      assert.equal(task.charges[0].cost.micros, null)
      const after = evaluations.work().report.work
      assert.deepEqual([after.tasks, after.states], [tasks, states])
    }
  },
  {
    title: 'a workspace held out for scoring is only counted, and a grant is checked at each read',
    async run({ evaluations, person }) {
      const imported = evaluations.work().report.work.tasks
      const before = evaluations.source().removed
      await person.enable({ exportTo: [EVALUATIONS_STORE], holdouts: [PROJECT] })
      await evaluations.check()
      const { withheld, removed } = evaluations.source()
      assert.ok(withheld >= imported, `${withheld} withheld`)
      assert.equal(removed - before, withheld)
      assert.ok(!evaluations.exchanged.at(-1).includes('chat:'))
      evaluations.grants['quirky.evaluations'] = []
      assert.equal((await evaluations.check()).outcome, 'failed')
    }
  },
  {
    title: 'nothing that a person or the agent wrote was exported',
    run({ evaluations, project }) {
      const all = evaluations.exchanged.join('\n')
      assert.ok(all.includes('chat:'))
      for (const text of [MARKER, 'sleep 30', 'check.sh', 'src/retry.js', project]) {
        assert.ok(!all.includes(text), `the export holds ${text}`)
      }
    }
  }
]

async function openWorld(program, folder) {
  const command = path.join(folder, 'program')
  const startWith = (other) => {
    rmSync(command, { force: true })
    symlinkSync(other ?? program, command)
  }
  startWith(null)
  const host = await loadHost(folder, [standinCi])
  const observe = await startObserve(host, path.join(folder, 'observe'))
  let first = null
  const sources = {
    service: () => observe,
    record: (sessionId) => first?.another(sessionId).record() ?? null
  }
  first = await openHost(host, {
    command,
    extension: await shippedExtension(host),
    files: { ...FILES, 'quirky.yaml': LOCAL_ONLY },
    model: PRICED,
    reply: (request) =>
      JSON.stringify(request.body.messages).includes('PLAN:')
        ? playPlan(request)
        : claimingReply(request),
    capabilities: { plugins: null, traces: host.observedChatCollection(sources) },
    openWith: onDelegatingHost({ chatTurnTrace: host.chatTurnTraces(sources) })
  })
  await first.decide('extension', {
    modules: ['check-plan', 'delegation', 'trajectory'],
    allowUntested: true
  })
  const { sessions, agent, project } = first
  const person = personOf(observe, agent)
  const evaluations = openEvaluations(host, await loadEvaluations(folder), {
    project: PROJECT,
    catalog: async () => ({
      projects: [],
      groups: [],
      repos: [],
      folders: [{ id: PROJECT.slice('folder:'.length), name: 'Probe', projectGroupId: null }],
      worktrees: []
    }),
    port: host.workEvidenceOwner({
      chats: async () => ({
        records: () => sessions.deps.store.listRecords(),
        facts: sessions.chatRecords.workFacts
      }),
      traces: () => observe
    })
  })
  const chats = Object.fromEntries(
    [
      'early',
      'standalone',
      'interrupted',
      'replacement',
      'pull-request',
      'replaced',
      'moved',
      'unread',
      'broken',
      'late',
      'handing',
      'stalled',
      'fresh',
      'freshest',
      'expiring'
    ].map((name) => [name, first.another(`session-${name}`)])
  )
  return {
    host,
    sessions,
    project,
    person,
    evaluations,
    chats,
    /** Has the next chat start something else, or the real program again. */
    startWith,
    log: first.log,
    /** What Observe itself says that a chat cost, which the import has to agree with. */
    async observedMicros(chat) {
      const { total } = await person.cost(host, chat)
      return total.prices.reduce((sum, price) => sum + price.micros, 0)
    },
    /** Whether a store has confirmed the newest erase. */
    async erasedFrom(store) {
      const { deletions } = await person.status()
      const found = deletions.at(-1).stores.find(({ id }) => id === store)
      assert.ok(found, JSON.stringify(deletions))
      return found.acknowledgedAt !== null
    },
    taskOf(name) {
      const task = evaluations
        .work()
        .tasks.find(({ units, attempts }) =>
          [...units, ...attempts].some(({ id }) => id.includes(`session-${name}`))
        )
      assert.ok(task, `no task of ${name}`)
      return task
    },
    async close() {
      await first.close()
      evaluations.close()
      observe.stop()
    }
  }
}

async function runWorkEvidenceChecks(command, print = console.log) {
  const folder = mkdtempSync(path.join(tmpdir(), 'quirky-work-evidence-'))
  let world = null
  try {
    world = await openWorld(command, folder)
    for (const { title, run } of steps) {
      try {
        await run(world)
        print(`✓ ${title}`)
      } catch (error) {
        // Each step starts from what the one before it left.
        print(`✗ ${title}\n    ${error.stack}\n    ${world.log.join('\n    ')}`)
        return 1
      }
    }
    return 0
  } finally {
    delete globalThis.quirkyProbeCi
    await world?.close()
    rmSync(folder, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command] = process.argv.slice(2)
  if (!command) {
    console.error('Usage: run-work-evidence-checks.mjs <pi-bolt program>')
    process.exit(2)
  }
  process.exitCode = await runWorkEvidenceChecks(path.resolve(command))
}
