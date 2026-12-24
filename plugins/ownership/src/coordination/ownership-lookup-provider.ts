import type { ProjectCatalog } from '@quirky/plugin-sdk'
import { ownershipEvidencePaths } from '@quirky/plugin-sdk/ownership'
import {
  ownershipLookupQuery,
  ownershipLookupResult,
  type OwnershipLookupResult
} from '../contracts/ownership-lookup-v1'
import { memberKeys } from '../repository/workspace-members'
import type { ProjectLedger } from '../store/project-ledger'
import { domainOf } from './change-requirements'
import { digestOf, lookupAt } from './mapped-guidance'
import { currentGuidance, isAgreement, isCurrent } from './requirement-coverage'

const DENIED = { version: 1, status: 'denied' } as const

/** Answers from the map and evidence this host already read. It asks nobody and changes nothing. */
export function answerLookup(
  ledger: ProjectLedger,
  catalog: ProjectCatalog,
  rawInput: unknown
): OwnershipLookupResult {
  const parsed = ownershipLookupQuery.safeParse(rawInput)
  if (!parsed.success) {
    return { version: 1, status: 'unavailable', reason: 'malformed_query' }
  }
  const { memberKey, commit, changes } = parsed.data
  const members = memberKeys(catalog, ledger.projectKey)
  const adopted = members.includes(memberKey) ? ledger.adoptedMap(memberKey) : null
  if (!adopted) {
    return DENIED
  }
  const { map } = adopted
  const baseline = commit ?? ledger.latestBaseline(memberKey)
  const evidence = baseline && ledger.evidence(memberKey, baseline, ownershipEvidencePaths(map))
  if (!baseline || !evidence) {
    return { version: 1, status: 'unavailable', reason: 'baseline_unread' }
  }
  const answer = lookupAt(map, baseline, evidence, changes)
  if (!answer) {
    return { version: 1, status: 'unavailable', reason: 'malformed_query' }
  }
  const domains = ledger.settings().domains.filter((entry) => entry.memberKey === memberKey)
  const current = currentGuidance(map)
  const owned = new Map(
    changes.map((change) => {
      const named = answer.changes
        .find(({ id }) => id === change.id)
        ?.matches.map(({ mechanism }) => map.mechanisms.find(({ id }) => id === mechanism)?.domain)
      const byPath = change.paths.map((path) => domainOf(domains, path)?.id)
      const ids = new Set([...(named ?? []), ...byPath])
      return [change.id, domains.filter(({ id }) => ids.has(id))]
    })
  )
  const involved = new Set([...owned.values()].flat().map(({ id }) => id))
  const mechanismIds = new Set(answer.mechanisms.map(({ id }) => id))
  const answered = answer.changes.map(({ id, status, matches }) => ({
    id,
    status,
    matches,
    owners: (owned.get(id) ?? []).map(({ id: domain, label }) => ({ domain, label }))
  }))
  const references = [
    ...answer.mechanisms.map(({ domain, reviewRule }) => ({
      kind: 'review-rule',
      id: reviewRule.id,
      domain,
      text: reviewRule.text
    })),
    ...ledger.rules
      .list()
      .filter(
        (rule) =>
          rule.state === 'active' && involved.has(rule.domain) && isCurrent(rule.basis, current)
      )
      .map(({ id, domain, text }) => ({ kind: 'rule', id, domain, text })),
    ...ledger.consultations
      .list()
      .filter(
        (entry) =>
          isAgreement(entry) &&
          entry.agreed.some(({ mechanism }) => mechanismIds.has(mechanism)) &&
          isCurrent(entry.agreed, current)
      )
      .map(({ id, domain }) => ({ kind: 'decision', id, domain, text: null }))
  ].slice(-200)
  return ownershipLookupResult.parse({
    version: 1,
    status: 'answered',
    basis: {
      map: { id: map.id, revision: map.revision, sourceRevision: map.sourceRevision },
      commit: baseline,
      grant: digestOf([ledger.projectKey, members.toSorted()]),
      records: digestOf([answered.map(({ owners }) => owners), references])
    },
    changes: answered,
    mechanisms: answer.mechanisms,
    references
  })
}
