import { randomUUID } from 'node:crypto'
import type { Context } from '@quirky/plugin-sdk'
import type {
  Change,
  Consultation,
  Domain,
  Guidance,
  Requirement
} from '../store/ownership-records'
import type { ProjectLedger } from '../store/project-ledger'
import { escalationText, OWNER_OPTIONS, PERSON_OPTIONS } from './consultation-question'
import { wakePrompt } from './owner-briefing'
import {
  UNAVAILABLE_REASONS,
  WorkstreamsUnavailableError,
  type ConsultationClient
} from './workstreams-consultations'

export const OWNER_DEADLINE_MS = 30 * 60_000
export const PERSON_DEADLINE_MS = 24 * 60 * 60_000
const ANSWER_TEXT_LIMIT = 4096
/** Reasons that prove no question was filed. After any other failure one may be waiting. */
const NEVER_FILED = ['not_enabled', 'incompatible', 'not_in_workstream', 'refused']

const OPEN: Consultation['state'][] = [
  'filing',
  'waiting-owner',
  'settling',
  'escalating',
  'waiting-person'
]
const OWED: Consultation['state'][] = ['filing', 'settling', 'escalating', 'withdrawing']
export const isOpen = ({ state }: Pick<Consultation, 'state'>) => OPEN.includes(state)

export type ConsultationPorts = {
  client: ConsultationClient
  sessions: Pick<Context['sessions'], 'launch'>
  now: () => number
}

export type ConsultationRequest = {
  change: Change
  requirement: Requirement
  agreed: Guidance[]
  answerBy: Consultation['answerBy']
  title: string
  body: string
  escalation?: string
  delegatedFrom?: string
}

/** Saves the question before anyone is asked, so a crash repeats the call and never the question. */
export function openConsultation(
  ledger: ProjectLedger,
  request: ConsultationRequest,
  now: number
): Consultation {
  const { change, requirement } = request
  return ledger.transaction(() => {
    const same = ledger.consultations
      .where('changeId', change.id)
      .find(
        (entry) =>
          isOpen(entry) && entry.domain === requirement.domain && entry.basis === requirement.basis
      )
    if (same) {
      return same
    }
    const id = `consult-${randomUUID()}`
    return ledger.consultations.put(id, {
      id,
      changeId: change.id,
      domain: requirement.domain,
      phase: requirement.phase,
      basis: requirement.basis,
      agreed: request.agreed,
      workspaceId: change.workspaceId,
      state: 'filing',
      answerBy: request.answerBy,
      question: { title: request.title.slice(0, 256), body: request.body.slice(0, 8192) },
      outcome: null,
      constraints: [],
      note: null,
      delegatedTo: null,
      delegatedFrom: request.delegatedFrom ?? null,
      escalation: request.escalation ?? null,
      answeredBy: null,
      decisionId: null,
      scopeId: null,
      blocked: null,
      ownerSessionId: null,
      deadlineAt: now + (request.answerBy === 'owner' ? PERSON_DEADLINE_MS : OWNER_DEADLINE_MS),
      overdue: false,
      filedAt: now,
      settledAt: null
    })
  })
}

/** Passing a question to a person starts their own deadline. */
export function escalation(reason: string, now: number): Partial<Consultation> {
  return {
    state: 'escalating',
    answerBy: 'owner',
    escalation: reason,
    deadlineAt: now + PERSON_DEADLINE_MS,
    overdue: false
  }
}

async function wakeOwner(
  ledger: ProjectLedger,
  ports: ConsultationPorts,
  consultation: Consultation,
  domain: Domain
): Promise<Consultation> {
  if (!ledger.settings().automaticConsultation) {
    return ledger.moveConsultation(consultation, escalation('consultation_off', ports.now()))
  }
  if (!domain.owner) {
    return ledger.moveConsultation(consultation, escalation('no_owner_agent', ports.now()))
  }
  const launched = await ports.sessions
    .launch({
      operationId: `${consultation.id}:wake`,
      projectKey: ledger.projectKey,
      workspaceId: consultation.workspaceId,
      agent: domain.owner.agent,
      model: domain.owner.model,
      title: `${domain.label} owner`,
      prompt: wakePrompt(ledger, consultation, domain)
    })
    .catch((error: unknown) => {
      // The launch may have happened, so the next pass repeats it under the same ID.
      console.error('Could not start an ownership agent', consultation.id, error)
      return null
    })
  if (!launched) {
    return consultation
  }
  if (launched.status === 'started' && launched.promptDelivered !== false) {
    return ledger.moveConsultation(consultation, { ownerSessionId: launched.sessionId })
  }
  return ledger.moveConsultation(consultation, {
    ...escalation('owner_not_started', ports.now()),
    ownerSessionId: launched.status === 'started' ? launched.sessionId : null
  })
}

const file = (client: ConsultationClient, consultation: Consultation) =>
  client.consult({
    operationId: `${consultation.id}:file`,
    workspaceId: consultation.workspaceId,
    correlationId: consultation.id,
    domain: consultation.domain,
    answerBy: consultation.answerBy,
    title: consultation.question.title,
    body: consultation.question.body,
    options: consultation.answerBy === 'owner' ? PERSON_OPTIONS : OWNER_OPTIONS
  })

/** Asks again under the same ID when the reply with the decision ID was lost. */
async function filedDecision(
  client: ConsultationClient,
  consultation: Consultation
): Promise<string | null> {
  if (consultation.decisionId || NEVER_FILED.includes(consultation.blocked ?? '')) {
    return consultation.decisionId
  }
  const filed = await file(client, consultation)
  return filed.status === 'filed' ? filed.decisionId : null
}

async function step(
  ledger: ProjectLedger,
  ports: ConsultationPorts,
  consultation: Consultation
): Promise<Consultation> {
  const { client } = ports
  const { id, decisionId, domain } = consultation
  const move = (patch: Partial<Consultation>) => ledger.moveConsultation(consultation, patch)
  switch (consultation.state) {
    case 'filing': {
      const filed = await file(client, consultation)
      return filed.status === 'refused'
        ? move({ blocked: filed.code })
        : move({
            state: consultation.answerBy === 'owner' ? 'waiting-person' : 'waiting-owner',
            decisionId: filed.decisionId,
            scopeId: filed.scopeId,
            blocked: null,
            overdue: false,
            deadlineAt:
              ports.now() +
              (consultation.answerBy === 'owner' ? PERSON_DEADLINE_MS : OWNER_DEADLINE_MS)
          })
    }
    case 'settling': {
      const settled = await client.answer({
        operationId: `${id}:answer`,
        decisionId: decisionId ?? id,
        domain,
        optionId: consultation.outcome ?? 'challenge',
        text:
          [...consultation.constraints, consultation.note ?? '']
            .filter(Boolean)
            .join('\n')
            .slice(0, ANSWER_TEXT_LIMIT) || null
      })
      if (settled.status !== 'refused') {
        return move({ state: 'settled', settledAt: ports.now(), blocked: null })
      }
      // A person took the question first, so their answer is the one that counts.
      return move({
        state: 'waiting-person',
        answerBy: 'owner',
        outcome: null,
        constraints: [],
        answeredBy: null,
        escalation: 'person_answered_first'
      })
    }
    case 'escalating': {
      const passed = await client.escalate({
        operationId: `${id}:escalate`,
        decisionId: decisionId ?? id,
        title: consultation.question.title,
        body: [escalationText(consultation), consultation.question.body]
          .join('\n\n')
          .slice(0, 8192),
        options: PERSON_OPTIONS
      })
      // Refused means a person has it already; the next read says what they answered.
      return move({
        state: 'waiting-person',
        blocked: passed.status === 'refused' ? passed.code : null
      })
    }
    case 'withdrawing': {
      const asked = await filedDecision(client, consultation)
      if (asked) {
        await client.withdraw({
          operationId: `${id}:withdraw`,
          decisionId: asked,
          reason: 'The change moved on, so this question no longer applies.'
        })
      }
      return move({ state: 'withdrawn', settledAt: ports.now() })
    }
    case 'waiting-owner':
    case 'waiting-person':
    case 'settled':
    case 'withdrawn':
      return consultation
  }
}

/** Reads what Workstreams recorded. A person's text without a choice is never an approval. */
async function readAnswers(
  ledger: ProjectLedger,
  ports: ConsultationPorts,
  waiting: readonly Consultation[]
): Promise<void> {
  const answers = await ports.client.read(waiting.flatMap(({ decisionId }) => decisionId ?? []))
  for (const consultation of waiting) {
    const found = answers.get(consultation.decisionId ?? '')
    if (!found) {
      continue
    }
    if (found.state === 'withdrawn' || found.state === 'missing') {
      ledger.moveConsultation(consultation, { state: 'withdrawn', settledAt: ports.now() })
    } else if (found.state === 'settled' && found.settledBy !== 'domain-owner') {
      const text = found.text?.trim() || null
      const approved = found.optionId === 'approve' || found.optionId === 'constrain'
      ledger.moveConsultation(consultation, {
        state: 'settled',
        outcome: approved ? (text ? 'constrain' : 'approve') : 'hold',
        constraints: approved && text ? [text.slice(0, 1000)] : [],
        note: text,
        answeredBy: `person:${found.actor ?? 'owner'}`,
        settledAt: found.settledAt ?? ports.now(),
        blocked: null
      })
    } else if (UNAVAILABLE_REASONS.some((reason) => reason === consultation.blocked)) {
      ledger.moveConsultation(consultation, { blocked: null })
    }
  }
}

/** Does every call that is owed. A failed one stays owed and is tried again by the next pass. */
export async function advanceConsultations(
  ledger: ProjectLedger,
  ports: ConsultationPorts,
  changeId?: string
): Promise<void> {
  const mine = () =>
    changeId ? ledger.consultations.where('changeId', changeId) : ledger.consultations.list()
  const attempt = async (consultation: Consultation, work: () => Promise<unknown>) => {
    try {
      await work()
    } catch (error) {
      if (!(error instanceof WorkstreamsUnavailableError)) {
        throw error
      }
      ledger.moveConsultation(consultation, { blocked: error.reason })
    }
  }
  const owed = mine().filter(({ state }) => OWED.includes(state))
  await Promise.all(owed.map((entry) => attempt(entry, () => step(ledger, ports, entry))))

  const waiting = mine().filter(({ state }) => state.startsWith('waiting'))
  if (waiting.length > 0) {
    const [first] = waiting
    if (first) {
      await attempt(first, () => readAnswers(ledger, ports, waiting))
    }
  }
  const domains = new Map(ledger.settings().domains.map((domain) => [domain.id, domain]))
  const unwoken = mine().filter(
    ({ state, ownerSessionId }) => state === 'waiting-owner' && ownerSessionId === null
  )
  await Promise.all(
    unwoken.map(async (entry) => {
      const domain = domains.get(entry.domain)
      if (domain) {
        await wakeOwner(ledger, ports, entry, domain)
      }
    })
  )

  const now = ports.now()
  const late = mine().filter((entry) => isOpen(entry) && !entry.overdue && entry.deadlineAt <= now)
  for (const entry of late) {
    if (entry.state === 'waiting-owner') {
      const moved = ledger.moveConsultation(entry, escalation('no_answer', now))
      await attempt(moved, () => step(ledger, ports, moved))
    } else {
      ledger.moveConsultation(entry, { overdue: true })
    }
  }
}
