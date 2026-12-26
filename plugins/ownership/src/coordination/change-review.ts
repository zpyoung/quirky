import { randomUUID } from 'node:crypto'
import { ownershipEvidencePaths } from '@quirky/plugin-sdk/ownership'
import { advanceConsultations, isOpen, openConsultation } from '../consultation/consultation-flow'
import { describeRequirement } from '../consultation/consultation-question'
import { observeChange, type Observation } from '../repository/workspace-change'
import type { WorkspaceMember } from '../repository/workspace-members'
import type {
  Change,
  Consultation,
  Domain,
  PlannedChange,
  Requirement
} from '../store/ownership-records'
import type { ProjectLedger } from '../store/project-ledger'
import { needsPerson, requirementsFor } from './change-requirements'
import { otherWork, summarize, wasFirst, type ChangeReview } from './change-summary'
import { guidanceOf } from './mapped-guidance'
import { coverageOf, currentGuidance } from './requirement-coverage'
import {
  mappedMember,
  OwnershipRefusal,
  type MappedWorkspace,
  type ReviewScope
} from './review-scope'

const UNPLANNED_TITLE = 'Unplanned change'
const HISTORY_LIMIT = 200

/** Assumes nothing about files it couldn't read, so every mapping then counts as stale. */
function assess(
  mapped: MappedWorkspace,
  change: Change,
  observation: Observation,
  ledger: ProjectLedger
) {
  const { adopted, domains } = mapped
  const observed = observation.state === 'observed' ? observation.change : null
  const reading = change.phase === 'diff' ? observed : null
  return requirementsFor({
    map: adopted.map,
    baseline: observed?.baseline ?? 'unread',
    evidence: observed?.evidence ?? {},
    domains,
    planned: change.planned,
    files: reading ? (reading.candidate?.files ?? reading.plannedFiles) : null,
    unlistedReason: reading && !reading.candidate ? 'folder_has_no_history' : null,
    earlier: otherWork(ledger, change).filter((other) => wasFirst(other.change, change))
  })
}

/** Keeps what covered, and what held, each version of the work. */
function recordOutcome(scope: ReviewScope, change: Change, review: ChangeReview): Change {
  const at = scope.ports.now()
  const authorizations = [...change.authorizations]
  const held = [...change.held]
  for (const { domain, enforced, requirement, coverage } of review.domains) {
    const { basis, phase } = requirement
    for (const { kind, reference } of coverage.by) {
      if (
        !authorizations.some(
          (entry) =>
            entry.domain === domain && entry.basis === basis && entry.reference === reference
        )
      ) {
        authorizations.push({ domain, phase, basis, kind, reference, at })
      }
    }
    if (
      phase === 'diff' &&
      !coverage.covered &&
      !held.some((entry) => entry.domain === domain && entry.basis === basis)
    ) {
      held.push({ domain, basis, reasons: coverage.reasons, enforced, at })
    }
  }
  return scope.ledger.changes.put(change.id, {
    ...change,
    authorizations: authorizations.slice(-HISTORY_LIMIT),
    held: held.slice(-HISTORY_LIMIT)
  })
}

/** Closes questions about work that has since changed, so an answer can't arrive for the wrong diff. */
function retireOutdated(ledger: ProjectLedger, change: Change): void {
  const bases = new Set(change.requirements.map(({ basis }) => basis))
  for (const entry of ledger.consultations.where('changeId', change.id)) {
    if (isOpen(entry) && !bases.has(entry.basis)) {
      ledger.moveConsultation(entry, { state: 'withdrawing' })
    }
  }
}

function ask(
  scope: ReviewScope,
  mapped: MappedWorkspace,
  change: Change,
  requirement: Requirement,
  toPerson: boolean,
  context?: string
): void {
  const { ledger, ports } = scope
  const domain = mapped.domains.find(({ id }) => id === requirement.domain)
  if (!domain) {
    return
  }
  const mechanisms = mapped.adopted.map.mechanisms.filter(({ id }) =>
    requirement.items.some(({ mechanism }) => mechanism === id)
  )
  const behaviors = new Map(mechanisms.map(({ id, behavior }) => [id, behavior]))
  openConsultation(
    ledger,
    {
      change,
      requirement,
      agreed: mechanisms.map(guidanceOf),
      answerBy: toPerson ? 'owner' : 'domain-owner',
      title: `${domain.label}: ${change.title} (${requirement.phase})`,
      body: [
        ...(context ? [context] : []),
        describeRequirement(requirement, behaviors),
        ...(change.candidate
          ? [`Commit ${change.candidate.head}, content ${change.candidate.tree}`]
          : [])
      ].join('\n\n')
    },
    ports.now()
  )
}

const needsAPerson = (change: Change, requirement: Requirement, domain: Domain | undefined) =>
  !domain?.owner ||
  needsPerson(requirement) ||
  change.implementers.domains.includes(requirement.domain)

async function evaluate(
  scope: ReviewScope,
  mapped: MappedWorkspace,
  change: Change,
  observation: Observation,
  consult: boolean
): Promise<ChangeReview> {
  const { ledger, ports } = scope
  const started = ports.now()
  const assessed = assess(mapped, change, observation, ledger)
  const keepLast = change.phase === 'diff' && observation.state === 'unreadable'
  const saved = ledger.changes.put(change.id, {
    ...change,
    requirements: keepLast ? change.requirements : assessed.requirements,
    unverified: observation.state === 'unreadable' ? observation.reason : null,
    updatedAt: started
  })
  retireOutdated(ledger, saved)
  const before = summarize(ledger, mapped, saved, assessed)
  if (consult && ledger.settings().automaticConsultation && !saved.unverified) {
    for (const { requirement, coverage, consultation } of before.domains) {
      const outcome = consultation?.outcome ?? null
      const agreed = outcome === 'approve' || outcome === 'constrain'
      // An objection waits for the lead to change the work or ask a person.
      if (!coverage.covered && (outcome === null || agreed)) {
        const domain = mapped.domains.find(({ id }) => id === requirement.domain)
        ask(scope, mapped, saved, requirement, agreed || needsAPerson(saved, requirement, domain))
      }
    }
  }
  // Recorded before anyone is asked, so a held change is counted however fast the answer comes.
  recordOutcome(scope, saved, before)
  await advanceConsultations(ledger, ports, change.id)
  const latest = ledger.changes.get(change.id) ?? saved
  const review = summarize(ledger, mapped, latest, assessed)
  recordOutcome(scope, latest, review)
  return review
}

function lead({ caller }: ReviewScope): Change['lead'] {
  return { subject: caller.subject, session: caller.session }
}

function newChange(scope: ReviewScope, member: WorkspaceMember, title: string): Change {
  const now = scope.ports.now()
  return {
    id: `change-${randomUUID()}`,
    title,
    memberKey: member.memberKey,
    workspaceId: member.workspaceId,
    status: 'open',
    lead: lead(scope),
    implementers: { sessions: [], domains: [] },
    planned: [],
    phase: 'plan',
    candidate: null,
    unverified: null,
    requirements: [],
    exceptions: [],
    authorizations: [],
    held: [],
    checks: { count: 0, milliseconds: 0 },
    assessment: null,
    createdAt: now,
    updatedAt: now
  }
}

/** A session that answers as an owner and then leads a change can't also approve it. */
function withImplementer(scope: ReviewScope, change: Change): Change {
  const { session } = scope.caller
  const owner = session ? scope.ledger.ownerSessions.get(session) : null
  const { sessions, domains } = change.implementers
  return {
    ...change,
    implementers: {
      sessions: session ? [...new Set([...sessions, session])] : sessions,
      domains: owner ? [...new Set([...domains, owner.domain])] : domains
    }
  }
}

export async function planChange(
  scope: ReviewScope,
  input: { workspaceId: string; title: string; changes: PlannedChange[]; consult: boolean }
): Promise<ChangeReview> {
  const { ledger, context } = scope
  const mapped = mappedMember(scope, input.workspaceId)
  const { member, adopted } = mapped
  const observation = await observeChange(context, ledger.projectKey, member, {
    integrationRef: adopted.integrationRef,
    evidencePaths: ownershipEvidencePaths(adopted.map),
    plannedPaths: []
  })
  saveEvidence(ledger, member, observation)
  const change = {
    ...(ledger.openChange(member.workspaceId) ?? newChange(scope, member, input.title)),
    title: input.title,
    planned: input.changes,
    phase: 'plan' as const,
    candidate: null
  }
  return evaluate(scope, mapped, withImplementer(scope, change), observation, input.consult)
}

/** What ownership says about files someone is about to edit. Uses what was read before: it reads no
 *  file, saves nothing and asks nobody. */
export function reviewTargets(
  scope: ReviewScope,
  { workspaceId, paths }: { workspaceId: string; paths: string[] }
): Pick<ChangeReview, 'domains' | 'overlaps' | 'unconfigured' | 'asksOwners' | 'enforces'> & {
  /** The workspace's open change, whoever planned it. */
  change: Pick<ChangeReview, 'changeId' | 'title' | 'phase'> | null
} {
  const { ledger } = scope
  const mapped = mappedMember(scope, workspaceId)
  const { member, adopted } = mapped
  const baseline = ledger.latestBaseline(member.memberKey)
  const evidence =
    baseline && ledger.evidence(member.memberKey, baseline, ownershipEvidencePaths(adopted.map))
  const open = ledger.openChange(member.workspaceId)
  const change: Change = {
    ...(open ?? newChange(scope, member, UNPLANNED_TITLE)),
    planned: [{ id: 'targets', behavior: null, paths, contracts: [], newMechanism: null }],
    phase: 'plan',
    candidate: null
  }
  const assessed = assess(
    mapped,
    change,
    baseline && evidence
      ? {
          state: 'observed',
          change: { baseline, evidence, candidate: null, plannedFiles: [] }
        }
      : { state: 'unreadable', reason: 'baseline_unread' },
    ledger
  )
  const { domains, overlaps, unconfigured, asksOwners, enforces } = summarize(
    ledger,
    mapped,
    { ...change, requirements: assessed.requirements },
    assessed
  )
  return {
    domains,
    overlaps,
    unconfigured,
    asksOwners,
    enforces,
    change: open && { changeId: open.id, title: open.title, phase: open.phase }
  }
}

function saveEvidence(
  ledger: ProjectLedger,
  member: WorkspaceMember,
  observation: Observation
): void {
  if (observation.state === 'observed') {
    const { baseline, evidence } = observation.change
    ledger.saveEvidence(member.memberKey, baseline, evidence)
  }
}

export async function checkChange(
  scope: ReviewScope,
  target: { changeId?: string | undefined; workspaceId?: string | undefined; consult?: boolean }
): Promise<ChangeReview> {
  const { ledger, context, ports, caller } = scope
  const known = target.changeId ? ledger.changes.get(target.changeId) : null
  if (target.changeId && known?.status !== 'open') {
    throw new OwnershipRefusal('not_found', 'No open change has that ID in this project.')
  }
  const workspaceId = known?.workspaceId ?? target.workspaceId ?? caller.workspaceId
  if (!workspaceId) {
    throw new OwnershipRefusal('workspace_required', 'Say which workspace or change to check.')
  }
  const mapped = mappedMember(scope, workspaceId)
  const { member, adopted } = mapped
  const existing = known ?? ledger.openChange(member.workspaceId)
  const planned = existing?.planned.flatMap(({ paths }) => paths) ?? []
  const started = ports.now()
  const observation = await observeChange(context, ledger.projectKey, member, {
    integrationRef: adopted.integrationRef,
    evidencePaths: ownershipEvidencePaths(adopted.map),
    plannedPaths: [...new Set(planned)]
  })
  saveEvidence(ledger, member, observation)
  const observed = observation.state === 'observed' ? observation.change : null
  // Read again: the plan can have changed while Git was running.
  const change =
    ledger.openChange(member.workspaceId) ??
    withImplementer(scope, newChange(scope, member, UNPLANNED_TITLE))
  return evaluate(
    scope,
    mapped,
    {
      ...change,
      phase: 'diff',
      candidate: observed ? observed.candidate : change.candidate,
      checks: {
        count: change.checks.count + 1,
        milliseconds: change.checks.milliseconds + Math.max(0, ports.now() - started)
      }
    },
    observation,
    target.consult ?? true
  )
}

/** Asks about whatever is still open. With consultation off, or an objection, a person decides. */
export async function consultOn(
  scope: ReviewScope,
  input: {
    changeId: string
    /** Without any, every domain that still needs a decision. */
    domains?: string[] | undefined
    context?: string | undefined
  }
): Promise<ReturnType<typeof consultationSummary>[]> {
  const { ledger, ports } = scope
  const change = ledger.changes.get(input.changeId)
  if (change?.status !== 'open') {
    throw new OwnershipRefusal('not_found', 'No open change has that ID in this project.')
  }
  const mapped = mappedMember(scope, change.workspaceId)
  const mine = () => ledger.consultations.where('changeId', change.id)
  const current = currentGuidance(mapped.adopted.map)
  for (const requirement of change.requirements) {
    if (input.domains && !input.domains.includes(requirement.domain)) {
      continue
    }
    const consultations = mine()
    if (!coverageOf(requirement, change, ledger.rules.list(), consultations, current).covered) {
      const domain = mapped.domains.find(({ id }) => id === requirement.domain)
      const answered = consultations.some(
        (entry) =>
          entry.basis === requirement.basis &&
          entry.domain === requirement.domain &&
          entry.state === 'settled'
      )
      const toPerson =
        !ledger.settings().automaticConsultation ||
        answered ||
        needsAPerson(change, requirement, domain)
      ask(scope, mapped, change, requirement, toPerson, input.context)
    }
  }
  await advanceConsultations(ledger, ports, change.id)
  return mine().filter(isOpen).map(consultationSummary)
}

export function consultationSummary(entry: Consultation) {
  const { id, changeId, domain, phase, state, answerBy, outcome, constraints, deadlineAt } = entry
  const { overdue, blocked, escalation, decisionId, answeredBy } = entry
  return {
    id,
    changeId,
    domain,
    phase,
    state,
    answerBy,
    outcome,
    constraints,
    deadlineAt,
    overdue,
    blocked,
    escalation,
    decisionId,
    answeredBy
  }
}
