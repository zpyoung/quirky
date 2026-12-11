import { beforeEach, expect, it, vi } from 'vitest'
import type { QuirkyUninstallSimpleEntry } from '../../shared/uninstall/quirky-uninstall-types'
import { stopUninstallTerminalDaemon } from './quirky-uninstall-terminal-daemon'

const mocks = vi.hoisted(() => ({
  provider: {},
  retire: vi.fn(),
  releaseFence: vi.fn(),
  processState: vi.fn(),
  listJobs: vi.fn(),
  releaseJob: vi.fn()
}))
vi.mock('../daemon/daemon-provider-state', () => ({
  getDaemonProvider: () => mocks.provider,
  requestIdleDaemonRetirement: mocks.retire,
  releaseDaemonRetirementFence: mocks.releaseFence
}))
vi.mock('../daemon/daemon-provider-routing', () => ({
  getAllDaemonAdapters: () =>
    [101, 102].map((pid) => ({ getLastAuthenticatedDaemonIdentity: () => ({ pid }) }))
}))
vi.mock('../daemon/daemon-process-inspection', () => ({
  inspectProcessLiveness: mocks.processState
}))
vi.mock('../daemon/macos-retired-daemon-jobs', () => ({ listMacDaemonJobVersions: mocks.listJobs }))
vi.mock('../daemon/macos-daemon-job-state', () => ({ releaseMacDaemonJob: mocks.releaseJob }))

const entry: QuirkyUninstallSimpleEntry = { location: '', state: 'present', detail: null }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.processState.mockReturnValue({ status: 'exited' })
  mocks.listJobs.mockResolvedValue([])
})

it.each(['busy', 'unsupported', 'unverifiable'] as const)(
  'leaves daemon jobs untouched when idle retirement is %s',
  async (state) => {
    mocks.retire.mockResolvedValue({ state })
    const result = await stopUninstallTerminalDaemon(entry, '/isolated-profile')
    expect(result).toMatchObject({ state: 'needs-user' })
    expect(mocks.releaseFence).toHaveBeenCalledOnce()
    expect(mocks.releaseJob).not.toHaveBeenCalled()
  }
)

it.runIf(process.platform === 'darwin')(
  'does not claim removal if the exact profile still has a daemon job',
  async () => {
    mocks.retire.mockResolvedValue({ state: 'retiring' })
    mocks.listJobs.mockResolvedValue([101])
    mocks.releaseJob.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    const failed = await stopUninstallTerminalDaemon(entry, '/isolated-profile')
    expect(failed).toMatchObject({ state: 'error' })
    const retried = await stopUninstallTerminalDaemon(failed, '/isolated-profile')
    expect(retried).toMatchObject({ state: 'removed' })
  }
)
