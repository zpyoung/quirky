import { expect, test } from 'vitest'
import { WINDOWS_ARGUMENT_CORPUS } from '../../__fixtures__/windows-argument-corpus'
import { parseWindowsCommandLine, quoteWindowsArgument } from '../../windows-command-line'

test.each([
  ['plain text', 'tool', '"tool"'],
  ['empty argument', '', '""'],
  ['whitespace', 'two\twords here', '"two\twords here"'],
  ['percent text', '%TEMP%', '"%TEMP%"'],
  ['line breaks', 'before\r\nafter', '"before\r\nafter"'],
  ['consecutive quotes', '""', '""""""'],
  ['backslashes before a quote', 'a\\\\"b', '"a\\\\\\\\""b"'],
  ['internal and trailing backslashes', 'C:\\dir\\', '"C:\\dir\\\\"']
])('quotes %s for a Windows argument', (description, value, expected) => {
  expect(quoteWindowsArgument(value), description).toBe(expected)
})

test.each([
  ['an empty line', '', []],
  ['separators only', ' \t \t', []],
  ['empty and quoted arguments', ' \ttool\t""\t"two words"  "" ', ['tool', '', 'two words', '']],
  ['quotes within a token', 'pre"two\twords"post last', ['pretwo\twordspost', 'last']],
  ['a doubled quote inside quotes', '"say ""hi""" "雪 café"', ['say "hi"', '雪 café']],
  ['an escaped quote outside quotes', 'a\\"b last', ['a"b', 'last']],
  ['an odd backslash run before a quote', '"a\\\\\\"b" last', ['a\\"b', 'last']],
  ['an even backslash run before a quote', '"a\\\\" last', ['a\\', 'last']],
  ['backslashes away from quotes', 'a\\b tail\\', ['a\\b', 'tail\\']]
])('parses %s', (description, line, expected) => {
  expect(parseWindowsCommandLine(line), description).toEqual(expected)
})

test('an unfinished quote extends to the end of its own command line', () => {
  expect(parseWindowsCommandLine('head "unfinished value')).toEqual(['head', 'unfinished value'])
  expect(parseWindowsCommandLine('first second')).toEqual(['first', 'second'])
})

test('quotes and parses the combined punctuation case from the Windows argument corpus', () => {
  const combined = WINDOWS_ARGUMENT_CORPUS.filter(({ name }) => name === 'combined')
  const line = combined.map(({ value }) => quoteWindowsArgument(value)).join(' ')
  expect(line).toBe('"x""y&z%F%"')
  expect(parseWindowsCommandLine(line)).toEqual(['x"y&z%F%'])
})
