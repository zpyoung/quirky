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

/** Why a check that still ran has no result here: its request isn't followed any more. */
export const NOT_FOLLOWED = 'not_followed'

type AskedCheck = TemplateEvidence['checks'][number]
export type CheckRow = Required<StatusListProps['items'][number]>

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

/** The checklist item an agent means by `id`: the item's own ID, or a check's ID in quirky.yaml, which
 *  holds no colon. */
export const recordedItemId = (id: string): string => (id.includes(':') ? id : `check:${id}`)

function recordedItem(id: string, recorded: RecordedChecks): VerificationItem | undefined {
  return recorded && recorded !== 'unreadable'
    ? recorded.items.find((item) => item.id === recordedItemId(id))
    : undefined
}

function detailOf({ status, reason }: VerificationItem, { input }: VerificationChecklist): string {
  if (status === 'passed') {
    return `passed for the files at ${input.id?.slice(0, 12) ?? 'this revision'}, recorded by Quirky`
  }
  return reason === BEING_CORRECTED
    ? 'being corrected, so it has no final result yet'
    : reason === NOT_FOLLOWED
      ? 'unavailable: it was still running when updates ended'
      : `${VERIFICATION_STATUS_WORDS[status]}, recorded by Quirky`
}

/** One recorded check. `claim` is what an agent says about it, which never stands beside a pass. */
export function recordedRow(
  item: VerificationItem,
  recorded: VerificationChecklist,
  claim = ''
): CheckRow {
  const { id, title, status } = item
  return {
    // The title is the repository's own and may hold a link, which a report can't.
    label: lineProblems(title).length === 0 ? title : id.replace(/^check:/, ''),
    state: STATES[status] ?? 'warn',
    detail: `${detailOf(item, recorded)}${status === 'passed' ? '' : claim}`
  }
}

function checkRow({ id, claim }: AskedCheck, recorded: RecordedChecks): CheckRow {
  const said = claim ? `; ${CLAIMS[claim]}` : ''
  const item = recordedItem(id, recorded)
  if (item && recorded && recorded !== 'unreadable') {
    return recordedRow(item, recorded, said)
  }
  const unknown = recorded === 'unreadable' || (recorded?.omitted ?? 0) > 0
  const record = unknown ? 'Quirky couldn’t read its record' : 'Quirky has no record of a run'
  return { label: id, state: 'warn', detail: `not verified: ${record}${said}` }
}

export const checkRows = (asked: readonly AskedCheck[], recorded: RecordedChecks): CheckRow[] =>
  asked.map((check) => checkRow(check, recorded))

/** Whether one of `asked` last ran on other files than the ones there are now. */
export const anyOutOfDate = (asked: readonly AskedCheck[], recorded: RecordedChecks): boolean =>
  asked.some(({ id }) => recordedItem(id, recorded)?.status === 'stale')
