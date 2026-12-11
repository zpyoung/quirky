import { expect, test } from 'vitest'
import { WindowsCmdLineBreakError as ProcessWindowsCmdLineBreakError } from '../../run-process'
import {
  WindowsCmdLineBreakError,
  buildWindowsCmdShimCommandLine,
  isCmdInterpretedProgram,
  quoteWindowsCmdArgument,
  validateWindowsCmdArguments
} from '../../windows-command-line'

test.each([
  ['empty argument', '', '""'],
  ['shell punctuation and a quote', 'a"b^&|<>!()', '"a""b^&|<>!()"'],
  ['percent pair', '%BIN%', '""^%"BIN"^%""'],
  ['single percent', '100%', '"100"^%""'],
  ['backslash before a percent', 'C:\\%BIN%\\x', '"C:\\\\"^%"BIN"^%"\\x"'],
  ['two backslashes before a percent', 'a\\\\%b', '"a\\\\\\\\"^%"b"']
])('quotes %s for a cmd.exe argument', (description, value, expected) => {
  expect(quoteWindowsCmdArgument(value), description).toBe(expected)
})

test('builds the complete shim line for a path and arguments with cmd punctuation', () => {
  const line = buildWindowsCmdShimCommandLine('C:\\Program Files\\%BIN%\\tool.cmd', [
    '',
    'x"y&z%F%',
    'a!b',
    'C:\\out\\'
  ])
  expect(line).toBe(
    '/d /v:off /s /c ""C:\\Program Files\\\\"^%"BIN"^%"\\tool.cmd" "" "x""y&z"^%"F"^%"" "a!b" "C:\\out\\\\""'
  )
})

test('validates both the shim path and every argument before returning a command line', () => {
  expect(() => buildWindowsCmdShimCommandLine('bad\rpath.cmd', [])).toThrow(
    ProcessWindowsCmdLineBreakError
  )
  expect(() => buildWindowsCmdShimCommandLine('tool.cmd', ['valid', 'bad\narg'])).toThrow(
    ProcessWindowsCmdLineBreakError
  )
  expect(buildWindowsCmdShimCommandLine('tool.cmd', [])).toBe('/d /v:off /s /c ""tool.cmd""')
})

test('rejects CR and LF while accepting an empty list and other whitespace', () => {
  expect(validateWindowsCmdArguments([])).toBeUndefined()
  expect(() => validateWindowsCmdArguments(['\r'])).toThrow(WindowsCmdLineBreakError)
  expect(() => validateWindowsCmdArguments(['', 'one\ntwo'])).toThrow(WindowsCmdLineBreakError)
  expect(
    validateWindowsCmdArguments(['', 'two words', 'a\tb', 'a\u2028b', '%BIN%'])
  ).toBeUndefined()
})

test('exposes the line break error type and its diagnostic', () => {
  const error = new WindowsCmdLineBreakError()
  const diagnostic = {
    name: 'WindowsCmdLineBreakError',
    message: 'cmd.exe cannot receive an argument containing a line break'
  }
  expect(error).toBeInstanceOf(Error)
  expect(error).toMatchObject(diagnostic)
  expect(() => validateWindowsCmdArguments(['one\r\ntwo'])).toThrow(
    expect.objectContaining(diagnostic)
  )
})

test.each([
  ['.cMd', true],
  ['C:\\Program Files\\tool.BaT', true],
  ['', false],
  ['toolcmd', false],
  ['tool.cmd.exe', false],
  ['tool.bat ', false],
  ['C:\\tools.cmd\\tool', false]
])('checks whether "%s" has a final cmd.exe script extension', (program, expected) => {
  expect(isCmdInterpretedProgram(program)).toBe(expected)
})
