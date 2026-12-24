import type { Consultation, Domain, Note } from '../store/ownership-records'
import type { ProjectLedger } from '../store/project-ledger'
import { currentGuidance, isCurrent } from '../coordination/requirement-coverage'
import { writesOf } from '../coordination/change-requirements'

const DECISION_LIMIT = 30
const NOTE_KINDS: Note['kind'][] = ['invariant', 'decision', 'failure', 'constraint']
const NOTE_LIMIT = 100

/** Notes written for guidance that has since changed are kept and marked. */
export function domainNotes(
  ledger: ProjectLedger,
  domainId: string,
  memberKey: string
): (Note & { stale: boolean })[] {
  const current = currentGuidance(ledger.adoptedMap(memberKey)?.map ?? null)
  const notes = ledger.notes.list().filter(({ domain }) => domain === domainId)
  // Each answer adds constraints, which must not push an invariant out.
  return NOTE_KINDS.flatMap((kind) =>
    notes.filter((note) => note.kind === kind).slice(-NOTE_LIMIT)
  ).map((note) => ({ ...note, stale: note.basis !== null && !isCurrent([note.basis], current) }))
}

/** Everything a new session needs to pick up where an earlier owner left off. */
export function ownerBriefing(ledger: ProjectLedger, domain: Domain, memberKey: string) {
  const adopted = ledger.adoptedMap(memberKey)
  const current = currentGuidance(adopted?.map ?? null)
  const mechanisms = adopted?.map.mechanisms.filter((entry) => entry.domain === domain.id) ?? []
  const owned = new Set(mechanisms.map(({ id }) => id))
  const open = ledger.changes
    .where('status', 'open')
    .filter((change) => change.memberKey === memberKey)
  const work = open.flatMap((change) => {
    const mine = change.requirements.filter((requirement) => requirement.domain === domain.id)
    const writes = writesOf(change.requirements).filter((id) => owned.has(id))
    return mine.length > 0 || writes.length > 0
      ? [
          {
            changeId: change.id,
            title: change.title,
            workspaceId: change.workspaceId,
            phase: change.phase,
            writes,
            paths: [...new Set(mine.flatMap(({ items }) => items.flatMap(({ paths }) => paths)))]
          }
        ]
      : []
  })
  return {
    domain,
    map: adopted && {
      id: adopted.map.id,
      revision: adopted.map.revision,
      sourceRevision: adopted.map.sourceRevision
    },
    mechanisms: mechanisms.map(
      ({ id, behavior, revision, authority, constraints, reviewRule }) => ({
        id,
        behavior,
        revision,
        modules: authority.modules.map(({ path }) => path),
        provider: authority.provider,
        constraints,
        reviewRule
      })
    ),
    rules: ledger.rules
      .list()
      .filter((rule) => rule.domain === domain.id && rule.state !== 'retired')
      .map((rule) => ({ ...rule, stale: !isCurrent(rule.basis, current) })),
    notes: domainNotes(ledger, domain.id, memberKey),
    decisions: ledger.consultations
      .list()
      .filter((entry) => entry.domain === domain.id)
      .slice(-DECISION_LIMIT)
      .map((entry) => ({
        id: entry.id,
        changeId: entry.changeId,
        phase: entry.phase,
        state: entry.state,
        title: entry.question.title,
        outcome: entry.outcome,
        constraints: entry.constraints,
        note: entry.note,
        answeredBy: entry.answeredBy,
        settledAt: entry.settledAt,
        stale: !isCurrent(entry.agreed, current)
      })),
    openWork: work,
    /** The same behavior being written in more than one place. */
    conflicts: [...owned].flatMap((mechanism) => {
      const writers = work.filter(({ writes }) => writes.includes(mechanism))
      return writers.length > 1
        ? [
            {
              mechanism,
              changes: writers.map(({ changeId, workspaceId }) => ({ changeId, workspaceId }))
            }
          ]
        : []
    })
  }
}

/** Points at stored records instead of repeating them. It carries no key, transcript or opinion. */
export function wakePrompt(
  ledger: ProjectLedger,
  consultation: Consultation,
  domain: Domain
): string {
  const { projectKey } = ledger
  const input = JSON.stringify({ domain: domain.id, consultationId: consultation.id })
  return [
    `You own the ${domain.label} domain in this project. A change needs your decision.`,
    '',
    consultation.question.title,
    consultation.question.body,
    '',
    'First read your earlier decisions, rules and open work:',
    `quirky plugin call quirky.ownership ownership_resume --project ${projectKey} --input '${input}' --json`,
    '',
    'Then read the code the question names and answer once with ownership_answer:',
    'approve, constrain (list the constraints), delegate (name the domain), take, challenge or escalate.',
    'Say why in one or two sentences. Do not edit files in this workspace; another agent is working in it.',
    'Reading only the question is not enough to approve. If you cannot tell, escalate.'
  ].join('\n')
}
