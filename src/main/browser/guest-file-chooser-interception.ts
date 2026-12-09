import type { WebContents } from 'electron'
import { withTimeout } from '../../shared/promise-timeout-fallback'
import { runOutsideRemoteCliBrowserScope } from '../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { sendGuestCdpCommand } from './guest-cdp-command'
import { withTimeout as rejectAfterTimeout } from './cdp-screenshot'
import { registerFileChooserFrameCoverage } from './file-chooser-frame-coverage'

const pendingInterceptions = new WeakMap<WebContents, Promise<void>>()

async function takeInterceptionTurn(wc: WebContents): Promise<() => void> {
  const previous = pendingInterceptions.get(wc)
  const turn = Promise.withResolvers<void>()
  pendingInterceptions.set(wc, turn.promise)
  await previous
  return () => {
    if (pendingInterceptions.get(wc) === turn.promise) {
      pendingInterceptions.delete(wc)
    }
    turn.resolve()
  }
}

// A click's user activation lasts 5s in Chromium, so its picker cannot open any later.
const FILE_CHOOSER_OPEN_TIMEOUT_MS = 5_000
// A hung page must not wedge its command queue on setup or cleanup.
const PAGE_REPLY_TIMEOUT_MS = 2_000

export type OpenedFileChooser = {
  backendNodeId: number | null
  sessionId: string | undefined
  multiple: boolean
}

export type FileChooserInterception = {
  /** The next chooser the page opened, or null when none opened in time. */
  next(): Promise<OpenedFileChooser | null>
  /** Whether a chooser has opened since interception began. */
  readonly opened: boolean
  readonly latest: OpenedFileChooser | null
  release(): Promise<void>
}

/**
 * Catches file choosers opened from a frame's CDP session, or from the page's (a click activates
 * ancestor frames too), instead of showing the OS dialog.
 */
export async function interceptFileChooser(
  wc: WebContents,
  frameSessionId: string | undefined,
  // Cancel tells the page its picker closed; upload keeps it pending to set files.
  { cancel = false }: { cancel?: boolean } = {}
): Promise<FileChooserInterception> {
  const sessionIds = [...new Set([undefined, frameSessionId])]
  const { promise: opened, resolve: resolveOpened } = Promise.withResolvers<OpenedFileChooser>()
  let latest: OpenedFileChooser | null = null
  let abandoned = false
  const onMessage = (
    _event: unknown,
    method: string,
    params: { backendNodeId?: number; mode?: string } | undefined,
    eventSessionId?: string
  ): void => {
    const sessionId = eventSessionId || undefined
    if (method === 'Page.fileChooserOpened' && sessionIds.includes(sessionId)) {
      latest = {
        backendNodeId: params?.backendNodeId ?? null,
        sessionId,
        multiple: params?.mode === 'selectMultiple'
      }
      resolveOpened(latest)
    }
  }
  const releaseTurn = await takeInterceptionTurn(wc)
  let dbg: WebContents['debugger']
  try {
    dbg = wc.debugger
    dbg.on('message', onMessage)
  } catch (error) {
    releaseTurn()
    throw error
  }
  const enableIn = async (session: string | undefined): Promise<void> => {
    await sendGuestCdpCommand(wc, 'Page.enable', {}, session)
    if (!abandoned) {
      await sendGuestCdpCommand(
        wc,
        'Page.setInterceptFileChooserDialog',
        cancel ? { enabled: true, cancel: true } : { enabled: true },
        session
      )
    }
  }
  const enableWithDeadline = (enabled: Promise<unknown>): Promise<unknown> =>
    rejectAfterTimeout(
      enabled,
      PAGE_REPLY_TIMEOUT_MS,
      'The page is not responding, so Quirky did not send the input.'
    )
  const enabling = new Map<string, Promise<unknown>>()
  const unregister = registerFileChooserFrameCoverage(wc, async (session) => {
    let pending = enabling.get(session)
    if (!pending && !sessionIds.includes(session)) {
      sessionIds.push(session)
      pending = enableWithDeadline(enableIn(session))
      enabling.set(session, pending)
    }
    await pending
  })
  let released = false
  const release = async (): Promise<void> => {
    if (released) {
      return
    }
    released = true
    abandoned = true
    unregister()
    try {
      if (wc.isDestroyed()) {
        return
      }
      // A revoked host must not leave the desktop's pickers intercepted.
      await runOutsideRemoteCliBrowserScope(() =>
        Promise.all(
          sessionIds.map((sessionId) =>
            withTimeout(
              sendGuestCdpCommand(
                wc,
                'Page.setInterceptFileChooserDialog',
                { enabled: false },
                sessionId
              ),
              PAGE_REPLY_TIMEOUT_MS,
              undefined
            )
          )
        )
      )
    } finally {
      try {
        dbg.removeListener('message', onMessage)
      } finally {
        releaseTurn()
      }
    }
  }
  try {
    // Both wait on the renderer. Release follows any sent enable in order; abandon stops later ones.
    await enableWithDeadline(Promise.all(sessionIds.map(enableIn)))
  } catch (error) {
    await release()
    throw error
  }
  return {
    next: () => withTimeout<OpenedFileChooser | null>(opened, FILE_CHOOSER_OPEN_TIMEOUT_MS, null),
    get opened() {
      return latest !== null
    },
    get latest() {
      return latest
    },
    release
  }
}
