// What a report may say about checks. Only a result Quirky recorded for the files as they are now
// can read as a pass; what the agent says about one is shown as something it said.

import {
  BEING_CORRECTED,
  VERIFICATION_STATUS_WORDS,
  type VerificationChecklist,
  type VerificationItem,
  type VerificationStatus
} from '../../verification-checklist'
import type { StatusListProps } from '../../view-spec/view-spec-types'
import { lineProblems } from '../report-plain-text'
import type { TemplateEvidence } from './template-fields'

/** The host's own checklist for the files as they are now; null when the chat has none. */
export type RecordedChecks = VerificationChecklist | 'unreadable' | null

type AskedCheck = TemplateEvidence['checks'][number]
type CheckRow = Required<StatusListProps['items'][number]>

const CLAIMS = {
  passed: 'the agent says it passed',
  failed: 'the agent says it failed',
  'not-run': 'the agent says it hasn’t run'
} as const satisfies Record<NonNullable<AskedCheck['claim']>, string>

const STATES: Partial<Record<VerificationStatus, CheckRow['state']>> = {
  passed: 'ok',
  failed: 'bad',
  pending: 'pending'
}

function recordedItem(id: string, recorded: RecordedChecks): VerificationItem | undefined {
  return recorded && recorded !== 'unreadable'
    ? recorded.items.find((item) => item.id === id || item.id === `check:${id}`)
    : undefined
}

function checkRow({ id, claim }: AskedCheck, recorded: RecordedChecks): CheckRow {
  const said = claim ? `; ${CLAIMS[claim]}` : ''
  const item = recordedItem(id, recorded)
  if (!item || !recorded || recorded === 'unreadable') {
    const unknown = recorded === 'unreadable' || (recorded?.omitted ?? 0) > 0
    const record = unknown ? 'Quirky couldn’t read its record' : 'Quirky has no record of a run'
    return { label: id, state: 'warn', detail: `not verified: ${record}${said}` }
  }
  const { status, reason, title } = item
  const files = recorded.input.id?.slice(0, 12)
  return {
    // The title is the repository's own and may hold a link, which an agent's report can't.
    label: lineProblems(title).length === 0 ? title : id,
    state: STATES[status] ?? 'warn',
    detail:
      status === 'passed'
        ? `passed for the files at ${files ?? 'this revision'}, recorded by Quirky`
        : reason === BEING_CORRECTED
          ? `being corrected, so it has no final result yet${said}`
          : `${VERIFICATION_STATUS_WORDS[status]}, recorded by Quirky${said}`
  }
}

export const checkRows = (asked: readonly AskedCheck[], recorded: RecordedChecks): CheckRow[] =>
  asked.map((check) => checkRow(check, recorded))
