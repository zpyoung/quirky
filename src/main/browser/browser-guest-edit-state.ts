import { webFrameMain } from 'electron'
import { BROWSER_GUEST_EDIT_REPORT_CHANNEL } from '../../shared/browser-guest-discard-protection'

const editedFramesByGuest = new WeakMap<
  Electron.WebContents,
  WeakMap<Electron.WebFrameMain, string>
>()

export function hasBrowserGuestEdits(guest: Electron.WebContents): boolean {
  const editedFrames = editedFramesByGuest.get(guest)
  if (!editedFrames || guest.isDestroyed()) {
    return false
  }
  const mainFrame = guest.mainFrame
  if (mainFrame.isDestroyed()) {
    return false
  }
  for (const frame of mainFrame.framesInSubtree) {
    const token = editedFrames.get(frame)
    if (
      token !== undefined &&
      !frame.isDestroyed() &&
      !frame.detached &&
      frame.frameToken === token
    ) {
      return true
    }
  }
  return false
}

/** Retains only reports from current documents in this admitted guest. */
export function trackBrowserGuestEdits(guest: Electron.WebContents): () => void {
  const onIpcMessage = (event: Electron.IpcMainEvent, channel: string): void => {
    if (channel !== BROWSER_GUEST_EDIT_REPORT_CHANNEL || event.sender !== guest) {
      return
    }
    const frame = event.senderFrame
    if (
      !frame ||
      frame.isDestroyed() ||
      frame.detached ||
      frame.processId !== event.processId ||
      frame.routingId !== event.frameId
    ) {
      return
    }
    const mainFrame = guest.mainFrame
    if (frame !== mainFrame && frame.top !== mainFrame) {
      return
    }
    let editedFrames = editedFramesByGuest.get(guest)
    if (!editedFrames) {
      editedFrames = new WeakMap()
      editedFramesByGuest.set(guest, editedFrames)
    }
    // Electron can reuse a WebFrameMain wrapper after swapping its native frame.
    editedFrames.set(frame, frame.frameToken)
  }

  const onNavigate = (
    _event: Electron.Event,
    _url: string,
    _code: number,
    _status: string,
    isMainFrame: boolean,
    processId: number,
    routingId: number
  ): void => {
    const editedFrames = editedFramesByGuest.get(guest)
    if (isMainFrame) {
      editedFramesByGuest.delete(guest)
    } else if (editedFrames) {
      const frame = webFrameMain.fromId(processId, routingId)
      if (frame) {
        editedFrames.delete(frame)
      }
    }
  }
  guest.on('ipc-message', onIpcMessage)
  // Unlike did-navigate-in-page, this starts a new document, even on a same-URL reload.
  guest.on('did-frame-navigate', onNavigate)
  return () => {
    editedFramesByGuest.delete(guest)
    if (!guest.isDestroyed()) {
      guest.off('ipc-message', onIpcMessage)
      guest.off('did-frame-navigate', onNavigate)
    }
  }
}
