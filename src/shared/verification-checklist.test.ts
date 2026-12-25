import { expect, it } from 'vitest'
import { AgentJournalRenderItemSchema } from './agent-session-journal-schemas'
import { projectStructuredItemToNativeChat } from './structured-agent-session-projection'
import {
  readVerificationChecklist,
  verificationChecklistBody,
  type VerificationChecklist,
  type VerificationCorrection
} from './verification-checklist'
import { STALE_PASS_CHECKLIST, STALE_PASS_CLAIM } from './verification-checklist.test-fixture'

const row = (checklist: unknown) => ({
  itemId: 'checks',
  revision: 1,
  sequence: 1,
  observedAt: 1,
  body: { ...verificationChecklistBody(STALE_PASS_CHECKLIST), checklist }
})

it('says every open item in the text a client without the card shows', () => {
  expect(verificationChecklistBody(STALE_PASS_CHECKLIST).text).toBe(
    'Checks: 1 of 4 passed. Open: Shows a retry count (not verified), Unit tests (out of date), Benchmarks (skipped).'
  )
})

it.each([
  [
    'a status it has no word for',
    { ...STALE_PASS_CHECKLIST, items: [{ id: 'a', status: 'waived' }] }
  ],
  ['a newer shape', { ...STALE_PASS_CHECKLIST, version: 2 }],
  [
    'a link that isn’t a web page',
    {
      ...STALE_PASS_CHECKLIST,
      items: STALE_PASS_CHECKLIST.items.map((item) => ({
        ...item,
        evidence: [{ id: 'run:1', url: 'file:///etc/passwd' }]
      }))
    }
  ]
])('keeps the row and its text when the checklist has %s', (_case, checklist) => {
  const { body } = AgentJournalRenderItemSchema.parse(row(checklist))
  expect(body).toEqual({
    kind: 'status',
    presentation: 'verification-checks',
    text: verificationChecklistBody(STALE_PASS_CHECKLIST).text
  })
})

const correction: VerificationCorrection = {
  operationId: null,
  remaining: 1,
  outcome: 'withheld',
  reason: 'cost-limit'
}

it('says how a correction went to a client that can’t draw it', () => {
  const said = (more: Partial<VerificationCorrection>) =>
    verificationChecklistBody({
      ...STALE_PASS_CHECKLIST,
      correction: { ...correction, ...more }
    }).text.split(' (skipped). ')[1]
  expect(said({})).toBe(
    'Quirky started no automatic correction, because this request reached the cost limit for one.'
  )
  expect(said({ reason: 'a-newer-reason' })).toBe('Quirky started no automatic correction.')
  expect(said({ outcome: 'passed', reason: null })).toBe(
    'The failed checks passed after one automatic correction.'
  )
  expect(said({ outcome: 'not-started', reason: 'message-waiting' })).toBe(
    'The automatic correction didn’t run, because your stop or message came first.'
  )
  expect(said({ outcome: 'not-started', reason: 'not-continued' })).toBe(
    'The automatic correction didn’t run, because the agent ended its run without it.'
  )
  expect(said({ outcome: 'stopped', reason: 'cost-limit' })).toBe(
    'Quirky stopped the automatic correction, because this request reached its cost limit.'
  )
})

it('drops only a correction that a newer host words differently', () => {
  const known = { ...STALE_PASS_CHECKLIST, correction }
  expect(readVerificationChecklist(known)).toEqual(known)
  expect(
    readVerificationChecklist({ ...known, correction: { ...correction, outcome: 'split' } })
  ).toEqual(STALE_PASS_CHECKLIST)
})

it('drops only a claim that a newer host words differently', () => {
  const known = { ...STALE_PASS_CHECKLIST, claim: STALE_PASS_CLAIM }
  expect(readVerificationChecklist(known)).toEqual(known)
  const [warning] = STALE_PASS_CLAIM.warnings
  const claim = { ...STALE_PASS_CLAIM, warnings: [{ ...warning, kind: 'waived' }] }
  expect(readVerificationChecklist({ ...known, claim })).toEqual(STALE_PASS_CHECKLIST)
})

it('warns a client without the card of a claim that nothing independent backs', () => {
  const said = (more: Partial<VerificationChecklist>) =>
    verificationChecklistBody({ ...STALE_PASS_CHECKLIST, claim: STALE_PASS_CLAIM, ...more }).text
  const warned = 'The agent finished, but 2 of them have no current independent pass.'
  expect(said({})).toContain(warned)
  expect(said({ claim: { ...STALE_PASS_CLAIM, warnings: [] } })).not.toContain('The agent finished')
  expect(said({ superseded: true })).not.toContain('The agent finished')
})

it('reaches a phone’s transcript with the same items', () => {
  expect(
    projectStructuredItemToNativeChat({
      itemId: 'checks',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: verificationChecklistBody(STALE_PASS_CHECKLIST)
    })?.blocks
  ).toEqual([expect.objectContaining({ checklist: STALE_PASS_CHECKLIST })])
})
