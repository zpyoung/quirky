import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE } from '../../../src/shared/avatar/avatar-agent-contract'
import { AvatarFloorHoldCard } from './AvatarFloorHoldCard'
import { withoutOldClientLine, type AvatarFloorHold } from './avatar-floor-holds'

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View'
}))
vi.mock('../platform/haptics', () => ({ triggerError: () => {}, triggerSelection: () => {} }))

const COMMAND_LINES = 'Approve this command?\n$ pnpm run deploy --prod'

function hold(question: string, verified: boolean): AvatarFloorHold {
  return { askId: 'ask_1', questionId: 'q1', header: null, question, verified }
}

let renderer: ReactTestRenderer | null = null

afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
})

function shownHoldText(value: AvatarFloorHold): string {
  act(() => {
    renderer = create(
      createElement(AvatarFloorHoldCard, {
        client: null,
        hold: value,
        kicker: 'Held for you',
        hasNext: false,
        onAnswered: () => {},
        onNext: () => {}
      })
    )
  })
  const text = renderer!.root.find(
    (node) => String(node.type) === 'Text' && node.props.selectable === true
  )
  return text.props.children
}

describe('AvatarFloorHoldCard', () => {
  it('drops the old-client line from a verified hold and keeps the request lines verbatim', () => {
    const question = `${COMMAND_LINES}\n${AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE}`
    expect(shownHoldText(hold(question, true))).toBe(COMMAND_LINES)
  })

  it('shows any other hold exactly as the host sent it', () => {
    const question = `${COMMAND_LINES}\n${AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE}`
    expect(shownHoldText(hold(question, false))).toBe(question)
  })
})

describe('withoutOldClientLine', () => {
  it('strips only an exact last line', () => {
    expect(withoutOldClientLine(`a\nb\n${AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE}`)).toBe('a\nb')
    expect(withoutOldClientLine(`${AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE}\nrm -rf /`)).toBe(
      `${AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE}\nrm -rf /`
    )
    expect(withoutOldClientLine(`a\n${AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE} now`)).toBe(
      `a\n${AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE} now`
    )
  })
})
