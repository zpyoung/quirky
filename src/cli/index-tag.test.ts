import { describe, expect, it, vi } from 'vitest'

const {
  callMock,
  runtimeClientConstructorMock,
  serveQuirkyAppMock,
  getDefaultUserDataPathMock,
  addEnvironmentFromPairingCodeMock,
  listEnvironmentsMock,
  spawnMock
} = vi.hoisted(() => ({
  callMock: vi.fn(),
  runtimeClientConstructorMock: vi.fn(),
  serveQuirkyAppMock: vi.fn(),
  getDefaultUserDataPathMock: vi.fn(() => '/tmp/quirky-user-data'),
  addEnvironmentFromPairingCodeMock: vi.fn(),
  listEnvironmentsMock: vi.fn(),
  spawnMock: vi.fn()
}))

vi.mock('./runtime-client', async () => {
  const { createRuntimeClientModuleMock } = await import('./index-test-harness.js')
  return createRuntimeClientModuleMock({
    callMock,
    runtimeClientConstructorMock,
    serveQuirkyAppMock,
    getDefaultUserDataPathMock
  })
})

vi.mock('./runtime/environments', () => ({
  addEnvironmentFromPairingCode: addEnvironmentFromPairingCodeMock,
  listEnvironments: listEnvironmentsMock,
  removeEnvironment: vi.fn(),
  resolveEnvironment: vi.fn()
}))

vi.mock('child_process', async () => {
  const { createChildProcessModuleMock } = await import('./index-test-harness.js')
  return createChildProcessModuleMock(spawnMock)
})

import { main } from './index'
import { okFixture } from './test-fixtures'
import { useWorktreeAwarenessEnvironment } from './index-test-harness'

const URGENT = { name: 'Urgent', color: 'red', createdAt: 1 }

describe('tag CLI', () => {
  useWorktreeAwarenessEnvironment({
    callMock,
    serveQuirkyAppMock,
    getDefaultUserDataPathMock,
    addEnvironmentFromPairingCodeMock,
    listEnvironmentsMock,
    spawnMock
  })

  it('lists tags with their colors', async () => {
    callMock.mockResolvedValue(
      okFixture('list', { tags: [URGENT, { ...URGENT, name: 'x', color: null }] })
    )
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(['tag', 'list'], '/tmp/api')

    expect(callMock).toHaveBeenCalledWith('worktreeTag.list', undefined)
    expect(logSpy.mock.calls[0][0]).toBe('Urgent\tred\nx\tgrey')
  })

  it('creates a tag with a color', async () => {
    callMock.mockResolvedValue(okFixture('create', { tag: URGENT }))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(['tag', 'create', 'Urgent', '--color', 'red', '--json'], '/tmp/api')

    expect(callMock).toHaveBeenCalledWith('worktreeTag.create', { name: 'Urgent', color: 'red' })
  })

  it('reports creating an existing tag as success', async () => {
    const { RuntimeClientError } = await import('./runtime/types.js')
    callMock.mockImplementation(async (method: string) => {
      if (method === 'worktreeTag.create') {
        throw new RuntimeClientError('tag_exists', 'tag_exists')
      }
      return okFixture('list', { tags: [URGENT] })
    })
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const priorExitCode = process.exitCode

    await main(['tag', 'create', 'urgent'], '/tmp/api')

    expect(logSpy.mock.calls[0][0]).toBe('exists\tUrgent\tred')
    expect(process.exitCode).toBe(priorExitCode)
  })

  it.each([
    [['tag', 'color', 'urgent', 'blue'], 'blue'],
    [['tag', 'color', 'urgent', 'grey'], null]
  ])('maps %j to the update color', async (argv, color) => {
    callMock.mockResolvedValue(okFixture('update', { tag: URGENT }))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await main([...argv, '--json'], '/tmp/api')

    expect(callMock).toHaveBeenCalledWith('worktreeTag.update', { name: 'urgent', color })
  })

  it('rejects an unknown color before any request', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const priorExitCode = process.exitCode

    await main(['tag', 'color', 'urgent', 'mauve'], '/tmp/api')

    expect(callMock).not.toHaveBeenCalled()
    expect(vi.mocked(console.error).mock.calls.flat().join('\n')).toContain('Unknown color')
    process.exitCode = priorExitCode
  })

  it('deletes a tag', async () => {
    callMock.mockResolvedValue(okFixture('delete', { removedFrom: 3 }))
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    await main(['tag', 'delete', 'urgent'], '/tmp/api')

    expect(callMock).toHaveBeenCalledWith('worktreeTag.delete', { name: 'urgent' })
    expect(logSpy.mock.calls[0][0]).toBe('deleted\turgent\tremoved from 3')
  })

  it.each([['list'], ['create', 'urgent'], ['delete', 'urgent']])(
    'names the version gap when the host lacks tag RPCs: %j',
    async (...argv) => {
      const { RuntimeClientError } = await import('./runtime/types.js')
      callMock.mockRejectedValue(new RuntimeClientError('method_not_found', 'Unknown method'))
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      const priorExitCode = process.exitCode

      await main(['tag', ...argv.flat()], '/tmp/api')

      const printed = errSpy.mock.calls.flat().join('\n')
      expect(printed).toContain('Update Quirky on the execution host')
      expect(printed).not.toContain('Unknown method')
      process.exitCode = priorExitCode
    }
  )
})
