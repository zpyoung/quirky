import { afterEach, vi } from 'vitest'

const { signalTree, killChild } = vi.hoisted(() => ({ signalTree: vi.fn(), killChild: vi.fn() }))
vi.mock('@quirky/process-host/process-tree-termination', () => ({
  signalProcessTree: signalTree
}))
vi.mock('../../shared/ripgrep-process-availability', () => ({
  killSpawnedRipgrepProcess: killChild
}))
afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
})
