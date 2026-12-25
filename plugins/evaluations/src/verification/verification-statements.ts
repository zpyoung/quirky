import { z } from 'zod'
import { evidenceUrl } from '../outcomes/evidence-url'
import type { EvaluationsDb } from '../store/evaluations-db'
import { detectorKeySchema, verdictSchema, VerificationLedger } from './verification-ledger'
import { loadVerification } from './verification-reads'

const said = {
  projectKey: z.string().min(1),
  operationId: z.string().min(1).max(200),
  recordKey: z.string().min(1).max(128),
  note: z.string().trim().min(1).max(500),
  evidence: evidenceUrl.nullable()
}

/** What a person can say about an objection, and about who could have found a defect earlier. */
export const verificationActions = [
  z.strictObject({ ...said, action: z.literal('judge-objection'), ruling: verdictSchema }),
  z.strictObject({
    ...said,
    action: z.literal('confirm-presence'),
    visit: z.string().min(1).max(200),
    present: z.boolean()
  }),
  z.strictObject({
    ...said,
    action: z.literal('decide-eligibility'),
    detector: detectorKeySchema,
    eligible: z.boolean()
  })
] as const
const statementInput = z.discriminatedUnion('action', verificationActions)
type StatementInput = z.infer<typeof statementInput>

/** Keeps what someone decided. It changes the figures and nothing that is running. */
export function stateVerification(
  db: EvaluationsDb,
  input: StatementInput,
  by: string,
  at: number
): { problem: string } | Record<string, never> {
  const { built } = loadVerification(db, input.projectKey, { from: null, to: null }, at)
  const objections = built?.attribution.objections ?? []
  const objection = objections.find(({ reports }) =>
    reports.some(({ recordKey }) => recordKey === input.recordKey)
  )
  if (!objection) {
    return { problem: 'objection_unknown' }
  }
  const { recordKey, operationId, note, evidence } = input
  const ledger = new VerificationLedger(db, input.projectKey)
  const entry = { recordKey, operationId, note, evidence, by, at }
  if (input.action === 'judge-objection') {
    const { ruling } = input
    if (
      ruling.verdict === 'same-defect' &&
      !objections.some(
        ({ key, defectKey, issues }) =>
          key === ruling.as &&
          defectKey === key &&
          key !== objection.key &&
          issues.some((issue) => objection.issues.includes(issue))
      )
    ) {
      return { problem: 'defect_unknown' }
    }
    ledger.state({ ...entry, statement: { about: 'objection', ruling } })
    return {}
  }
  const defect = built?.attribution.defects.find(({ key }) => key === objection.defectKey)
  if (!defect) {
    return { problem: 'defect_unknown' }
  }
  if (input.action === 'confirm-presence') {
    const look = defect.earlier.find(({ visit }) => visit.key === input.visit)
    if (!look || look.reason === 'did-not-finish') {
      return { problem: 'look_unknown' }
    }
    ledger.state({
      ...entry,
      statement: {
        about: 'presence',
        visit: look.visit.key,
        input: look.visit.input,
        present: input.present
      }
    })
    return {}
  }
  if (!defect.earlier.some(({ visit }) => visit.detector.key === input.detector)) {
    return { problem: 'look_unknown' }
  }
  ledger.state({
    ...entry,
    statement: { about: 'eligibility', detector: input.detector, eligible: input.eligible }
  })
  return {}
}
