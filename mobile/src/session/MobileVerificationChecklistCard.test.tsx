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
  STALE_PASS_CLAIM,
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

it('says how the automatic correction went, unless a later turn replaced the list', () => {
  const checklist: VerificationChecklist = {
    ...STALE_PASS_CHECKLIST,
    correction: { operationId: null, remaining: 1, outcome: 'withheld', reason: 'message-waiting' }
  }
  const said = 'Quirky started no automatic correction, because a message of yours was waiting.'
  expect(textIn(draw(checklist))).toContain(said)
  expect(textIn(draw({ ...checklist, superseded: true }))).not.toContain(said)
})

it.each([
  ['not-started', 'message-waiting', 'because your stop or message came first'],
  ['not-started', 'not-continued', 'because the agent ended its run without it'],
  ['stopped', null, 'You stopped the automatic correction'],
  ['stopped', 'cost-limit', 'reached its cost limit']
] as const)(
  'gives the real cause of a correction that ended as %s for %s',
  (outcome, reason, said) => {
    const correction = { operationId: 'operation-1', remaining: 0, outcome, reason }
    expect(textIn(draw({ ...STALE_PASS_CHECKLIST, correction })).join('\n')).toContain(said)
  }
)

it('keeps what the agent reported, what Quirky observed and what was verified apart', () => {
  const root = draw({ ...STALE_PASS_CHECKLIST, claim: STALE_PASS_CLAIM })
  const unit = hostNodes(root, 'View').find(({ props }) => props.testID === 'check-check:unit')!
  expect(textIn(unit)).toEqual([
    'Unit tests',
    'Out of date · Files changed since it ran',
    'Agent reported: Passed',
    'Evidence: report:1',
    'Stale: the result it had no longer applies',
    'Quirky observed: ci:1'
  ])
  expect(textIn(root).join('\n')).toContain(
    [
      'Agent reported',
      'Finished the request and reported check results.',
      'Evidence: turn:1',
      'Quirky observed',
      'Other test commands: 1. They verify none of these checks.',
      'Observe recorded this turn. That verifies nothing by itself.',
      'Evidence: run:9, fp:7',
      'Verified',
      '1 of 4 have a current independent pass.',
      'Since then',
      'Lint: Not verified → Passed',
      'Evidence: ci:2'
    ].join('\n')
  )
})

it('shows what became of a replaced claim, and no warning that a later turn answered', () => {
  const drawn = textIn(
    draw({ ...STALE_PASS_CHECKLIST, claim: STALE_PASS_CLAIM, superseded: true })
  ).filter(Boolean)
  expect(drawn).toEqual([
    'Checks · Replaced by a later turn',
    'Since then',
    'Lint: Not verified → Passed',
    'Evidence: ci:2'
  ])
})

it('speaks the phone’s language', () => {
  act(() => setMobileUiLocale('fr'))
  const drawn = textIn(
    draw({
      ...STALE_PASS_CHECKLIST,
      correction: { operationId: 'operation-1', remaining: 0, outcome: 'passed', reason: null }
    })
  )
  expect(drawn).toContain('Vérifications · 1 sur 4 réussies')
  expect(drawn).toContain('Les vérifications en échec ont réussi après une correction automatique.')
})
