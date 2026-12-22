import { vi, type Mock } from 'vitest'

const mocks = vi.hoisted(() => ({
  unregisterPtyDataHandlers: vi.fn<(ptyIds: string[]) => unknown[]>(() => []),
  restorePtyDataHandlersAfterFailedShutdown: vi.fn()
}))

vi.mock('@/components/terminal-pane/pty-dispatcher', () => mocks)

export const ptyDispatcherMocks: {
  unregisterPtyDataHandlers: Mock<(ptyIds: string[]) => unknown[]>
  restorePtyDataHandlersAfterFailedShutdown: Mock
} = mocks
