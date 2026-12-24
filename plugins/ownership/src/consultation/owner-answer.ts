import { randomUUID } from 'node:crypto'
import { OwnershipRefusal, type ReviewScope } from '../coordination/review-scope'
import type { Consultation } from '../store/ownership-records'
import type { ProjectLedger } from '../store/project-ledger'
import { advanceConsultations, escalation, openConsultation } from './consultation-flow'

export type OwnerAnswer = {
  consultationId: string
  outcome: 'approve' | 'constrain' | 'delegate' | 'take' | 'challenge' | 'escalate'
  constraints: string[]
  note: string | null
  delegateTo: string | null
}

function chainDomains(ledger: ProjectLedger, entry: Consultation): string[] {
  const parent = entry.delegatedFrom ? ledger.consultations.get(entry.delegatedFrom) : null
  return [entry.domain, ...(parent ? chainDomains(ledger, parent) : [])]
}

/** Remembers which domain a session speaks for, so it can't later approve work it leads there. */
export function bindOwnerSession(scope: ReviewScope, consultation: Consultation): void {
  const { ledger, caller, ports } = scope
  const change = ledger.changes.get(consultation.changeId)
  if (
    caller.session &&
    consultation.state === 'waiting-owner' &&
    !change?.implementers.sessions.includes(caller.session)
  ) {
    ledger.ownerSessions.put(caller.session, { domain: consultation.domain, at: ports.now() })
  }
}

export async function answerAsOwner(
  scope: ReviewScope,
  answer: OwnerAnswer
): Promise<Consultation> {
  const { ledger, caller, ports } = scope
  const refuse = (code: string, message: string): never => {
    throw new OwnershipRefusal(code, message)
  }
  const { session } = caller
  if (!session) {
    return refuse('identity_required', 'Answer from the agent session that was asked.')
  }
  const settled = ledger.transaction(() => {
    const entry = ledger.consultations.get(answer.consultationId)
    const change = entry && ledger.changes.get(entry.changeId)
    if (!entry || !change) {
      return refuse('not_found', 'No consultation has that ID in this project.')
    }
    if (entry.state !== 'waiting-owner' || change.status !== 'open') {
      return refuse('not_waiting', 'This question is not waiting for a domain owner.')
    }
    if (change.implementers.sessions.includes(session) || change.lead.session === session) {
      return refuse(
        'self_review',
        'The session that works on a change cannot answer for its owner.'
      )
    }
    if (!change.requirements.some(({ basis }) => basis === entry.basis)) {
      return refuse('change_moved', 'The change moved on. Its lead will ask again.')
    }
    const agrees = answer.outcome === 'approve' || answer.outcome === 'constrain'
    if (agrees && change.implementers.domains.includes(entry.domain)) {
      return refuse('self_review', 'This domain wrote part of the change, so a person approves it.')
    }
    if (answer.outcome === 'constrain' && answer.constraints.length === 0) {
      return refuse('constraints_required', 'List at least one constraint.')
    }
    if (!['approve', 'constrain'].includes(answer.outcome) && !answer.note) {
      return refuse('note_required', 'Say why.')
    }
    const now = ports.now()
    const recorded = {
      outcome: answer.outcome,
      constraints: answer.outcome === 'constrain' ? answer.constraints : [],
      note: answer.note,
      answeredBy: `domain-owner:${entry.domain}`
    }
    ledger.ownerSessions.put(session, { domain: entry.domain, at: now })
    if (answer.outcome === 'escalate') {
      return ledger.consultations.put(entry.id, {
        ...entry,
        ...escalation('owner_escalated', now),
        note: answer.note
      })
    }
    const target = ledger.settings().domains.find(({ id }) => id === answer.delegateTo)
    if (answer.outcome === 'delegate') {
      if (!target) {
        return refuse('unknown_domain', 'Name a domain that is set up in this project.')
      }
      if (chainDomains(ledger, entry).includes(target.id)) {
        return refuse('delegation_loop', 'That domain has already passed this question on.')
      }
    }
    if (answer.outcome === 'take') {
      const { sessions, domains } = change.implementers
      ledger.changes.put(change.id, {
        ...change,
        implementers: { sessions, domains: [...new Set([...domains, entry.domain])] }
      })
    }
    for (const text of recorded.constraints) {
      const id = `note-${randomUUID()}`
      ledger.notes.put(id, {
        id,
        domain: entry.domain,
        kind: 'constraint',
        text,
        basis: entry.agreed[0] ?? null,
        sourceRevision: change.candidate?.head ?? null,
        consultationId: entry.id,
        author: recorded.answeredBy,
        at: now
      })
    }
    return ledger.consultations.put(entry.id, {
      ...entry,
      ...recorded,
      state: 'settling',
      delegatedTo: answer.outcome === 'delegate' ? (target?.id ?? null) : null
    })
  })
  openDelegated(ledger, settled, ports.now())
  await advanceConsultations(ledger, ports, settled.changeId)
  return ledger.consultations.get(settled.id) ?? settled
}

/** Also called by the background job, in case a crash came between the answer and the new question. */
export function openDelegated(ledger: ProjectLedger, parent: Consultation, now: number): void {
  const change = ledger.changes.get(parent.changeId)
  const requirement = change?.requirements.find(({ basis }) => basis === parent.basis)
  const target = ledger.settings().domains.find(({ id }) => id === parent.delegatedTo)
  const asked = ledger.consultations.list().some(({ delegatedFrom }) => delegatedFrom === parent.id)
  if (!change || change.status !== 'open' || !requirement || !target || asked) {
    return
  }
  const personal = !target.owner || change.implementers.domains.includes(target.id)
  openConsultation(
    ledger,
    {
      change,
      requirement: { ...requirement, domain: target.id },
      agreed: parent.agreed,
      answerBy: personal ? 'owner' : 'domain-owner',
      title: `${target.label}: ${change.title} (from ${parent.domain})`,
      body: [parent.note ?? '', parent.question.body].join('\n\n'),
      delegatedFrom: parent.id
    },
    now
  )
}
