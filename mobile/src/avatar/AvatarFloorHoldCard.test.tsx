import { createElement } from 'react'
import { describe, expect, it } from 'vitest'
import { mountTree } from '../test-support/mounted-react'
import { AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE } from '../../../src/shared/avatar/avatar-agent-contract'
import { AvatarFloorHoldCard } from './AvatarFloorHoldCard'
import { withoutOldClientLine, type AvatarFloorHold } from './avatar-floor-holds'

const COMMAND_LINES = 'Approve this command?\n$ pnpm run deploy --prod'

function hold(question: string, verified: boolean): AvatarFloorHold {
  return { askId: 'ask_1', questionId: 'q1', header: null, question, verified }
}

function shownHoldText(value: AvatarFloorHold): string {
  const renderer = mountTree(
    createElement(AvatarFloorHoldCard, {
      client: null,
      hold: value,
      kicker: 'Held for you',
      hasNext: false,
      onAnswered: () => {},
      onNext: () => {}
    })
  )
  const text = renderer.root.find(
    (node) => String(node.type) === 'Text' && node.props.selectable === true
  )
  return text.props.children
}

describe('AvatarFloorHoldCard', () => {
  const question = `${COMMAND_LINES}\n${AVATAR_VERIFIED_HOLD_OLD_CLIENT_LINE}`

  it('drops the old-client line from a verified hold and keeps the request lines verbatim', () => {
    expect(shownHoldText(hold(question, true))).toBe(COMMAND_LINES)
  })

  it('shows any other hold exactly as the host sent it', () => {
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
