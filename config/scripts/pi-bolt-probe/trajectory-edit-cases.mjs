import assert from 'node:assert/strict'
import { agent, assertSanitized, bash, isEnd, MARKER, race } from './trajectory-chat.mjs'

const edit = (file, oldText, newText) => ({
  name: 'edit',
  input: { path: file, edits: [{ oldText, newText }] }
})
const read = (file) => ({ name: 'read', input: { path: file } })
const write = (file) => ({ name: 'write', input: { path: file, content: MARKER } })

/** What a call changed and what it repeats: claimed where Pi proves it, and unknown elsewhere. */
export const editAndRepeatCases = [
  {
    title: 'names the files Pi’s own tools changed, and no other change',
    files: { [`${MARKER}.txt`]: 'one\ntwo\nthree\n' },
    replies: [
      { toolCalls: [edit(`${MARKER}.txt`, 'two', '-- 2\n++ 2')] },
      { toolCalls: [edit(`./src/../${MARKER}.txt`, 'three\n', '')] },
      { toolCalls: [write(`src/${MARKER}.txt`), write(`${MARKER}.txt`)] },
      { toolCalls: [edit(`${MARKER}.txt`, 'not there', 'at all'), bash(`rm ${MARKER}.txt`)] },
      { text: MARKER }
    ],
    async run(chat) {
      await chat.start()
      await chat.send('work')
      await chat.settled(1)
      const events = await chat.events()
      const edits = events.filter(({ type }) => type === 'edit')
      const hidden = { unknown: 'not_reported' }
      assert.deepEqual(
        edits.map(({ change, addedLines, removedLines }) => [change, addedLines, removedLines]),
        [
          ['modified', 2, 1],
          ['modified', 0, 1],
          [{ unknown: 'new_or_modified' }, hidden, hidden],
          [{ unknown: 'new_or_modified' }, hidden, hidden]
        ]
      )
      const [first, again, other, replaced] = edits.map(({ file }) => file)
      assert.deepEqual([again, replaced], [first, first], 'one file has one print')
      assert.notEqual(other, first)
      const calls = new Set(events.filter(isEnd('tool')).map(({ span }) => span))
      assert.ok(edits.every(({ parentSpan }) => calls.has(parentSpan)))
      await assertSanitized(chat)
    }
  },
  {
    title: 'links a call to the failed one it repeats only when no other call explains it',
    replies: [
      { toolCalls: [bash('exit 3')] },
      { toolCalls: [bash('exit 3'), bash('exit 3')] },
      { toolCalls: [bash('true')] },
      { toolCalls: [bash('exit 3')] },
      { toolCalls: [bash('true')] },
      { text: MARKER },
      { toolCalls: [bash('exit 3')] },
      { toolCalls: [agent('beside', 'completed'), read('missing')] },
      { toolCalls: [read('missing')] },
      { text: MARKER }
    ],
    async run(chat) {
      await chat.start()
      await chat.send('work')
      await chat.send('work')
      await chat.settled(2)
      const starts = (await chat.events()).filter(
        ({ type, phase }) => type === 'tool' && phase === 'started'
      )
      const [failed, repeated, beside, , later, passedBefore, nextTurn, , , afterSibling] = starts
      assert.equal(repeated.retryOf, failed.call)
      assert.deepEqual(
        [failed, passedBefore, nextTurn].map(({ retryOf }) => retryOf),
        [null, null, null]
      )
      const unproven = { unknown: 'repeat_not_proven' }
      assert.deepEqual(
        [beside, later, afterSibling].map(({ retryOf }) => retryOf),
        [unproven, unproven, unproven]
      )
      await assertSanitized(chat)
    }
  },
  {
    title: 'proves no repeat after one of two equal calls side by side failed, first or last',
    replies: ['first', 'last'].flatMap((fails) => [
      { toolCalls: [race(fails), race(fails)] },
      { toolCalls: [race(fails)] },
      { toolCalls: [race(fails)] },
      { text: MARKER }
    ]),
    async run(chat) {
      await chat.start()
      for (const [index, order] of [
        ['failure', 'success'],
        ['success', 'failure']
      ].entries()) {
        await chat.send('work')
        await chat.settled(index + 1)
        const calls = (await chat.events()).filter(({ type }) => type === 'tool').slice(index * 8)
        assert.deepEqual(
          calls.filter(isEnd('tool')).map(({ outcome }) => outcome),
          [...order, 'success', 'success']
        )
        assert.deepEqual(
          calls.filter(({ phase }) => phase === 'started').map(({ retryOf }) => retryOf),
          [null, null, { unknown: 'repeat_not_proven' }, null],
          `the failed call ended ${order[0] === 'failure' ? 'first' : 'last'}`
        )
      }
      await assertSanitized(chat)
    }
  }
]
