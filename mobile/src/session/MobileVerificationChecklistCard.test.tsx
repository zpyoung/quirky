import { createElement } from 'react'
import { act } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import { projectStructuredItemToNativeChat } from '../../../src/shared/structured-agent-session-projection'
import {
  verificationChecklistBody,
  type VerificationChecklist
} from '../../../src/shared/verification-checklist'
import {
  STALE_PASS_CHECKLIST,
  STALE_PASS_OPEN_IDS
} from '../../../src/shared/verification-checklist.test-fixture'
import { setMobileUiLocale } from '../i18n/mobile-i18n'
import { mountTree } from '../test-support/mounted-react'
import { hostNodes, textIn } from './mobile-native-chat-message-row.test-fixture'

vi.mock('../components/MobileMarkdown', () => ({ MobileMarkdown: 'MobileMarkdown' }))
vi.mock('./MobileNativeChatMessageActionsSheet', () => ({
  MobileNativeChatMessageActionsSheet: 'MessageActionsSheet'
}))
vi.mock('./MobileNativeChatToolRun', () => ({ ToolRun: 'ToolRun' }))

import { MobileNativeChatMessage } from './MobileNativeChatMessage'

afterEach(() => {
  act(() => setMobileUiLocale('en'))
})

function draw(checklist: VerificationChecklist) {
  const message = projectStructuredItemToNativeChat({
    itemId: 'checks',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    body: verificationChecklistBody(checklist)
  })!
  return mountTree(createElement(MobileNativeChatMessage, { message })).root
}

it('lists the items desktop does, open ones first, with the reason for each', () => {
  const root = draw(STALE_PASS_CHECKLIST)
  const ids = hostNodes(root, 'View').flatMap(({ props }) =>
    String(props.testID).startsWith('check-') ? [String(props.testID).slice('check-'.length)] : []
  )
  expect(ids).toEqual([...STALE_PASS_OPEN_IDS, 'check:lint'])
  expect(textIn(root)).toEqual(
    expect.arrayContaining([
      'Checks · 1 of 4 passed',
      'Not verified · No check covers this behavior',
      'Out of date · Files changed since it ran',
      'Skipped · Measured in the nightly workflow.'
    ])
  )
})

it('speaks the phone’s language', () => {
  act(() => setMobileUiLocale('fr'))
  expect(textIn(draw(STALE_PASS_CHECKLIST))).toContain('Vérifications · 1 sur 4 réussies')
})
