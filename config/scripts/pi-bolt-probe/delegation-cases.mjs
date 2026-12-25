// What a lead can hand over, what holds the specialists to it, and how each way to go wrong ends.

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { SENDS_AGAIN } from './all-modules-cases.mjs'
import {
  isAlive,
  isTask,
  plan,
  saidTo,
  says,
  toolNames,
  toolResults,
  uses
} from './delegating-chat.mjs'
import { eventually } from './harness-bridge-host.mjs'

export const DELEGATION_FILES = {
  'src/a.txt': 'one\ntwo\nthree\n',
  'src/b.txt': 'other\n',
  'secret.txt': 'outside-the-grant\n'
}
const STALLS = { text: 'Still at it', stalls: true }

export const task = (kind, title, steps, more = {}) => ({
  kind,
  title,
  question: `Do “${title}”. ${plan(...steps)}`,
  deliverable: 'one line',
  ...more
})
export const delegates = (tasks, more = {}) => uses('delegate', { action: 'start', tasks, ...more })
const edits = (line, answer) => [
  uses('edit', { path: 'src/a.txt', edits: [{ oldText: 'two', newText: line }] }),
  says(answer)
]

export const leadRequests = (chat) => chat.requests().filter((body) => !isTask(body))
const taskRequests = (chat) => chat.requests().filter(isTask)
/** What the lead's last `delegate` call gave it. */
export const handed = (chat) => toolResults(leadRequests(chat).at(-1)).at(-1)
const states = (chat) => chat.ledger().map(({ state }) => state)
const read = (chat, file) => readFileSync(path.join(chat.project, file), 'utf8')
const status = (chat) =>
  execFileSync('git', ['status', '--porcelain'], { cwd: chat.project, encoding: 'utf8' })

export const pendingQuestion = (chat) =>
  eventually('the question', async () =>
    (await chat.rows()).findLast(
      ({ body }) => body.kind === 'question' && body.resolution.state === 'pending'
    )
  )

async function runningCard(chat, title) {
  return eventually(`${title} to work`, async () => {
    const card = (await chat.cards()).find(({ peer }) => peer.name.endsWith(title))
    const asked = taskRequests(chat).some((body) => saidTo(body).join().includes(`“${title}”`))
    return card?.state === 'running' && asked ? card : null
  })
}

/** No program of a specialist is left, and every delegation says what became of it. */
async function nothingRuns(chat, pids) {
  assert.ok(pids.length > 0)
  await eventually('the programs to end', () => !pids.some(isAlive))
  assert.deepEqual(chat.taskPids(), [])
}

export const delegationCases = [
  {
    title:
      'a specialist gets the tools, files and question it was granted, and nothing of the chat',
    async run(chat) {
      await chat.start()
      const calls = [
        { name: 'read', input: { path: 'src/a.txt' } },
        { name: 'read', input: { path: 'src/../secret.txt' } },
        { name: 'write', input: { path: 'src/a.txt', content: 'changed' } },
        { name: 'bash', input: { command: 'cat secret.txt' } },
        { name: 'delegate', input: { action: 'start', tasks: [] } }
      ]
      await chat.post(
        `Only the lead knows LEAD-ONLY. ${plan(
          delegates([
            task(
              'investigate',
              'Read a file',
              [{ toolCalls: calls }, says('The second line is two.')],
              { paths: ['src'], tools: ['read', 'write'] }
            )
          ]),
          says('Done.')
        )}`
      )
      await chat.settled(1)
      const asked = taskRequests(chat)
      assert.deepEqual(toolNames(asked[0]), ['read'])
      assert.ok(!saidTo(asked[0]).join().includes('LEAD-ONLY'))
      const results = toolResults(asked.at(-1))
      assert.equal(results.length, calls.length)
      assert.match(results[0], /two/)
      assert.match(results[1], /may use only src/)
      assert.ok(results.slice(2).every((result) => /not found|has only these tools/.test(result)))
      assert.ok(!results.join().includes('outside-the-grant'))
      assert.equal(chat.delegationOf(chat.tasks()[0].sessionId), null)

      assert.match(handed(chat), /1 of 1 tasks answered/)
      assert.match(handed(chat), /The second line is two\./)
      const [card] = await chat.cards()
      assert.equal(card.state, 'replied')
      assert.equal(card.peer.name, 'Investigate: Read a file')
      assert.equal(card.peerKey, undefined)
      assert.deepEqual(states(chat), ['closed'])
      assert.deepEqual(chat.taskPids(), [])
      assert.deepEqual(chat.keptFiles(), [])
      assert.equal(status(chat), '')
    }
  },
  {
    title: 'two investigations run side by side',
    async run(chat) {
      await chat.start()
      const meeting = { name: 'side by side', together: 2 }
      const answers = ['First', 'Second'].map((title) =>
        task('investigate', title, [{ ...says(`${title} answer.`), meeting }])
      )
      await chat.post(plan(delegates(answers), says('Done.')))
      await chat.settled(1)
      assert.match(handed(chat), /2 of 2 tasks answered/)
      assert.match(handed(chat), /First answer\.[^]*Second answer\./)
    }
  },
  {
    title: 'a request that arrives again starts nothing twice',
    entry: SENDS_AGAIN,
    async run(chat) {
      await chat.start()
      const once = task('investigate', 'Once', [says('Only one answer.')])
      await chat.post(plan(delegates([once]), says('Done.')))
      await chat.settled(1)
      assert.match(handed(chat), /1 of 1 tasks answered/)
      assert.equal(chat.tasks().length, 1)
      assert.equal(taskRequests(chat).length, 1)
      assert.deepEqual(states(chat), ['closed'])
      assert.match(chat.readAgentFile('sent-again'), /delegation delegation/)
    }
  },
  {
    title:
      'two edits in copies come back as patches, with their conflict first, and a new session reviews one',
    async run(chat) {
      await chat.start()
      const outside = [
        uses('write', { path: '.git/config', content: '[core]\n\tfsmonitor = touch /tmp/no\n' }),
        uses('write', { path: path.join(chat.project, 'src/b.txt'), content: 'reached' })
      ].flatMap(({ toolCalls }) => toolCalls)
      await chat.post(
        plan(
          delegates([
            task('edit', 'Say zwei', edits('zwei', 'Now zwei.')),
            task('edit', 'Say deux', [{ toolCalls: outside }, ...edits('deux', 'Now deux.')])
          ]),
          says('I choose zwei.')
        )
      )
      await chat.settled(1)
      const text = handed(chat)
      const conflict = text.indexOf('change src/a.txt in ways that don’t fit together')
      assert.ok(conflict > 0 && conflict < text.indexOf('Now zwei.'), text)
      assert.equal(read(chat, 'src/a.txt'), DELEGATION_FILES['src/a.txt'])
      assert.equal(read(chat, 'src/b.txt'), DELEGATION_FILES['src/b.txt'])
      assert.equal(status(chat), '')
      const zwei = chat
        .tasks()
        .map(({ peerOf }) => peerOf.task)
        .find(({ title }) => title === 'Say zwei')
      assert.deepEqual(zwei.proposal.files, ['src/a.txt'])
      assert.deepEqual(
        chat.keptFiles().map((file) => path.extname(file)),
        ['.patch', '.patch']
      )
      const cards = await chat.cards()
      const card = cards.find(({ peer }) => peer.name === 'Edit: Say zwei')
      assert.ok(card.reply.includes(zwei.proposal.patch))

      const change = uses('edit', {
        path: 'src/a.txt',
        edits: [{ oldText: 'zwei', newText: 'mine' }]
      })
      const review = [
        { toolCalls: [...uses('read', { path: 'src/a.txt' }).toolCalls, ...change.toolCalls] },
        says('It says zwei.\nVerdict: accept')
      ]
      await chat.post(
        plan(
          delegates([task('review', 'Check zwei', review, { reviews: zwei.taskId })]),
          says('Reviewed.')
        )
      )
      await chat.settled(2)
      const reviewer = chat.tasks().find(({ peerOf }) => peerOf.task.kind === 'review')
      assert.ok(
        chat.tasks().filter(({ sessionId }) => sessionId === reviewer.sessionId).length === 1
      )
      const [first, ...rest] = taskRequests(chat).filter((body) =>
        saidTo(body).join().includes('You review the proposal “Say zwei”')
      )
      assert.deepEqual(toolNames(first), ['find', 'grep', 'ls', 'read'])
      assert.match(saidTo(first).join(), /\+zwei/)
      assert.ok(!JSON.stringify(first).includes('Now zwei.'))
      const [seen, refused] = toolResults(rest.at(-1))
      assert.match(seen, /zwei/)
      assert.match(refused, /not found|has only these tools/)
      assert.match(handed(chat), /with the same model as the implementation/)
      assert.ok(!handed(chat).includes('Missing reviews'))

      execFileSync('git', ['apply', zwei.proposal.patch], { cwd: chat.project })
      assert.equal(read(chat, 'src/a.txt'), 'one\nzwei\nthree\n')
    }
  },
  {
    title:
      'a reviewer past its deadline is stopped, and the lead goes on and hears which review is missing',
    async run(chat) {
      await chat.start()
      await chat.post(
        plan(
          delegates([task('review', 'Slow look', [STALLS], { minutes: 0.05 })]),
          says('Done without the review “Slow look”.')
        )
      )
      await runningCard(chat, 'Slow look')
      const pids = chat.taskPids()
      await chat.settled(1)
      assert.match(handed(chat), /0 of 1 tasks answered/)
      assert.match(
        handed(chat),
        /Missing reviews:\n- Review: Slow look is missing: The peer did not finish in time\./
      )
      assert.match(handed(chat), /Carry on by yourself/)
      const [card] = await chat.cards()
      assert.deepEqual([card.state, card.failure.reason], ['failed', 'timed-out'])
      await nothingRuns(chat, pids)
      assert.deepEqual(states(chat), ['closed'])
    }
  },
  {
    title: 'a person stops one specialist from its card, and the other one finishes',
    async run(chat) {
      await chat.start()
      await chat.post(
        plan(
          delegates([
            task('investigate', 'Endless', [STALLS]),
            task('investigate', 'Quick', [says('Quick answer.')])
          ]),
          says('Done.')
        )
      )
      const card = await runningCard(chat, 'Endless')
      const pids = chat.taskPids()
      await chat.stopTask(card)
      await chat.settled(1)
      assert.match(handed(chat), /1 of 2 tasks answered/)
      assert.match(
        handed(chat),
        /Endless[^\n]*\nincomplete: Stopped\.|Endless[^\n]*\nfailed: Stopped\./
      )
      assert.match(handed(chat), /Quick answer\./)
      await nothingRuns(chat, pids)
    }
  },
  {
    title: 'stopping the lead stops what it waits for',
    async run(chat) {
      await chat.start()
      await chat.post(plan(delegates([task('investigate', 'Endless', [STALLS])]), says('Done.')))
      await runningCard(chat, 'Endless')
      const pids = chat.taskPids()
      await chat.cancel()
      await eventually('the card to end', async () => (await chat.cards())[0].state !== 'running')
      assert.equal((await chat.cards())[0].failure.reason, 'stopped')
      await nothingRuns(chat, pids)
    }
  },
  {
    title: 'a specialist past its budget is stopped, and its cost shows',
    options: { model: { cost: { input: 1000, output: 0, cacheRead: 0, cacheWrite: 0 } } },
    async run(chat) {
      await chat.start()
      const costly = {
        ...uses('read', { path: 'src/a.txt' }),
        usage: { input_tokens: 3_000, output_tokens: 1 }
      }
      await chat.post(
        plan(
          delegates([task('investigate', 'Costly', [costly, STALLS], { budgetUsd: 2 })]),
          says('Done.')
        )
      )
      await chat.settled(1)
      const [card] = await chat.cards()
      assert.match(card.failure.detail, /budget of \$2/)
      assert.ok(card.usage.costUsd >= 3, JSON.stringify(card.usage))
      assert.match(handed(chat), /budget of \$2[^]*\$3\.0/)
      const { budget } = chat.ledger()[0].tree
      assert.match(JSON.stringify(budget), /3000000|300\d{4}/)
    }
  },
  {
    title: 'work that can’t start leaves one agent that goes on and names the missing review',
    options: { repository: false },
    async run(chat) {
      await chat.start()
      const review = (title, more) => task('review', title, [says('Verdict: accept')], more)
      await chat.post(
        plan(
          delegates([task('edit', 'No copy', [says('Never.')])]),
          delegates([review('Unknown model', { model: 'standin/no-such-model' })]),
          delegates([review('Of nothing', { reviews: 'edit-nothing' })]),
          says('Done alone.')
        )
      )
      await chat.settled(1)
      const [noCopy, unknownModel, ofNothing] = toolResults(leadRequests(chat).at(-1))
      assert.match(noCopy, /not the top folder of a Git checkout/)
      assert.match(unknownModel, /Review: Unknown model is missing/)
      assert.match(ofNothing, /no edit task edit-nothing belongs to this chat/)
      for (const told of [noCopy, unknownModel, ofNothing]) {
        assert.match(told, /Carry on by yourself[^]*tell the person which one is missing/)
      }
      chat.sessions.consultLifecycle = null
      await chat.post(plan(delegates([review('No host')]), says('Done alone.')))
      await chat.settled(2)
      assert.match(handed(chat), /can’t delegate here now[^]*tell the person which one is missing/)
      assert.deepEqual(chat.taskPids(), [])
      assert.ok(chat.ledger().every(({ state }) => state === 'closed'))
    }
  },
  {
    title: 'a specialist beyond what one message may use waits for the person, who can say no',
    options: { budget: 1 },
    async run(chat) {
      await chat.start()
      const two = ['One', 'Two'].map((title) => task('review', title, [says('Verdict: accept')]))
      await chat.post(plan(delegates(two), says('Done alone.')))
      const asked = await pendingQuestion(chat)
      assert.equal(chat.tasks().length, 0)
      await chat.answerQuestion(asked, 'continue-without')
      await chat.settled(1)
      assert.match(handed(chat), /never started: the person did not allow it/)
      assert.match(handed(chat), /Review: One is missing[^]*Review: Two is missing/)
      assert.equal(chat.tasks().length, 0)
      assert.deepEqual(states(chat), ['closed'])

      await chat.post(plan(delegates(two), says('Done.')))
      await chat.answerQuestion(await pendingQuestion(chat), 'allow')
      await chat.settled(2)
      assert.match(handed(chat), /2 of 2 tasks answered/)
    }
  },
  {
    title: 'background results come once, ahead of the next message',
    async run(chat) {
      await chat.start()
      const meeting = { name: 'background', together: 2 }
      await chat.post(
        plan(
          delegates([task('investigate', 'Later', [{ ...says('Late answer.'), meeting }])], {
            background: true
          }),
          says('I carry on.')
        )
      )
      await chat.settled(1)
      assert.match(handed(chat), /Investigate: Later[^\n]*(starting|running)/)
      assert.deepEqual(states(chat), ['open'])
      await eventually('the specialist to ask', () => taskRequests(chat).length > 0)
      await chat.post(plan({ ...says('Not yet there.'), meeting }))
      await chat.settled(2)
      await eventually('the answer', async () => (await chat.cards())[0].state === 'replied')
      await eventually('the results to wait', () => chat.taskPids().length === 0)
      const answered = () =>
        leadRequests(chat).filter((body) => saidTo(body).at(-1).includes('Late answer.')).length
      assert.equal(answered(), 0)
      await chat.post(plan(says('Thanks.')))
      await chat.settled(3)
      assert.equal(answered(), 1)
      assert.deepEqual(states(chat), ['closed'])
      await chat.post(plan(uses('delegate', { action: 'results' }), says('Nothing more.')))
      await chat.settled(4)
      assert.match(handed(chat), /No such results wait/)
      assert.equal(saidTo(leadRequests(chat).at(-1)).join().split('Late answer.').length, 2)
    }
  },
  {
    title: 'closing the chat stops its specialists and removes their copies',
    async run(chat) {
      await chat.start()
      await chat.post(
        plan(
          delegates([task('edit', 'Endless edit', [...edits('zwei', '').slice(0, 1), STALLS])], {
            background: true
          }),
          says('I carry on.')
        )
      )
      await chat.settled(1)
      await runningCard(chat, 'Endless edit')
      const pids = chat.taskPids()
      await chat.closeLead()
      await nothingRuns(chat, pids)
      assert.equal((await chat.cards())[0].failure.reason, 'stopped')
      assert.deepEqual(states(chat), ['closed'])
      assert.ok(chat.keptFiles().every((file) => file.endsWith('.patch')))
      assert.equal(status(chat), '')
    }
  }
]

/** Leaves one finished and one endless specialist behind, for a host that is about to die. */
export async function leaveWorkRunning(chat) {
  await chat.start()
  await chat.post(
    plan(
      delegates(
        [
          task('investigate', 'Quick', [says('Quick answer.')]),
          task('edit', 'Endless edit', [...edits('zwei', '').slice(0, 1), STALLS])
        ],
        { background: true }
      ),
      says('I carry on.')
    )
  )
  await chat.settled(1)
  await runningCard(chat, 'Endless edit')
  await eventually('the quick one to end', async () =>
    (await chat.cards()).some(({ state }) => state === 'replied')
  )
  await eventually('its program to end', () => chat.taskPids().length === 1)
  assert.ok(chat.keptFiles().length > 0)
  return { root: chat.root, pids: [chat.programPid(), ...chat.taskPids()] }
}

/** What a new host makes of it. */
export async function workIsSettledOnce(chat, { pids }) {
  await nothingRuns(chat, pids)
  const cards = await chat.cards()
  assert.deepEqual(cards.map(({ state }) => state).toSorted(), ['failed', 'replied'])
  assert.ok(cards.every(({ peerKey }) => peerKey === undefined))
  assert.deepEqual(states(chat), ['open'])
  assert.deepEqual(chat.keptFiles(), [])
  assert.equal(status(chat), '')

  await chat.post(plan(says('Thanks.')))
  await chat.settled(2)
  const told = () => saidTo(leadRequests(chat).at(-1)).join().split('Quick answer.').length - 1
  assert.equal(told(), 1)
  assert.match(saidTo(leadRequests(chat).at(-1)).at(-1), /1 of 2 tasks answered/)
  assert.deepEqual(states(chat), ['closed'])
  await chat.post(plan(says('Nothing more.')))
  await chat.settled(3)
  assert.equal(told(), 1)
}
