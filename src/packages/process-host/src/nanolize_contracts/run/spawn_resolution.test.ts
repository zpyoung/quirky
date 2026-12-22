import { expect, test } from 'vitest'
import { resolveSpawn } from '../../spawn-resolution'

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
      shell: false
    }
  })
})

test('detaches a barrier-managed child', () => {
  const spec = { program: 'agent', detached: false, terminationBarrier: true }

  expect(resolveSpawn(spec, 'linux').options.detached).toBe(true)
  expect(resolveSpawn(spec, 'darwin').options.detached).toBe(true)
})
