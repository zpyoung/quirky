import { randomUUID } from 'node:crypto'
import type {
  BrowserDialogReceipt,
  BrowserJavaScriptDialog,
  BrowserJavaScriptDialogAnswer,
  BrowserJavaScriptDialogPrompt
} from '../../shared/browser-javascript-dialog'
import {
  browserPagePromptOrigin,
  closeBrowserPagePrompts,
  openBrowserPagePrompt,
  type BrowserPagePromptTarget
} from './browser-page-prompts'

type RunDialogInfo = {
  frame?: Electron.WebFrameMain | null
  dialogType: string
  messageText: string
  defaultPromptText: string
}
type RunDialogCallback = (success: boolean, userInput: string) => void
type RunDialogListener = (info: RunDialogInfo, callback: RunDialogCallback) => void

const SCOPED_DIALOG_TIMEOUT_MS = 15_000

type ScopedDialogViewer = {
  pairedDeviceId: string
  subscriptionId: string
  show: (receipt: BrowserDialogReceipt, dialog: BrowserJavaScriptDialogPrompt) => void
  close: (receipt: BrowserDialogReceipt) => void
}

type ScopedDialog = {
  viewer: ScopedDialogViewer
  receipt: BrowserDialogReceipt
  frame: RunDialogInfo['frame']
  expiresAt: number
  timer: ReturnType<typeof setTimeout>
}

type OpenDialog = {
  guest: Electron.WebContents
  dialog: BrowserJavaScriptDialog
  callback: RunDialogCallback
  scoped?: ScopedDialog
}

const openDialogs = new Map<number, OpenDialog>()
const openedListeners = new Map<number, Set<(dialog: BrowserJavaScriptDialog) => void>>()
const scopedViewers = new Map<number, Set<ScopedDialogViewer>>()
const scopedRequests = new Map<string, OpenDialog>()

export function addScopedBrowserJavaScriptDialogViewer(
  guestId: number,
  viewer: ScopedDialogViewer
): () => void {
  const viewers = scopedViewers.get(guestId) ?? new Set<ScopedDialogViewer>()
  scopedViewers.set(guestId, viewers)
  viewers.add(viewer)
  return () => {
    viewers.delete(viewer)
    if (viewers.size === 0 && scopedViewers.get(guestId) === viewers) {
      scopedViewers.delete(guestId)
    }
    const open = openDialogs.get(guestId)
    if (open?.scoped?.viewer === viewer) {
      settleDialog(guestId, open, { accept: false, promptText: '' })
    }
  }
}

export function answerScopedBrowserJavaScriptDialog(
  pairedDeviceId: string | undefined,
  receipt: BrowserDialogReceipt,
  value: unknown
): boolean {
  const open = scopedRequests.get(receipt.requestId)
  const scoped = open?.scoped
  if (
    !open ||
    !scoped ||
    scoped.viewer.pairedDeviceId !== pairedDeviceId ||
    scoped.receipt.subscriptionId !== receipt.subscriptionId
  ) {
    return false
  }
  if (
    performance.now() >= scoped.expiresAt ||
    scoped.frame?.isDestroyed() ||
    scoped.frame?.detached
  ) {
    settleDialog(open.guest.id, open, { accept: false, promptText: '' })
    return false
  }
  const answer = value === null ? { accept: false, promptText: '' } : parseAnswer(value)
  return answer !== undefined && settleDialog(open.guest.id, open, answer)
}

export function invalidateScopedBrowserJavaScriptDialog(guestId: number): void {
  const open = openDialogs.get(guestId)
  if (open?.scoped) {
    settleDialog(guestId, open, { accept: false, promptText: '' })
  }
}

export function getBrowserJavaScriptDialog(guestId: number): BrowserJavaScriptDialog | null {
  return openDialogs.get(guestId)?.dialog ?? null
}

/** Page-wide commands cannot answer a dialog leased to an exact viewer. */
export function answerBrowserJavaScriptDialog(
  guestId: number,
  answer: BrowserJavaScriptDialogAnswer
): boolean {
  const open = openDialogs.get(guestId)
  return !!open && !open.scoped && settleDialog(guestId, open, answer)
}

function takeDialog(guestId: number, open: OpenDialog): boolean {
  if (openDialogs.get(guestId) !== open) {
    return false
  }
  openDialogs.delete(guestId)
  const scoped = open.scoped
  if (scoped) {
    scopedRequests.delete(scoped.receipt.requestId)
    clearTimeout(scoped.timer)
    scoped.viewer.close(scoped.receipt)
  } else {
    closeBrowserPagePrompts(open.guest, 'javascript-dialog')
  }
  return true
}

function settleDialog(
  guestId: number,
  open: OpenDialog,
  answer: BrowserJavaScriptDialogAnswer
): boolean {
  if (!takeDialog(guestId, open)) {
    return false
  }
  open.callback(answer.accept, answer.accept ? answer.promptText : '')
  return true
}

export function onBrowserJavaScriptDialogOpened(
  guestId: number,
  listener: (dialog: BrowserJavaScriptDialog) => void
): () => void {
  let listeners = openedListeners.get(guestId)
  if (!listeners) {
    listeners = new Set()
    openedListeners.set(guestId, listeners)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && openedListeners.get(guestId) === listeners) {
      openedListeners.delete(guestId)
    }
  }
}

function parseAnswer(value: unknown): BrowserJavaScriptDialogAnswer | undefined {
  if (
    typeof value === 'object' &&
    value !== null &&
    'accept' in value &&
    typeof value.accept === 'boolean' &&
    'promptText' in value &&
    typeof value.promptText === 'string'
  ) {
    return { accept: value.accept, promptText: value.promptText }
  }
  return undefined
}

/**
 * Electron's own `-run-dialog` listener shows a sheet over the whole Quirky window and refuses
 * prompts; agents answered the same dialog over CDP, which left that sheet stuck. Quirky owns it
 * instead, and every answer goes through it: a CDP close event can't say which dialog closed.
 */
export function installBrowserJavaScriptDialogs(
  guest: Electron.WebContents,
  resolveTarget: () => BrowserPagePromptTarget | null,
  delivery?: 'offscreen'
): void {
  const guestId = guest.id
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: WebContents is an EventEmitter; its types list only public events, not Electron's private dialog events.
  const events = guest as unknown as NodeJS.EventEmitter
  events.removeAllListeners('-run-dialog')

  const forget = (): void => {
    const open = openDialogs.get(guestId)
    if (open) {
      takeDialog(guestId, open)
    }
  }

  const onRunDialog: RunDialogListener = (info, callback) => {
    // One dialog per page: a second frame's dialog while one is showing is dismissed.
    if (openDialogs.has(guestId)) {
      callback(false, '')
      return
    }
    const dialog: BrowserJavaScriptDialog = {
      type:
        info.dialogType === 'confirm' || info.dialogType === 'prompt' ? info.dialogType : 'alert',
      message: info.messageText,
      defaultPromptText: info.dialogType === 'prompt' ? info.defaultPromptText : ''
    }
    // Name the frame that asked, as Chrome does, so an embedded page can't speak as the site.
    const details = {
      ...dialog,
      origin: browserPagePromptOrigin(info.frame?.origin ?? guest.getURL())
    }
    const open: OpenDialog = { guest, dialog, callback }
    openDialogs.set(guestId, open)
    if (delivery === 'offscreen') {
      const viewer = scopedViewers.get(guestId)?.values().next().value
      if (!viewer) {
        settleDialog(guestId, open, { accept: false, promptText: '' })
        return
      }
      const receipt = { requestId: randomUUID(), subscriptionId: viewer.subscriptionId }
      open.scoped = {
        viewer,
        receipt,
        frame: info.frame,
        expiresAt: performance.now() + SCOPED_DIALOG_TIMEOUT_MS,
        timer: setTimeout(
          () => settleDialog(guestId, open, { accept: false, promptText: '' }),
          SCOPED_DIALOG_TIMEOUT_MS
        )
      }
      scopedRequests.set(receipt.requestId, open)
      viewer.show(receipt, details)
      for (const listener of openedListeners.get(guestId) ?? []) {
        listener(dialog)
      }
      return
    }
    // With no window to ask in, the dialog waits for an agent or a phone to answer it.
    openBrowserPagePrompt({
      kind: 'javascript-dialog',
      requester: guest,
      target: resolveTarget(),
      details: () => details,
      waitsForAnswer: true,
      parseAnswer,
      settle: (answer) => {
        settleDialog(guestId, open, answer ?? { accept: false, promptText: '' })
      }
    })
    for (const listener of openedListeners.get(guestId) ?? []) {
      listener(dialog)
    }
  }

  events.on('-run-dialog', onRunDialog)
  events.on('-cancel-dialogs', forget)
  guest.once('destroyed', forget)
  if (delivery === 'offscreen') {
    guest.on('render-process-gone', forget)
    guest.on('did-navigate', () => invalidateScopedBrowserJavaScriptDialog(guestId))
  }
}
