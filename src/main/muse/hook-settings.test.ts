import { afterEach, describe, expect, it, vi } from 'vitest'
import { wrapPosixHookCommand } from '../agent-hooks/posix-hook-command'
import { getMuseManagedCommand, getMuseRemoteManagedCommand } from './hook-settings'

afterEach(() => vi.restoreAllMocks())

describe('Muse hook commands', () => {
  it.each(['darwin', 'linux'] as const)('keeps local %s commands POSIX', (platform) => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue(platform)
    const path = '/home/alice smith/.quirky/agent-hooks/muse-hook.sh'
    expect(getMuseManagedCommand(path)).toBe(wrapPosixHookCommand(path))
  })

  it('keeps SSH commands POSIX', () => {
    const path = '/home/alice smith/.quirky/agent-hooks/muse-hook.sh'
    expect(getMuseRemoteManagedCommand(path)).toBe(wrapPosixHookCommand(path))
  })
})
