import { describe, expect, it } from 'vitest'
import {
  AvatarTerminalWriteLog,
  AVATAR_TERMINAL_WRITE_ATTRIBUTION_MS
} from './avatar-agent-presence'

type InputSlot = { value: number | null }

function logOver(slot: InputSlot): AvatarTerminalWriteLog {
  return new AvatarTerminalWriteLog(() => slot.value)
}

describe('AvatarTerminalWriteLog', () => {
  it('keeps the person input the avatar write then overwrote in the single slot', () => {
    const slot: InputSlot = { value: 1000 }
    const log = logOver(slot)

    log.noteAvatarWrite('pty-1', 5000)
    slot.value = 5100

    expect(log.personInputAt('pty-1', slot.value)).toBe(1000)
  })

  it('counts an input after the attribution window as the person typing', () => {
    const slot: InputSlot = { value: null }
    const log = logOver(slot)
    log.noteAvatarWrite('pty-1', 5000)

    slot.value = 5000 + AVATAR_TERMINAL_WRITE_ATTRIBUTION_MS + 1

    expect(log.personInputAt('pty-1', slot.value)).toBe(slot.value)
  })

  it('reports null when only the avatar has written', () => {
    const slot: InputSlot = { value: null }
    const log = logOver(slot)
    log.noteAvatarWrite('pty-1', 5000)
    slot.value = 5001

    expect(log.personInputAt('pty-1', slot.value)).toBeNull()
  })

  it('tracks each PTY on its own', () => {
    const slot: InputSlot = { value: 10 }
    const log = logOver(slot)
    log.noteAvatarWrite('pty-1', 5000)

    expect(log.personInputAt('pty-2', 4000)).toBe(4000)
  })
})
