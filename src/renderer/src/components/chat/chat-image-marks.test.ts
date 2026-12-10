import { describe, expect, it } from 'vitest'
import {
  chatImageNoteOffset,
  chatImageNotes,
  imageMarkBox,
  imageMarkPoint
} from './chat-image-marks'
import { nativeChatAttachmentOwnerUnchanged } from '../native-chat/native-chat-resolved-path-ownership'

describe('chat image notes', () => {
  it('normalizes a reverse drag to image coordinates, and keeps note numbering across marked images', () => {
    const bounds = { left: 250, top: 80, width: 200, height: 100 }
    const first = imageMarkPoint(bounds, 400, 155)
    const last = imageMarkPoint(bounds, 300, 80)
    const mark = { start: first, end: last, note: 'Check alignment' }
    expect(imageMarkBox(mark)).toEqual({ x: 0.25, y: 0, width: 0.5, height: 0.75 })
    const offset = chatImageNoteOffset('first\n[Image note 7] old\nmore')
    expect(chatImageNotes([mark, { start: last, end: last, note: '' }], offset)).toBe(
      '[Image note 8] Check alignment\n[Image note 9] See marked region.'
    )
  })

  it('refuses a late upload after a re-pair or a chat change even when the owner kind is unchanged', () => {
    const owner = {
      kind: 'runtime-session',
      environmentId: 'pair',
      sessionId: 'first',
      pairingRevision: 1
    } as const
    expect(nativeChatAttachmentOwnerUnchanged(owner, { ...owner })).toBe(true)
    expect(nativeChatAttachmentOwnerUnchanged(owner, { ...owner, pairingRevision: 2 })).toBe(false)
    expect(nativeChatAttachmentOwnerUnchanged(owner, { ...owner, sessionId: 'second' })).toBe(false)
  })
})
