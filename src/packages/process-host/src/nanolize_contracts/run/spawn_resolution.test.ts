import { expect, test } from 'vitest'
import { WindowsCmdLineBreakError } from '../../run-process'
import { resolveSpawn } from '../../spawn-resolution'

test('resolves a Windows executable directly with empty argv and three pipes by default', () => {
  const resolved = resolveSpawn({ program: 'agent.exe' }, 'win32')

  expect(resolved).toEqual({
    file: 'agent.exe',
    args: [],
    options: { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, shell: false }
  })
})

test('preserves a POSIX caller’s launch settings and treats a batch filename literally', () => {
  const resolved = resolveSpawn(
    {
      program: 'agent.BAT',
      args: ['two words', '', 'one\ntwo'],
      cwd: 'working dir',
      env: { MODE: 'test' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      serialization: 'advanced',
      detached: false
    },
    'linux'
  )

  expect(resolved).toEqual({
    file: 'agent.BAT',
    args: ['two words', '', 'one\ntwo'],
    options: {
      cwd: 'working dir',
      env: { MODE: 'test' },
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      serialization: 'advanced',
      detached: false,
      windowsHide: true,
      shell: false
    }
  })
})

test('detaches a barrier-managed child on POSIX and preserves the Windows setting', () => {
  const spec = { program: 'agent.exe', detached: false, terminationBarrier: true }

  expect(resolveSpawn(spec, 'linux').options.detached).toBe(true)
  expect(resolveSpawn(spec, 'win32').options.detached).toBe(false)
})

test('builds one verbatim batch command line through the supplied ComSpec', () => {
  const options = { env: { ComSpec: 'custom-cmd.exe' }, windowsVerbatimArguments: false }
  const resolved = resolveSpawn(
    {
      ...options,
      program: String.raw`tools dir\agent.CmD`,
      args: ['', 'two words', 'a"b', '100%', 'tail\\']
    },
    'win32'
  )

  expect(resolved).toEqual({
    file: 'custom-cmd.exe',
    args: [
      String.raw`/d /v:off /s /c ""tools dir\agent.CmD" "" "two words" "a""b" "100"^%"" "tail\\""`
    ],
    options: {
      env: { ComSpec: 'custom-cmd.exe' },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: true,
      shell: false
    }
  })
  expect(resolveSpawn({ ...options, program: 'agent.BAT' }, 'win32').args).toEqual([
    '/d /v:off /s /c ""agent.BAT""'
  ])
})

test.each([
  { program: 'agent.cmd', args: ['line\nbreak'] },
  { program: 'agent.bat', args: ['line\rbreak'] },
  { program: 'line\nbreak.cmd', args: [] }
])('rejects line breaks in batch filenames and arguments (%j)', (spec) => {
  expect.assertions(3)
  try {
    resolveSpawn({ ...spec, env: { ComSpec: 'custom-cmd.exe' } }, 'win32')
  } catch (error) {
    expect(error).toBeInstanceOf(WindowsCmdLineBreakError)
    expect(error).toHaveProperty('name', 'WindowsCmdLineBreakError')
    expect(error).toHaveProperty(
      'message',
      'cmd.exe cannot receive an argument containing a line break'
    )
  }
})
