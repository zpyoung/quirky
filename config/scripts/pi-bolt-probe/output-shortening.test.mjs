import { expect, it } from 'vitest'
import {
  piOutputs,
  shortenedOutputs,
  shortenedText
} from '../../../plugins/pi-bolt/src/extension/output-shortening'

const OLD = 'const first = 1\n'.repeat(200)
const NEW = 'const second = 2\n'.repeat(200)
const TOO_LONG =
  "[Line 1 is 58.6KB, exceeds 50.0KB limit. Use bash: sed -n '1p' src/a.ts | head -c 51200]"
const LOG = 'compiled one more module\n'.repeat(400)

/** The messages Pi keeps for `[tool, arguments, text, isError]` calls, named by their place. */
const conversation = (...calls) =>
  calls.flatMap(([name, input, text, isError = false], at) => [
    { role: 'assistant', content: [{ type: 'toolCall', id: `${at}`, name, arguments: input }] },
    {
      role: 'toolResult',
      toolCallId: `${at}`,
      toolName: name,
      content: [{ type: 'text', text }],
      isError
    }
  ])
const read = (text, input = {}, isError) => ['read', { path: 'src/a.ts', ...input }, text, isError]
const shortened = (...calls) =>
  shortenedOutputs(piOutputs(conversation(...calls), '/work')).map(({ toolCallId, reason }) => [
    toolCallId,
    reason
  ])

it.each([
  ['a newer read replaces an older one', [read(OLD), read(NEW)], [['0', 'superseded']]],
  [
    'the same text a second time only points at the first',
    [read(OLD), read(OLD)],
    [['1', 'repeated']]
  ],
  [
    'a file is the same however its path is written',
    [read(OLD, { path: '/work/src/a.ts' }), read(NEW, { path: './src/a.ts' })],
    [['0', 'superseded']]
  ],
  ['another file replaces nothing', [read(OLD), read(NEW, { path: 'src/b.ts' })], []],
  ['a failed read replaces nothing', [read(OLD), read(NEW, {}, true)], []],
  [
    'a read of some lines doesn’t replace the whole file',
    [read(OLD), read(NEW, { offset: 10, limit: 200 })],
    []
  ],
  [
    'the whole file replaces a read of some lines',
    [read(OLD, { offset: 10, limit: 200 }), read(NEW)],
    [['0', 'superseded']]
  ],
  [
    'the start of a long file doesn’t',
    [read(OLD, { offset: 900, limit: 200 }), read(`${NEW}\n[Showing lines 1-200 of 2000.]`)],
    []
  ],
  [
    'an answer that only says a line is too long replaces nothing',
    [
      read(OLD, { offset: 2, limit: 150 }),
      read(OLD, { offset: 900 }),
      read(TOO_LONG, { offset: 900 }),
      read(TOO_LONG)
    ],
    []
  ],
  [
    'nor does the same read when Pi cut it shorter',
    [
      read(`${OLD}\n[Showing lines 1-200 of 900.]`),
      read(`${NEW.slice(0, 1700)}\n\n[Showing lines 1-100 of 900.]`)
    ],
    []
  ],
  ['a text that came back is whole again', [read(OLD), read(NEW), read(OLD)], [['1', 'superseded']]]
])('%s', (_case, calls, expected) => {
  expect(shortened(...calls)).toEqual(expected)
})

it('leaves alone what isn’t a log of Pi’s own shell', () => {
  expect(
    shortened(
      ['bash', { command: 'npm test' }, LOG],
      ['bash', { command: 'cat notes.txt' }, LOG],
      ['mcp_build', { command: 'npm test' }, LOG],
      ['bash', { command: 'npm test' }, 'all good']
    )
  ).toEqual([['0', 'log']])
})

it('leaves alone what Quirky couldn’t give back', () => {
  const command = { command: 'npm test' }
  expect(
    shortened(['bash', command, LOG.repeat(40)], ['bash', command, `${LOG}${'x'.repeat(9000)}`])
  ).toEqual([])
})

it('names the outcome and the reference, and gives nothing when little would be saved', () => {
  const name = { operation: '0123456789abcdef', revision: 'a'.repeat(64) }
  const [log] = shortenedOutputs(
    piOutputs(
      conversation(['bash', { command: 'npm test' }, `${LOG}\n\nCommand exited with code 7`, true]),
      '/work'
    )
  )
  const text = shortenedText(log, name)
  expect(text).toContain('failed with exit code 7')
  expect(text).toContain(name.operation)
  expect(text.endsWith('Command exited with code 7')).toBe(true)
  const allErrors = 'src/a.ts:1: error: no such name\n'.repeat(150)
  expect(shortenedText({ ...log, text: allErrors }, name)).toBeNull()
})

it('never says a build succeeded when its command can hide that it failed', () => {
  const errors = 'src/a.ts(3,5): error TS2322: wrong type\n'.repeat(60)
  const outputs = piOutputs(
    conversation(
      ['bash', { command: 'npx tsc --noEmit | tail -n 700' }, LOG + errors + LOG],
      ['bash', { command: 'npx tsc --noEmit' }, LOG]
    ),
    '/work'
  )
  const [hidden, passed] = shortenedOutputs(outputs).map((output) =>
    shortenedText(output, { operation: '0123456789abcdef', revision: 'a'.repeat(64) })
  )
  expect(hidden).not.toContain('succeeded')
  expect(hidden).toContain('can hide a step that failed')
  expect(hidden.split('error TS2322')).toHaveLength(61)
  expect(passed).toContain('the command succeeded')
})
