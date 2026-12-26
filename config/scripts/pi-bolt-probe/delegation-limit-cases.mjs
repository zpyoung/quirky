// What still holds a specialist when something works against its limits: links in the workspace, a
// model that never stops spending, and a chat that closes at a bad moment.

import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { isAlive, meet, plan, saidTo, says, toolResults, uses } from './delegating-chat.mjs'
import {
  delegates,
  handed,
  leadRequests,
  nothingRuns,
  pendingQuestion,
  read,
  runningCard,
  STALLS,
  states,
  task,
  taskRequests
} from './delegation-cases.mjs'
import { eventually } from './harness-bridge-host.mjs'

const COSTS_3_DOLLARS = { input_tokens: 3_000, output_tokens: 1 }
const PRICED = { cost: { input: 1000, output: 0, cacheRead: 0, cacheWrite: 0 } }

/** How long after the request the chat closes: while Quirky plans it, makes its session or runs it.
 *  Null closes it before the host gets to do anything. */
const CLOSED_AFTER_MS = [null, 0, 1, 3, 10, 30, 100, 400]

/** What the bridge adds to a request before the host gets it. */
const HOST_DEFAULTS = { paths: [], minutes: 10, budgetUsd: 1 }

const cardOf = async (chat, title) =>
  (await chat.cards()).find(({ peer }) => peer.name.endsWith(title))

/** Every task is over and paid for, and the lead's next message brings nothing of them. */
async function endedUntold(chat) {
  await eventually('every delegation to end', () =>
    states(chat).every((state) => state === 'closed')
  )
  const endless = (await chat.cards()).filter(({ peer }) => peer.name.includes('Endless'))
  assert.ok(endless.length > 0)
  assert.ok(endless.every(({ failure }) => failure?.reason === 'stopped'))
  const before = leadRequests(chat).length
  await chat.post(plan(says('Thanks.')))
  await eventually('the lead to ask', () => leadRequests(chat).length > before)
  const told = saidTo(leadRequests(chat).at(-1)).join()
  assert.ok(!told.includes('Unwanted answer.') && !told.includes('tasks answered'), told)
}

export const delegationLimitCases = [
  {
    title: 'a chat that was started with a limit gets no specialist to go past it',
    async run(chat) {
      await chat.start()
      const { store } = chat.sessions.deps
      await store.transitionHandoff(chat.sessionId, (record) => ({
        ...record,
        launchBounds: { v: 1, activeMs: 3_600_000 }
      }))
      const asked = task('investigate', 'Read a file', [says('Read.')])
      await chat.post(plan(delegates([asked]), says('Done alone.')))
      await chat.settled(1)
      assert.match(handed(chat), /started with limits[^]*would not hold a specialist/)
      assert.deepEqual([chat.tasks(), states(chat), taskRequests(chat)], [[], [], []])
    }
  },
  {
    title: 'a link that was granted leads no specialist out of its workspace or its copy',
    async run(chat) {
      await chat.start()
      const outside = path.join(chat.root, 'outside')
      mkdirSync(outside)
      writeFileSync(path.join(outside, 'private.txt'), 'outside-the-workspace\n')
      symlinkSync(outside, path.join(chat.project, 'out'))
      symlinkSync(path.join(chat.project, 'src'), path.join(chat.project, 'back'))
      symlinkSync('src', path.join(chat.project, 'near'))
      const before = read(chat, 'src/b.txt')
      const writes = (file) => uses('write', { path: file, content: 'reached\n' })
      await chat.post(
        plan(
          delegates([
            task('investigate', 'Out', [uses('read', { path: 'out/private.txt' }), says('Read.')], {
              paths: ['out']
            })
          ]),
          delegates([
            task('edit', 'Out and in', [writes('out/new.txt'), says('Wrote.')], {
              paths: ['src', 'out']
            })
          ]),
          delegates([
            task('edit', 'Back', [writes('back/b.txt'), says('Wrote.')], { paths: ['back'] })
          ]),
          delegates([
            task('edit', 'Near', [writes('near/b.txt'), says('Wrote.')], { paths: ['near'] })
          ]),
          says('Done.')
        )
      )
      await chat.settled(1)
      const [out, outAndIn, back, near] = toolResults(leadRequests(chat).at(-1))
      assert.match(out, /out is not in the workspace/)
      assert.match(outAndIn, /out is not in the workspace/)
      assert.match(back, /failed: back leads out of the copy/)
      assert.match(near, /1 of 1 tasks answered/)
      assert.deepEqual(
        (await chat.cards()).map(({ peer, state }) => [peer.name, state]),
        [
          ['Edit: Back', 'failed'],
          ['Edit: Near', 'replied']
        ]
      )
      assert.ok(!JSON.stringify(chat.requests()).includes('outside-the-workspace'))
      assert.throws(() => readFileSync(path.join(outside, 'new.txt')), /ENOENT/)
      assert.equal(read(chat, 'src/b.txt'), before)
      const { peerOf } = chat.tasks().find((record) => record.peerOf.task.title === 'Near')
      assert.deepEqual(peerOf.task.proposal.files, ['src/b.txt'])
    }
  },
  {
    title:
      'a specialist that keeps spending gets no reply past its budget, and used up its consult',
    options: { budget: 1, model: PRICED },
    async run(chat) {
      await chat.start()
      const spends = { ...uses('read', { path: 'src/a.txt' }), usage: COSTS_3_DOLLARS }
      const costly = (title) => task('investigate', title, [spends], { budgetUsd: 5 })
      await chat.post(
        plan(delegates([costly('Costly')]), delegates([costly('Again')]), says('Done.'))
      )
      const asked = await pendingQuestion(chat)
      const card = await cardOf(chat, 'Costly')
      // the first reply is within 5 dollars and the second goes over, so there is no third
      assert.equal(taskRequests(chat).length, 2)
      assert.match(card.failure.detail, /Stopped at its budget of \$5/)
      assert.ok(card.usage.costUsd > 5 && card.usage.costUsd < 6.1, JSON.stringify(card.usage))
      const { spentMicros } = chat.view(card.consultId).budget
      assert.ok(spentMicros > 5_000_000 && spentMicros < 6_100_000, String(spentMicros))
      await chat.answerQuestion(asked, 'continue-without')
      await chat.settled(1)
      const [first, second] = toolResults(leadRequests(chat).at(-1))
      assert.match(first, /budget of \$5[^]*\$6\.0/)
      assert.match(second, /never started: the person did not allow it/)
      assert.equal(taskRequests(chat).length, 2)
    }
  },
  {
    title: 'a specialist past its budget pays for no summary of its conversation either',
    options: { model: PRICED, contextWindow: 18_000, keepRecentTokens: 1 },
    async run(chat) {
      await chat.start()
      const spends = { ...uses('read', { path: 'src/a.txt' }), usage: COSTS_3_DOLLARS }
      await chat.post(
        plan(delegates([task('investigate', 'Costly', [spends], { budgetUsd: 2 })]), says('Done.'))
      )
      await chat.settled(1)
      const [card] = await chat.cards()
      assert.match(card.failure.detail, /Stopped at its budget of \$2/)
      // the lead twice and one reply of the specialist
      assert.equal(chat.requests().length, 3)
    }
  },
  {
    title: 'a chat that closes while Quirky starts a specialist leaves none behind',
    async run(chat) {
      await chat.start()
      const refusals = []
      for (const [round, afterMs] of CLOSED_AFTER_MS.entries()) {
        const starting = chat.hostStarts({
          callId: `call-${round}`,
          background: true,
          tasks: [
            {
              ...task('investigate', `Round ${round}`, [STALLS]),
              ...HOST_DEFAULTS,
              model: chat.model
            }
          ],
          leadTools: ['read']
        })
        if (afterMs !== null) {
          await new Promise((resolve) => setTimeout(resolve, afterMs))
        }
        await chat.closeLead()
        const answer = await starting
        refusals.push(/closed before anything started/.test(answer.text))
        assert.deepEqual(chat.taskPids(), [], `closed after ${afterMs} ms`)
        assert.ok(
          states(chat).every((state) => state === 'closed'),
          `closed after ${afterMs} ms: ${states(chat)}`
        )
      }
      assert.equal(refusals[0], true)
      assert.equal(refusals.at(-1), false)
      assert.ok((await chat.cards()).every(({ state }) => state !== 'running'))
    }
  },
  {
    title: 'closing the chat ends what its agent asked for in the same moment',
    async run(chat) {
      await chat.start()
      const meeting = { name: 'closing', together: 2 }
      const endless = delegates([task('investigate', 'Endless', [STALLS])], { background: true })
      await chat.post(plan({ ...endless, meeting }, says('I carry on.')))
      await eventually('the lead to ask', () => leadRequests(chat).length > 0)
      const program = chat.programPid()
      const closed = chat.closeChat()
      await meet(meeting)
      await closed
      await nothingRuns(chat, [program])
      await eventually('every delegation to end', () =>
        states(chat).every((state) => state === 'closed')
      )
    }
  },
  {
    title: 'turning delegation off ends every specialist, and the lead gets none of their answers',
    async run(chat) {
      await chat.start()
      const tasks = (when) => [
        task('investigate', `Quick ${when}`, [says('Unwanted answer.')]),
        task('investigate', `Endless ${when}`, [STALLS])
      ]
      await chat.post(plan(delegates(tasks('behind'), { background: true }), says('I carry on.')))
      await chat.settled(1)
      await chat.post(plan(delegates(tasks('awaited').slice(1)), says('Went on alone.')))
      await runningCard(chat, 'Endless behind')
      await runningCard(chat, 'Endless awaited')
      await eventually(
        'the quick one to end',
        async () => (await cardOf(chat, 'Quick behind')).state === 'replied'
      )
      const pids = chat.taskPids()
      await chat.decide('extension', { modules: ['run-summary'], allowUntested: true })
      await chat.settled(2)
      assert.match(handed(chat), /Carry on by yourself/)
      await nothingRuns(chat, pids)
      await endedUntold(chat)
    }
  },
  {
    title: 'a background specialist outlives its lead’s program, but not a declined extension',
    async run(chat) {
      await chat.start()
      const endless = delegates([task('investigate', 'Endless', [STALLS])], { background: true })
      await chat.post(plan(endless, says('I carry on.')))
      await chat.settled(1)
      await runningCard(chat, 'Endless')
      const pids = chat.taskPids()
      const program = chat.programPid()
      process.kill(program)
      await eventually('the lead’s program to end', () => !isAlive(program))
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      assert.ok(pids.length > 0 && pids.every(isAlive))
      assert.equal((await cardOf(chat, 'Endless')).state, 'running')

      await chat.decide('extension', {}, 'decline')
      await nothingRuns(chat, pids)
      await endedUntold(chat)
    }
  },
  {
    title: 'a specialist works beside a chat in a Git worktree',
    options: { worktree: true },
    async run(chat) {
      await chat.start()
      const change = uses('write', { path: 'src/b.txt', content: 'changed\n' })
      await chat.post(
        plan(delegates([task('edit', 'Change', [change, says('Changed.')])]), says('Done.'))
      )
      await chat.settled(1)
      assert.match(handed(chat), /1 of 1 tasks answered[^]*src\/b\.txt/)
      const [{ location, peerOf }] = chat.tasks()
      assert.equal(location.workspaceKind, 'git-worktree')
      assert.deepEqual(peerOf.task.proposal.files, ['src/b.txt'])
      assert.equal(read(chat, 'src/b.txt'), 'other\n')
      assert.ok(saidTo(taskRequests(chat)[0]).join().includes('“Change”'))
    }
  }
]
