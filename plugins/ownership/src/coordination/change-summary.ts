import type { ProjectCatalog } from '@quirky/plugin-sdk'
import { domainNotes } from '../consultation/owner-briefing'
import { resolveWorkspace } from '../repository/workspace-members'
import type { Change, Requirement } from '../store/ownership-records'
import type { ProjectLedger } from '../store/project-ledger'
import { writesOf, type ChangeRequirements, type OtherWork } from './change-requirements'
import {
  coverageOf,
  currentGuidance,
  finalConsultation,
  type Coverage
} from './requirement-coverage'
import type { MappedWorkspace } from './review-scope'

export type DomainReview = {
  domain: string
  label: string
  enforced: boolean
  /** Path prefixes ending in `/`, or exact files. */
  roots: string[]
  requirement: Requirement
  coverage: Coverage
  constraints: string[]
  consultation: {
    id: string
    state: string
    answerBy: string
    outcome: string | null
    deadlineAt: number
    overdue: boolean
    blocked: string | null
  } | null
}
export type ChangeReview = {
  changeId: string
  title: string
  phase: 'plan' | 'diff'
  workspaceId: string
  map: { id: string; revision: number; sourceRevision: string }
  candidate: { base: string; head: string; tree: string } | null
  /** Why the real changes couldn't be read. The domains below are then the last known ones. */
  unverified: string | null
  domains: DomainReview[]
  behaviors: ChangeRequirements['answers']
  consumes: string[]
  unconfigured: string[]
  /** Other open changes with files in common, whoever was first. */
  overlaps: { changeId: string; title: string; workspaceId: string; paths: string[] }[]
  /** An enforced domain is uncovered, or the change couldn't be read. */
  held: boolean
  /** What enforcing every domain would have held. */
  wouldHold: { domain: string; reasons: string[] }[]
  /** Whether a question starts an owner. If not, it goes to a person. */
  asksOwners: boolean
  /** Whether any domain here has enforcement on, touched or not. */
  enforces: boolean
}

export function otherWork(
  ledger: ProjectLedger,
  change: Change
): (OtherWork & { change: Change })[] {
  return ledger.changes
    .where('status', 'open')
    .filter((other) => other.id !== change.id && other.memberKey === change.memberKey)
    .map((other) => ({
      change: other,
      changeId: other.id,
      workspaceId: other.workspaceId,
      writes: writesOf(other.requirements),
      paths: [
        ...new Set([
          ...other.planned.flatMap(({ paths }) => paths),
          ...(other.candidate?.files.map(({ path }) => path) ?? [])
        ])
      ]
    }))
}

/** The first open change to edit a behavior writes it; later ones wait or ask. */
export function wasFirst(other: Change, change: Change): boolean {
  return other.createdAt === change.createdAt
    ? other.id < change.id
    : other.createdAt < change.createdAt
}

export function summarize(
  ledger: ProjectLedger,
  mapped: MappedWorkspace,
  change: Change,
  assessed: ChangeRequirements
): ChangeReview {
  const { adopted, domains, member } = mapped
  const current = currentGuidance(adopted.map)
  const rules = ledger.rules.list()
  const consultations = ledger.consultations.where('changeId', change.id)
  const mechanisms = new Map(adopted.map.mechanisms.map((entry) => [entry.id, entry]))
  const reviews = change.requirements.flatMap((requirement): DomainReview[] => {
    const domain = domains.find(({ id }) => id === requirement.domain)
    if (!domain) {
      return []
    }
    const asked = consultations.filter(
      (entry) => entry.domain === domain.id && entry.delegatedFrom === null
    )
    const latest = asked.findLast((entry) => entry.basis === requirement.basis)
    const consultation = latest ? finalConsultation(latest, consultations) : null
    const named = new Set(requirement.items.flatMap(({ mechanism }) => mechanism ?? []))
    return [
      {
        domain: domain.id,
        label: domain.label,
        enforced: domain.enforced,
        roots: domain.roots,
        requirement,
        coverage: coverageOf(requirement, change, rules, consultations, current),
        constraints: [
          // What was agreed for this change comes first, since a reader may cut the list short.
          ...new Set([
            ...asked
              .toReversed()
              .flatMap((entry) => finalConsultation(entry, consultations).constraints),
            ...[...named].flatMap((id) => mechanisms.get(id)?.constraints ?? []),
            ...domainNotes(ledger, domain.id, member.memberKey)
              .filter((note) => note.kind === 'invariant' && !note.stale)
              .map(({ text }) => text)
          ])
        ],
        consultation: consultation && {
          id: consultation.id,
          state: consultation.state,
          answerBy: consultation.answerBy,
          outcome: consultation.outcome,
          deadlineAt: consultation.deadlineAt,
          overdue: consultation.overdue,
          blocked: consultation.blocked
        }
      }
    ]
  })
  const mine = new Set([
    ...change.planned.flatMap(({ paths }) => paths),
    ...(change.candidate?.files.map(({ path }) => path) ?? [])
  ])
  const wouldHold = [
    ...(change.unverified ? [{ domain: '*', reasons: [`unread:${change.unverified}`] }] : []),
    ...reviews
      .filter(({ coverage }) => !coverage.covered)
      .map(({ domain, coverage }) => ({ domain, reasons: coverage.reasons }))
  ]
  return {
    changeId: change.id,
    title: change.title,
    phase: change.phase,
    workspaceId: change.workspaceId,
    map: {
      id: adopted.map.id,
      revision: adopted.map.revision,
      sourceRevision: adopted.map.sourceRevision
    },
    candidate: change.candidate && {
      base: change.candidate.base,
      head: change.candidate.head,
      tree: change.candidate.tree
    },
    unverified: change.unverified,
    domains: reviews,
    behaviors: assessed.answers,
    consumes: assessed.consumes,
    unconfigured: assessed.unconfigured,
    overlaps: otherWork(ledger, change).flatMap(({ change: other, paths }) => {
      const shared = paths.filter((path) => mine.has(path))
      return shared.length > 0
        ? [
            {
              changeId: other.id,
              title: other.title,
              workspaceId: other.workspaceId,
              paths: shared
            }
          ]
        : []
    }),
    held:
      (change.unverified !== null && domains.some(({ enforced }) => enforced)) ||
      reviews.some(({ enforced, coverage }) => enforced && !coverage.covered),
    wouldHold,
    asksOwners: ledger.settings().automaticConsultation,
    enforces: domains.some(({ enforced }) => enforced)
  }
}

/** The last known state of a change, for display. Reads no files. */
export function storedReview(
  ledger: ProjectLedger,
  catalog: ProjectCatalog,
  change: Change
): ChangeReview | null {
  const adopted = ledger.adoptedMap(change.memberKey)
  const member = resolveWorkspace(catalog, ledger.projectKey, change.workspaceId)
  if (!adopted || !member) {
    return null
  }
  const domains = ledger.settings().domains.filter((entry) => entry.memberKey === change.memberKey)
  return summarize(ledger, { member, adopted, domains }, change, {
    requirements: change.requirements,
    answers: [],
    consumes: [],
    unconfigured: []
  })
}
