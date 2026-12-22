/**
 * quirkyd's launch PATH can miss CLIs installed by the login shell's rc files (claude, opencode,
 * gemini), so its agent detection must hydrate PATH from `$SHELL -ilc` like any packaged build.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const hydration = vi.hoisted(() => ({
  hydrateShellPath: vi.fn(async () => ({ ok: true as const, segments: ['/home/u/.local/bin'] })),
  mergePathSegments: vi.fn(() => [])
}))
vi.mock('../startup/hydrate-shell-path', () => hydration)

import { getAppEnvironment } from '../../shared/app-environment'
import { hydrateShellPathForAgentDetection } from '../ipc/agent-detection-shell-path'
import { installQuirkydHostAdapters } from './quirkyd-host-adapters'

describe('quirkyd PATH hydration', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('reports itself packaged, which is what gates the login-shell probe', () => {
    installQuirkydHostAdapters()
    expect(getAppEnvironment().isPackaged()).toBe(true)
  })

  it('hydrates PATH for agent detection', async () => {
    await hydrateShellPathForAgentDetection()
    expect(hydration.hydrateShellPath).toHaveBeenCalledTimes(1)
    expect(hydration.mergePathSegments).toHaveBeenCalledWith(['/home/u/.local/bin'])
  })
})
