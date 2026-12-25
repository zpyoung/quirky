import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { projectTrajectory } from '../../../src/packages/plugin-sdk/trajectory.js'
import { eventually } from './harness-bridge-host.mjs'
import { openObservedChat, personOf, startObserve } from './observed-chat.mjs'
import { bash, endings, isEnd, MARKER, openTracedChat, TRACE_STATUS } from './trajectory-chat.mjs'

/** The host as it ships, with the module on and nobody's permission to collect. */
export async function checkWithoutGrant(host, command, directory) {
  const service = await startObserve(host, directory)
  const record = () => chat.record()
  const chat = await openTracedChat(host, {
    command,
    replies: [
      { toolCalls: [bash(`echo ${MARKER}`), bash('exit 3')] },
      { text: MARKER },
      { text: MARKER }
    ],
    capabilities: { traces: host.observedChatCollection({ service: () => service, record }) }
  })
  try {
    await chat.start()
    await chat.send('work')
    await chat.send('more work')
    const status = await eventually('the notice', () => chat.agentData(TRACE_STATUS))
    assert.equal(status.head, 'Activity trace: Quirky isn’t collecting')
    const said = chat.frames().filter(({ module }) => module === 'trajectory')
    assert.ok(said.length > 0, 'the module was on')
    assert.deepEqual([...new Set(said.map(({ name }) => name))], ['collection'])
    assert.ok(said.every(({ params }) => JSON.stringify(params) === '{}'))
    assert.equal(existsSync(directory), false, 'Observe made no file')
    assert.equal(chat.storedEvents().length, 2, 'only the run summary reports')
  } finally {
    await chat.close()
    service.stop()
  }
}

/** The shipped extension, the host's own Observe, and a person who changes their mind twice. */
export async function checkObservedChat(host, command, directory) {
  const service = await startObserve(host, directory)
  const chat = await openObservedChat(host, () => service, {
    command,
    reply: ({ body }) => {
      const said = JSON.stringify(body.messages.at(-1))
      const failing = /observed (\w+)/.exec(said)
      return failing && !said.includes('tool_result')
        ? { toolCalls: [bash(`echo ${failing[1]} ${MARKER}; exit 3`)] }
        : { text: MARKER }
    }
  })
  const person = personOf(service, chat.record().provider)
  /** The events of `collection` once it has `count` calls and the end of the last one's turn. */
  const collected = (collection, count) =>
    eventually(`${count} settled calls in Observe`, async () => {
      const events = await person.events(collection)
      const ended = events.filter(isEnd('tool'))
      const { turn } = ended.at(-1)?.scope ?? {}
      const over = events.some(({ type, scope }) => type === 'settlement' && scope.turn === turn)
      return ended.length === count && over && events
    })
  try {
    await chat.start()
    await chat.send('observed never')
    const [first] = (await person.enable()).collections
    // A running chat asks again as a message starts, and is observed from the next request on.
    await chat.send('hello')
    await chat.send('observed one')
    const kept = await collected(first.id, 1)
    assert.ok(kept.some(({ type, agent: name }) => type === 'launch' && name === 'pi-bolt'))
    const graph = projectTrajectory(kept)
    assert.deepEqual(endings(graph, 'tool'), ['failure'])

    await person.stop()
    await chat.send('observed never')
    assert.deepEqual(await person.events(first.id), kept, 'nothing was added after the stop')
    const refused = await eventually('the notice', () => chat.agentData(TRACE_STATUS))
    assert.equal(refused.head, 'Activity trace: Quirky isn’t collecting')

    const [second] = (await person.enable()).collections
    await chat.send('hello')
    await chat.send('observed two')
    await collected(second.id, 1)
    await chat.stop()
    await chat.start()
    await chat.send('observed three')
    const later = await collected(second.id, 2)
    assert.equal(projectTrajectory(later).attempts.length, 1, 'a resumed chat goes on')
    const known = new Set(kept.flatMap(({ id, span, scope }) => [id, span, scope.session]))
    assert.ok(
      later.every(
        ({ id, span, scope }) => ![id, span, scope.session].some((name) => known.has(name))
      )
    )

    await person.erase()
    assert.deepEqual(await person.events(), [])
    const text = JSON.stringify([kept, later])
    for (const secret of [MARKER, chat.project, chat.environment.HOME, chat.sessionId]) {
      assert.ok(!text.includes(secret), `Observe holds "${secret}"`)
    }
  } finally {
    await chat.close()
    service.stop()
  }
}
