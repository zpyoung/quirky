import { expect } from 'vitest'
import { flushAsyncTicks } from './pty-connection-test-async'
import { installPaneConnectionSuite, type PaneSuite } from './pty-connection-pane-suite-fixture'
import {
  createMockTransport,
  createPane,
  createManager,
  type ConnectCallbacks,
  type MockPane,
  type MockTransport
} from './pty-connection-test-pane-fixtures'
import type { PaneConnectionDeps } from './pty-connection-test-deps'
import { connectMockPanePty } from './pty-connection-test-connect-mock-pane'
import type { PtyModelRestoreReason } from '../../../../shared/pty-model-restore-marker'
import type { PtyDataMeta } from './pty-dispatcher'
import type { PanePtyBinding } from './pty-connection/pane-pty-binding'

// Shared pane driver for the hidden-restore suites (STA-4869).

export const PTY_ID = 'pty-id'
export const BANNER_FRAGMENT = 'main recovery was unavailable'
// One char over HIDDEN_OUTPUT_RESTORE_PENDING_CHARS (512KB): the queue discards
// its whole backlog and latches overflow.
export const OVERFLOW_CHUNK = 'o'.repeat(512 * 1024 + 1)
// Overruns the renderer's 2MB hidden background queue: the bytes exist only in
// the authority's buffer afterwards, which is what reveal has to reconcile.
export const HIDDEN_FLOOD = 'x'.repeat(2 * 1024 * 1024 + 1)

export type MainSnapshot = {
  data: string
  cols: number
  rows: number
  seq: number
}

export function modelSnapshot(marker: string, seq: number): MainSnapshot {
  return { data: `${marker}\r\n`, cols: 120, rows: 40, seq }
}

export type PaneDrive = {
  pane: MockPane
  transport: MockTransport
  deps: PaneConnectionDeps
  disposable: PanePtyBinding
  deliver: (data: string, seq?: number, meta?: PtyDataMeta) => void
  setVisible: (visible: boolean) => void
  setOutputPaused: (paused: boolean, dropsReported?: boolean) => void
  reportPausedOutputDropped: () => void
  writtenChunks: () => string[]
  written: () => string
}

let suite: PaneSuite

export function installHiddenRestoreSuite(seed?: (suite: PaneSuite) => void): PaneSuite {
  suite = installPaneConnectionSuite(seed)
  return suite
}

export function installHiddenRestoreFloodSuiteHooks(mainHiddenGate = false): void {
  installHiddenRestoreSuite(mainHiddenGate ? enableMainHiddenGate : undefined)
}

export function enableMainHiddenGate(target: PaneSuite): void {
  target.state.settings = { ...target.state.settings, terminalMainSideEffectAuthority: true }
}

export type PaneDriveOptions = {
  ptyId?: string
  deps?: Record<string, unknown>
  configure?: (transport: MockTransport) => void
  pane?: MockPane
  paneCount?: number
  activePaneId?: number
}

export async function connectDrive(options: PaneDriveOptions = {}): Promise<PaneDrive> {
  const ptyId = options.ptyId ?? PTY_ID
  const transport = createMockTransport(ptyId)
  options.configure?.(transport)
  let captured: ConnectCallbacks | undefined
  transport.connect.mockImplementation(async ({ callbacks }: { callbacks?: ConnectCallbacks }) => {
    captured = callbacks
    return ptyId
  })
  suite.queue(transport)
  const pane = options.pane ?? createPane(1)
  const deps = suite.deps({ isVisibleRef: { current: true }, ...options.deps })
  const disposable = await connectMockPanePty(
    pane,
    createManager(options.paneCount, options.activePaneId),
    deps
  )
  await flushAsyncTicks(6)
  expect(captured?.onData).toBeDefined()
  const writtenChunks = (): string[] => pane.terminal.write.mock.calls.map(([data]) => String(data))
  return {
    pane,
    transport,
    deps,
    disposable,
    deliver: (data, seq, meta) =>
      captured?.onData?.(data, { seq, rawLength: data.length, ...meta }),
    setVisible: (visible) => {
      deps.isVisibleRef.current = visible
    },
    setOutputPaused: (paused, dropsReported) =>
      captured?.onOutputPauseChanged?.(paused, true, dropsReported),
    reportPausedOutputDropped: () => captured?.onPausedOutputDropped?.(),
    writtenChunks,
    written: () => writtenChunks().join('')
  }
}

export function connectVisiblePane(ptyId = PTY_ID): Promise<PaneDrive> {
  return connectDrive({ ptyId, deps: ptyId === PTY_ID ? {} : { tabId: ptyId } })
}

export type Disclosure = {
  bannerWrites: number
  markerWrites: number
  disclosedOrRecovered: boolean
}

export function observeDisclosure(drive: PaneDrive, marker: string): Disclosure {
  const bannerWrites = drive.writtenChunks().filter((data) => data.includes(BANNER_FRAGMENT)).length
  const markerWrites = drive.written().split(marker).length - 1
  return {
    bannerWrites,
    markerWrites,
    disclosedOrRecovered: bannerWrites > 0 || markerWrites === 1
  }
}

/** Every retained byte is reconciled at most once, and never dropped silently. */
export function expectDisclosedOrRecovered(disclosure: Disclosure): void {
  expect(disclosure.markerWrites).toBeLessThanOrEqual(1)
  expect(
    disclosure.disclosedOrRecovered,
    `hidden output was neither reconciled nor disclosed: ${JSON.stringify(disclosure)}`
  ).toBe(true)
}

export async function announceMainDrop(
  markerSeq: number | undefined,
  hiddenDropEpisode?: number,
  reason: PtyModelRestoreReason = 'hidden-drop',
  ptyId = PTY_ID
): Promise<void> {
  const { _dispatchPtyModelRestoreNeededForTest } = await import('./pty-model-restore-channel')
  _dispatchPtyModelRestoreNeededForTest({
    id: ptyId,
    reason,
    ...(markerSeq !== undefined ? { markerSeq } : {}),
    ...(hiddenDropEpisode !== undefined ? { hiddenDropEpisode } : {})
  })
}
