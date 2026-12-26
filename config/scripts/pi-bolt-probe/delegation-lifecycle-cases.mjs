// The lifecycle stories every engine has to act out alike, on the real program. The one with a monitor
// runs on the host's own record alone: nothing in a Pi-Bolt chat starts a monitor yet.

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { meet, plan, saidTo, says } from './delegating-chat.mjs'
import { delegates, handed, leadRequests, pendingQuestion, task } from './delegation-cases.mjs'
import { eventually } from './harness-bridge-host.mjs'

const REFUSED = { status: 400 }

/** Each specialist's one reply waits until the story ends that child. */
function onPiBolt(chat) {
  const run = randomUUID()
  const endOf = (name) => ({ name: `${run}:${name}`, together: 2 })
  const kinds = new Map()
  const root = () => chat.ledger()[0]?.root
  const view = () => chat.view(root())
  const nameOf = (childId) => [...kinds].find(([, kind]) => childId.startsWith(`${kind}-`))[0]
  const isOver = () => view().completion.status === 'complete'
  let isCancelled = false
  return {
    async start(children) {
      children.forEach(({ name, reviews }) => kinds.set(name, reviews ? 'review' : 'investigate'))
      const tasks = [...kinds].map(([name, kind]) =>
        task(kind, name, [{ ...says('Verdict: accept'), meeting: endOf(name) }])
      )
      await chat.post(plan(delegates(tasks), says('Done.')))
      await eventually('the delegation', root)
    },
    async allow() {
      await chat.answerQuestion(await pendingQuestion(chat), 'allow')
    },
    async end(name, outcome) {
      await meet(endOf(name), outcome === 'failed' ? REFUSED : undefined)
      await eventually(`${name} to end`, () =>
        view().children.some(({ id, state }) => nameOf(id) === name && state === 'done')
      )
    },
    async cancel() {
      isCancelled = true
      await chat.cancel()
      await eventually('everything to stop', isOver)
    },
    /** A stopped call takes no results, so they come with the next message. */
    async deliver() {
      if (!isOver()) {
        return false
      }
      if (isCancelled) {
        await chat.post(plan(says('Thanks.')))
      }
      await chat.settled(isCancelled ? 2 : 1)
      const told = isCancelled ? saidTo(leadRequests(chat).at(-1)).join() : handed(chat)
      return told.split(`Delegation ${root()}: `).length === 2
    },
    view: async () => view(),
    nameOf
  }
}

export const lifecycleCases = (stories) =>
  stories.map((story) => {
    const hasMonitor = story.children.some(({ role }) => role === 'monitor')
    return {
      title: `${hasMonitor ? 'on the record alone, ' : ''}${story.id}: ${story.title}`,
      options: { budget: story.asksFirst ? 1 : undefined },
      async run(chat, host) {
        const mapping = hasMonitor
          ? host.ledgerLifecycle(chat.sessions.deps.journalDatabase)
          : onPiBolt(chat)
        if (!hasMonitor) {
          await chat.start()
        }
        const { seen, expected } = await host.playLifecycleStory(story, mapping)
        assert.deepEqual(seen, expected)
        assert.deepEqual(chat.taskPids(), [])
      }
    }
  })
