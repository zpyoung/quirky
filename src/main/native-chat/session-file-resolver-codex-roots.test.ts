import { beforeEach, describe, expect, it, vi } from 'vitest'

const MANAGED_HOME = '/tmp/quirky-user-data/codex-runtime-home/home'

// Why: only the path-only variant may run on the resolve poll — the getter
// mkdirSyncs the runtime home, which is launch-time work and blocks the main
// thread on every tick.
vi.mock('../codex/codex-home-paths', () => ({
  getQuirkyManagedCodexHomePath: vi.fn(() => MANAGED_HOME),
  resolveQuirkyManagedCodexHomePath: vi.fn(() => MANAGED_HOME)
}))

const scanned = vi.hoisted(() => ({ dirs: [] as string[] }))
vi.mock('../ai-vault/session-scanner-discovery', () => ({
  walkSessionFiles: async (dir: string) => {
    scanned.dirs.push(dir)
    return []
  }
}))

import { join } from 'node:path'
import { getQuirkyManagedCodexHomePath } from '../codex/codex-home-paths'
import {
  configureHostReadableTranscriptPathSources,
  resetHostReadableTranscriptPathSourcesForTests
} from './host-readable-transcript-path'
import { resolveSessionFilePath } from './session-file-resolver'

beforeEach(() => {
  resetHostReadableTranscriptPathSourcesForTests()
  vi.mocked(getQuirkyManagedCodexHomePath).mockClear()
  scanned.dirs = []
})

describe('codex sessions roots', () => {
  it('scans the managed home without materializing it', async () => {
    await resolveSessionFilePath('codex', 'sess-1')

    expect(scanned.dirs).toContain(join(MANAGED_HOME, 'sessions'))
    expect(vi.mocked(getQuirkyManagedCodexHomePath)).not.toHaveBeenCalled()
  })

  it('leaves per-account homes out when the caller names the roots', async () => {
    const getAdditionalCodexHomePaths = vi.fn(() => ['/home/u/acct/home'])
    configureHostReadableTranscriptPathSources({ getAdditionalCodexHomePaths })

    await resolveSessionFilePath('codex', 'sess-1', { codexSessionsDirs: ['/pinned/sessions'] })

    expect(scanned.dirs).toEqual(['/pinned/sessions'])
    expect(getAdditionalCodexHomePaths).not.toHaveBeenCalled()
  })

  it('still answers when the account homes cannot be listed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    configureHostReadableTranscriptPathSources({
      getAdditionalCodexHomePaths: () => {
        throw new Error('EACCES')
      }
    })

    await expect(resolveSessionFilePath('codex', 'sess-1')).resolves.toBe(null)
    expect(scanned.dirs).toContain(join(MANAGED_HOME, 'sessions'))
    warn.mockRestore()
  })
})
