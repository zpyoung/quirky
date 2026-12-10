// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  SkillFreshnessInstallation,
  SkillFreshnessInventory,
  SkillUpdateRun
} from '../../../../shared/skill-freshness'
import { SkillFreshnessNudge } from './SkillFreshnessNudge'

const mocks = vi.hoisted(() => ({
  dismissed: [] as string[],
  updateSettings: vi.fn(),
  toastInfo: vi.fn(),
  toastDismiss: vi.fn(),
  requestDialog: vi.fn(),
  settingsLoaded: true,
  canUseLocalSkillFreshness: true,
  freshnessEnabled: true,
  inventory: null as SkillFreshnessInventory | null,
  run: { state: 'idle' } as SkillUpdateRun,
  startRun: vi.fn(),
  error: null as string | null
}))

function placement(
  overrides: Partial<SkillFreshnessInstallation> = {}
): SkillFreshnessInstallation {
  return {
    id: 'quirky-cli',
    name: 'quirky-cli',
    rootId: 'home-agents',
    providers: ['agent-skills'],
    sourceKind: 'home',
    sourceLabel: 'Agent skills home',
    unresolvedPath: '/home/.agents/skills/quirky-cli',
    resolvedPath: '/home/.agents/skills/quirky-cli',
    physicalIdentity: 'physical-quirky-cli',
    topology: 'canonical-copy',
    status: 'outdated',
    currentPackageDigest: 'current',
    lockSource: 'zpyoung/quirky',
    errorCategory: null,
    ...overrides
  }
}

function eligibleInventory(): SkillFreshnessInventory {
  return {
    schemaVersion: 1,
    installations: [placement()],
    eligibleUpdateNames: ['quirky-cli'],
    scanIssues: [],
    scannedAt: 1
  }
}

vi.mock('@/hooks/useSkillFreshness', () => ({
  useSkillFreshness: (enabled = true) => {
    mocks.freshnessEnabled = enabled
    return {
      inventory: mocks.inventory,
      loading: false,
      error: mocks.error,
      refresh: vi.fn()
    }
  }
}))

vi.mock('@/hooks/useActiveProjectSkillRuntime', () => ({
  useActiveProjectSkillRuntime: () => ({
    canUseLocalSkillFreshness: mocks.canUseLocalSkillFreshness
  })
}))

vi.mock('sonner', () => ({
  toast: { info: mocks.toastInfo, dismiss: mocks.toastDismiss }
}))

vi.mock('./skill-update-run-store', () => ({
  useSkillUpdateRun: () => mocks.run,
  startSkillUpdateRun: mocks.startRun
}))

vi.mock('./skill-freshness-update-dialog', () => ({
  requestSkillFreshnessUpdateDialog: mocks.requestDialog
}))

vi.mock('@/store', () => {
  const state = () => ({
    settings: mocks.settingsLoaded ? { dismissedSkillFreshnessNudges: mocks.dismissed } : null,
    updateSettings: mocks.updateSettings
  })
  const useAppStore = (selector: (value: ReturnType<typeof state>) => unknown) => selector(state())
  useAppStore.getState = state
  return { useAppStore }
})

let root: Root | null = null
let container: HTMLDivElement | null = null

async function renderNudge(): Promise<void> {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  await act(async () => {
    root?.render(<SkillFreshnessNudge />)
  })
}

async function rerenderNudge(): Promise<void> {
  await act(async () => {
    root?.render(<SkillFreshnessNudge />)
  })
}

const DISMISSAL_KEY = ['physical-quirky-cli', 'quirky-cli', 'current'].join('\0')

describe('SkillFreshnessNudge', () => {
  beforeEach(() => {
    mocks.dismissed = []
    mocks.settingsLoaded = true
    mocks.canUseLocalSkillFreshness = true
    mocks.freshnessEnabled = true
    mocks.inventory = eligibleInventory()
    mocks.error = null
    mocks.run = { state: 'idle' }
    mocks.startRun.mockReset()
    mocks.updateSettings.mockReset()
    mocks.updateSettings.mockResolvedValue(undefined)
    mocks.toastInfo.mockReset()
    mocks.toastInfo.mockReturnValue('freshness-toast')
    mocks.toastDismiss.mockReset()
    mocks.requestDialog.mockReset()
  })

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount())
    }
    root = null
    container?.remove()
    container = null
  })

  it('lingers without an auto-close timer or auto-close dismissal write', async () => {
    await renderNudge()

    expect(mocks.toastInfo).toHaveBeenCalledTimes(1)
    const options = mocks.toastInfo.mock.calls[0]?.[1]
    expect(options.duration).toBe(Number.POSITIVE_INFINITY)
    expect(options.onAutoClose).toBeUndefined()
    expect(mocks.updateSettings).not.toHaveBeenCalled()
  })

  it('updates an unedited shipped copy silently and raises no nudge', async () => {
    mocks.inventory = {
      ...eligibleInventory(),
      installations: [placement({ releasedCopy: true })]
    }
    await renderNudge()

    expect(mocks.startRun).toHaveBeenCalledWith(['quirky-cli'], {
      expectedStates: { 'quirky-cli': expect.any(String) }
    })
    expect(mocks.toastInfo).not.toHaveBeenCalled()
  })

  it('hands a silently attempted skill to the nudge when its state is unchanged', async () => {
    mocks.inventory = {
      ...eligibleInventory(),
      installations: [placement({ releasedCopy: true })]
    }
    await renderNudge()
    mocks.run = {
      state: 'error',
      names: ['quirky-cli'],
      finishedAt: 1,
      output: '',
      message: 'failed',
      failedNames: ['quirky-cli']
    }
    await rerenderNudge()

    expect(mocks.startRun).toHaveBeenCalledTimes(1)
    expect(mocks.toastInfo).toHaveBeenCalledTimes(1)
  })

  it('still asks about a copy that is not a shipped release', async () => {
    await renderNudge()

    expect(mocks.startRun).not.toHaveBeenCalled()
    expect(mocks.toastInfo).toHaveBeenCalledTimes(1)
  })

  it('counts only Quirky-owned outdated skills', async () => {
    mocks.inventory = {
      schemaVersion: 1,
      installations: [
        placement(),
        placement({
          id: 'computer-use',
          name: 'computer-use',
          physicalIdentity: 'physical-computer-use',
          lockSource: 'acme/agent-skills'
        }),
        placement({
          id: 'orchestration',
          name: 'orchestration',
          physicalIdentity: 'physical-orchestration',
          lockSource: null
        })
      ],
      eligibleUpdateNames: ['computer-use', 'quirky-cli', 'orchestration'],
      scanIssues: [],
      scannedAt: 1
    }
    await renderNudge()

    expect(mocks.toastInfo).toHaveBeenCalledTimes(1)
    expect(mocks.toastInfo.mock.calls[0]?.[0]).toBe('An installed Quirky skill is out of date')
    expect(mocks.toastInfo.mock.calls[0]?.[1].description).toContain('Update quirky-cli so')
  })

  it('raises no nudge when every outdated copy came from somewhere else', async () => {
    mocks.inventory = {
      ...eligibleInventory(),
      installations: [placement({ lockSource: 'acme/agent-skills' })]
    }
    await renderNudge()

    expect(mocks.toastInfo).not.toHaveBeenCalled()
  })

  it('opens the update dialog on action click without persisting a dismissal', async () => {
    await renderNudge()

    const options = mocks.toastInfo.mock.calls[0]?.[1]
    options.action.onClick()
    options.onDismiss()

    expect(mocks.requestDialog).toHaveBeenCalledTimes(1)
    expect(mocks.updateSettings).not.toHaveBeenCalled()
  })

  it('retracts a resolved nudge without recording a dismissal', async () => {
    await renderNudge()
    const options = mocks.toastInfo.mock.calls[0]?.[1]

    mocks.inventory = {
      schemaVersion: 1,
      installations: [placement({ status: 'current' })],
      eligibleUpdateNames: [],
      scanIssues: [],
      scannedAt: 2
    }
    await rerenderNudge()
    // Sonner invokes onDismiss for programmatic dismissals on its next render.
    options.onDismiss()

    expect(mocks.toastDismiss).toHaveBeenCalledWith('freshness-toast')
    expect(mocks.updateSettings).not.toHaveBeenCalled()
  })

  it('retracts a stale nudge when re-inventory fails', async () => {
    await renderNudge()
    const options = mocks.toastInfo.mock.calls[0]?.[1]

    mocks.inventory = null
    mocks.error = 'scan failed'
    await rerenderNudge()
    options.onDismiss()

    expect(mocks.toastDismiss).toHaveBeenCalledWith('freshness-toast')
    expect(mocks.updateSettings).not.toHaveBeenCalled()
  })

  it('retracts an active local nudge when runtime freshness becomes unavailable', async () => {
    await renderNudge()
    const options = mocks.toastInfo.mock.calls[0]?.[1]

    mocks.canUseLocalSkillFreshness = false
    await rerenderNudge()
    options.onDismiss()

    expect(mocks.freshnessEnabled).toBe(false)
    expect(mocks.toastDismiss).toHaveBeenCalledWith('freshness-toast')
    expect(mocks.updateSettings).not.toHaveBeenCalled()
  })

  it('persists the exact placement/revision key once on explicit dismissal', async () => {
    await renderNudge()

    const options = mocks.toastInfo.mock.calls[0]?.[1]
    options.onDismiss()
    options.onDismiss()

    expect(mocks.updateSettings).toHaveBeenCalledTimes(1)
    expect(mocks.updateSettings).toHaveBeenCalledWith({
      dismissedSkillFreshnessNudges: [DISMISSAL_KEY]
    })
  })

  it('does not repeat the same nudge within a session', async () => {
    await renderNudge()
    // A fresh inventory object with identical content re-runs the effect.
    mocks.inventory = eligibleInventory()
    await rerenderNudge()

    expect(mocks.toastInfo).toHaveBeenCalledTimes(1)
  })

  it('does not repeat a nudge for an already dismissed exact tuple', async () => {
    mocks.dismissed = [DISMISSAL_KEY]

    await renderNudge()

    expect(mocks.toastInfo).not.toHaveBeenCalled()
  })

  it('does not nudge for a poisoned name with no eligible update', async () => {
    mocks.inventory = {
      schemaVersion: 1,
      installations: [placement(), placement({ id: 'repo-copy', topology: 'repo-scope' })],
      eligibleUpdateNames: [],
      scanIssues: [],
      scannedAt: 1
    }

    await renderNudge()

    expect(mocks.toastInfo).not.toHaveBeenCalled()
  })

  it('keeps a project copy out of the dismissal key it persists', async () => {
    // Why: the global update never reaches a project copy, so its identity must not enter
    // the dismissal tuple — re-checking out that repo mints a new inode, which would
    // re-raise a nudge the user already dismissed for the same global revision.
    mocks.inventory = {
      schemaVersion: 1,
      installations: [
        placement(),
        placement({
          id: 'repo-copy',
          topology: 'repo-scope',
          sourceKind: 'repo',
          unresolvedPath: '/home/projects/work/.agents/skills/quirky-cli',
          resolvedPath: '/home/projects/work/.agents/skills/quirky-cli',
          physicalIdentity: 'physical-repo-quirky-cli'
        })
      ],
      eligibleUpdateNames: ['quirky-cli'],
      scanIssues: [],
      scannedAt: 1
    }

    await renderNudge()
    mocks.toastInfo.mock.calls[0]?.[1].onDismiss()

    expect(mocks.updateSettings).toHaveBeenCalledWith({
      dismissedSkillFreshnessNudges: [DISMISSAL_KEY]
    })
  })

  it('stays dismissed when only a project copy changed identity', async () => {
    mocks.dismissed = [DISMISSAL_KEY]
    mocks.inventory = {
      schemaVersion: 1,
      installations: [
        placement(),
        placement({
          id: 'repo-copy',
          topology: 'repo-scope',
          sourceKind: 'repo',
          physicalIdentity: 'physical-repo-quirky-cli-after-checkout'
        })
      ],
      eligibleUpdateNames: ['quirky-cli'],
      scanIssues: [],
      scannedAt: 2
    }

    await renderNudge()

    expect(mocks.toastInfo).not.toHaveBeenCalled()
  })

  it('waits for persisted settings before deciding whether to nudge', async () => {
    mocks.settingsLoaded = false

    await renderNudge()

    expect(mocks.toastInfo).not.toHaveBeenCalled()
  })
})
