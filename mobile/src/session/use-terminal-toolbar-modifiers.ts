import { useEffect, useRef, useState } from 'react'
import { createTerminalKeyChordInput } from '../terminal/terminal-key-chord-input'
import {
  createTerminalLiveAccessoryInput,
  type TerminalLiveAccessoryInput
} from '../terminal/terminal-live-accessory-input'

type Modifier = 'ctrl' | 'alt' | 'shift'
type Latch = 'off' | 'armed' | 'locked'
const OFF: Record<Modifier, Latch> = { ctrl: 'off', alt: 'off', shift: 'off' }
const LOCK_INTERVAL_MS = 300

export type TerminalToolbarModifiers = {
  state: Record<Modifier, Latch>
  tap: (id: Modifier) => void
  chord: (key: string) => TerminalLiveAccessoryInput | null
  consume: (key: { id: string; bytes: string }) => TerminalLiveAccessoryInput
}

export function useTerminalToolbarModifiers(
  handle: string | null,
  connected: boolean
): TerminalToolbarModifiers {
  const [state, setState] = useState(OFF)
  const latches = useRef(OFF)
  const lastTap = useRef<{ id: Modifier; at: number } | null>(null)
  function update(next: typeof OFF) {
    latches.current = next
    setState(next)
  }
  useEffect(() => {
    latches.current = OFF
    lastTap.current = null
    setState(OFF)
  }, [handle, connected])
  function tap(id: Modifier) {
    const now = Date.now()
    const current = latches.current[id]
    const doubleTap = lastTap.current?.id === id && now - lastTap.current.at <= LOCK_INTERVAL_MS
    lastTap.current = { id, at: now }
    update({
      ...latches.current,
      [id]: current === 'off' ? 'armed' : current === 'armed' && doubleTap ? 'locked' : 'off'
    })
  }
  function chord(key: string) {
    const { ctrl, alt, shift } = latches.current
    if (ctrl === 'off' && alt === 'off' && shift === 'off') {
      return null
    }
    const input = createTerminalKeyChordInput({
      key,
      ctrl: ctrl !== 'off',
      alt: alt !== 'off',
      shift: shift !== 'off'
    })
    if (input && (ctrl === 'armed' || alt === 'armed' || shift === 'armed')) {
      update({
        ctrl: ctrl === 'locked' ? ctrl : 'off',
        alt: alt === 'locked' ? alt : 'off',
        shift: shift === 'locked' ? shift : 'off'
      })
    }
    return input
  }
  function consume(key: { id: string; bytes: string }) {
    return chord(key.id) ?? createTerminalLiveAccessoryInput(key)
  }
  return { state, tap, chord, consume }
}
