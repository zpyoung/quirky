import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn(), on: vi.fn() } }))

import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../shared/app-environment'
import { installMainProcessTreeKillRecording } from './process-tree-kill-recording'
import { setProcessTreeKillGate } from '@quirky/process-host/process-tree-kill-gate'
import { resetSelfInitiatedTreeKillLogForTest } from './crash-reporting/self-initiated-tree-kill-log'
import {
  clearCrashBreadcrumbsForTest,
  getCrashBreadcrumbSnapshot
} from './crash-reporting/crash-breadcrumb-store'
import { _resetTracerForTests, setActiveSink } from './observability/tracer'
import { signalProcessTree } from '@quirky/process-host/process-tree-termination'

/** A pid Electron reports as one of ours. */
const RENDERER_PID = 1001

function appEnvironment(): AppEnvironment {
  return {
    getPath: () => process.cwd(),
    getAppPath: () => process.cwd(),
    getVersion: () => '0.0.0-test',
    isPackaged: () => false,
    onWillQuit: () => {},
    exit: () => {},
    getAppMetrics: (() => [
      { pid: RENDERER_PID, type: 'Tab' }
    ]) as unknown as AppEnvironment['getAppMetrics']
  }
}

let previousEnvironment: AppEnvironment | null = null
let previousPlatform: PropertyDescriptor | undefined

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true })
}

beforeEach(() => {
  previousEnvironment = hasAppEnvironment() ? getAppEnvironment() : null
  previousPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  setAppEnvironment(appEnvironment())
  setActiveSink(null)
  clearCrashBreadcrumbsForTest()
  resetSelfInitiatedTreeKillLogForTest()
  installMainProcessTreeKillRecording()
})

afterEach(() => {
  setProcessTreeKillGate(null)
  if (previousPlatform) {
    Object.defineProperty(process, 'platform', previousPlatform)
  }
  if (previousEnvironment) {
    setAppEnvironment(previousEnvironment)
  }
  _resetTracerForTests()
})

describe('the main-process gate on a POSIX tree kill', () => {
  it('still signals the POSIX process group: a group only holds what Quirky put in it', async () => {
    // Same contract as main and as the other three POSIX group arms in main
    // (claude-login, codex teardown, PTY sweep): record, never refuse. A stale
    // `getAppMetrics()` entry must not orphan a macOS/Linux tree.
    setPlatform('linux')
    const posixChild = { pid: RENDERER_PID, kill: vi.fn(), exitCode: null, signalCode: null }
    const processKill = vi.spyOn(process, 'kill').mockImplementation(() => true)

    await expect(signalProcessTree(posixChild as never, 'SIGKILL')).resolves.toBe(true)
    expect(processKill).toHaveBeenCalledWith(-RENDERER_PID, 'SIGKILL')
    expect(posixChild.kill).not.toHaveBeenCalled()
    expect(getCrashBreadcrumbSnapshot()).toEqual([
      expect.objectContaining({
        name: 'self_tree_kill',
        data: expect.objectContaining({ pid: RENDERER_PID, scope: 'posix-process-group' })
      })
    ])
    processKill.mockRestore()
  })
})
