// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import {
  journalRow,
  replyRow,
  userRow
} from '@/components/native-chat/use-structured-agent-session-fake-host.test-support'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  verificationChecklistBody,
  type VerificationChecklist
} from '../../../../../shared/verification-checklist'
import {
  STALE_PASS_CHECKLIST,
  STALE_PASS_CLAIM,
  STALE_PASS_OPEN_IDS
} from '../../../../../shared/verification-checklist.test-fixture'
import { projectChatTurns } from '../chat-turns'
import { ChatTurnEnvContext, type ChatTurnEnv } from '../turn/chat-turn-env'
import { ChatTurnList } from '../turn/ChatTurnList'

afterEach(cleanup)

const onOpenLink = vi.fn()
const env: ChatTurnEnv = {
  sessionId: 'session',
  target: { kind: 'local' },
  roster: new Map(),
  rewind: undefined,
  answerableAskIds: new Set(),
  respond: async () => null,
  cancelAsk: () => {},
  markdown: { assets: undefined, onOpenLink },
  onOpenPlan: undefined,
  onOpenVisual: undefined,
  onSendComments: undefined,
  hostServesV1ChatMethods: false
}

/** The chat's transcript with the checklist's row in it. */
function transcript(checklist: VerificationChecklist) {
  const turns = projectChatTurns(
    [
      userRow('u1', 1, 'fix the retry'),
      journalRow('checks', 2, verificationChecklistBody(checklist)),
      replyRow('a1', 3, 'All checks passed.')
    ],
    { sessionAgent: 'pi' }
  )
  return render(
    <TooltipProvider>
      <ChatTurnEnvContext.Provider value={env}>
        <ChatTurnList turns={turns} isWorking={false} />
      </ChatTurnEnvContext.Provider>
    </TooltipProvider>
  )
}

const drawn = () => screen.getAllByRole('listitem').map((row) => row.getAttribute('data-check'))

it('draws what is open first, in the host’s words, whatever the reply claims', () => {
  transcript(STALE_PASS_CHECKLIST)

  const card = screen.getByRole('article', { name: 'Checks: 1 of 4 passed' })
  expect(drawn()).toEqual([...STALE_PASS_OPEN_IDS, 'check:lint'])
  const row = (title: string) => within(card).getByText(title).closest('li')
  expect(row('Shows a retry count')).toHaveTextContent('No check covers this behavior')
  expect(row('Unit tests')).toHaveTextContent('Files changed since it ran')
  expect(row('Unit tests')).toHaveTextContent('Out of date')
  expect(row('Benchmarks')).toHaveTextContent('Measured in the nightly workflow.')
  fireEvent.click(within(card).getByRole('button', { name: 'Open log: Unit tests' }))
  expect(onOpenLink).toHaveBeenCalledWith('https://github.com/acme/app/actions/runs/1')
})

it('says when nobody approved the behaviors that a gap would show against', () => {
  transcript({ ...STALE_PASS_CHECKLIST, requirements: { coverage: 'none', revision: null } })
  expect(screen.getByText(/Without approved requirements/)).toBeInTheDocument()
})

it('says how the automatic correction went, also when nothing is left to check', () => {
  const correction = { operationId: 'operation-1', remaining: 0, reason: null }
  transcript({ ...STALE_PASS_CHECKLIST, correction: { ...correction, outcome: 'failed' } })
  expect(screen.getByText(/still fail after one automatic correction/)).toBeInTheDocument()
  cleanup()
  transcript({
    ...STALE_PASS_CHECKLIST,
    items: [],
    openCount: 0,
    correction: { ...correction, outcome: 'unconfirmed' }
  })
  expect(screen.getByText(/One automatic correction ran/)).toBeInTheDocument()
})

it.each([
  ['not-started', 'message-waiting', /because your stop or message came first/],
  ['not-started', 'not-continued', /because the agent ended its run without it/],
  ['stopped', null, /You stopped the automatic correction/],
  ['stopped', 'time-limit', /reached its time limit/]
] as const)(
  'gives the real cause of a correction that ended as %s for %s',
  (outcome, reason, said) => {
    transcript({
      ...STALE_PASS_CHECKLIST,
      correction: { operationId: 'operation-1', remaining: 0, outcome, reason }
    })
    expect(screen.getByText(said)).toBeInTheDocument()
  }
)

it('lists nothing for a checklist a later turn replaced', () => {
  transcript({
    ...STALE_PASS_CHECKLIST,
    superseded: true,
    correction: { operationId: null, remaining: 1, outcome: 'withheld', reason: 'unchanged' }
  })
  expect(screen.getByText('Replaced by a later turn')).toBeInTheDocument()
  expect(screen.queryAllByRole('listitem')).toEqual([])
  expect(screen.queryByText(/automatic correction/)).toBeNull()
})

it('keeps what the agent reported, what Quirky observed and what was verified apart', () => {
  transcript({ ...STALE_PASS_CHECKLIST, claim: STALE_PASS_CLAIM })
  const card = screen.getByRole('article', { name: 'Checks: 1 of 4 passed' })
  expect(card).toHaveTextContent(/not everything has a current independent pass/)

  const unit = within(card).getByText('Unit tests').closest('li')
  expect(unit).toHaveTextContent('Agent reported: PassedEvidence: report:1')
  expect(unit).toHaveTextContent('Stale: the result it had no longer applies')
  expect(unit).toHaveTextContent('Quirky observed: ci:1')
  expect(within(card).getByText('Benchmarks').closest('li')).not.toHaveTextContent('Agent')

  const statement = (name: string) => within(card).getByText(name).parentElement
  expect(statement('Agent reported')).toHaveTextContent('Evidence: turn:1')
  expect(statement('Quirky observed')).toHaveTextContent('They verify none of these checks.')
  expect(statement('Quirky observed')).toHaveTextContent('Evidence: run:9, fp:7')
  expect(statement('Verified')).toHaveTextContent('1 of 4 have a current independent pass.')
  expect(statement('Since then')).toHaveTextContent('Lint: Not verified → PassedEvidence: ci:2')
})

it('says what it can’t know without a report or Observe', () => {
  transcript({
    ...STALE_PASS_CHECKLIST,
    claim: { ...STALE_PASS_CLAIM, reported: [], trace: { state: 'off', evidence: [] } }
  })
  expect(screen.getByText(/what it claims about each check isn’t known/)).toBeInTheDocument()
  expect(screen.getByText(/Observe is off/)).toBeInTheDocument()
})

it('shows what became of a replaced claim, and no warning that a later turn answered', () => {
  transcript({ ...STALE_PASS_CHECKLIST, claim: STALE_PASS_CLAIM, superseded: true })
  expect(screen.getByText('Replaced by a later turn')).toBeInTheDocument()
  expect(screen.getByText(/Lint: Not verified → Passed/)).toBeInTheDocument()
  expect(screen.queryByText(/independent pass/)).toBeNull()
})
