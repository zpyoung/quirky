import type { PtyTransport } from './pty-transport-types'
import { noteTerminalWebglAtlasTyping } from '@/lib/pane-manager/terminal-webgl-atlas-rebuild-interaction'

type CapturedTerminalInputDispatch = {
  targetPaneMounted: boolean
  currentTransport: PtyTransport | undefined
  capturedTransport: PtyTransport | undefined
  capturedPtyId: string | null
  data: string
  onAccepted?: () => void
}

export type TerminalCapturedInputBinding = {
  markShortcutTerminalInputSent?: () => void
}

export function sendCapturedTerminalInput({
  targetPaneMounted,
  currentTransport,
  capturedTransport,
  capturedPtyId,
  data,
  onAccepted
}: CapturedTerminalInputDispatch): boolean {
  if (
    !targetPaneMounted ||
    !capturedTransport ||
    capturedPtyId === null ||
    currentTransport !== capturedTransport ||
    capturedTransport.getPtyId() !== capturedPtyId
  ) {
    return false
  }
  const sent = capturedTransport.sendInput(data, 'driving')
  if (sent) {
    noteTerminalWebglAtlasTyping()
    onAccepted?.()
  }
  return sent
}
