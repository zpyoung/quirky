import { digestOf } from '../content-digest'
import type { IndexedCode } from './indexed-code'
import { MAPPING_LIMITS, type LinkView, type ObligationStatus } from './mapping-contract'
import {
  evaluate,
  linkView,
  obligationStatus,
  otherLinks,
  type Approved,
  type EvaluatedLink
} from './mapping-currency'
import type { StoredMapping } from './mapping-store'
import { ApprovedObligations, type Obligation } from './obligations'
import type { ApprovedScope } from './requirement-provider'

/** What needs a decision comes last to be cut from a long list, and what was refused first. */
const ORDER = ['confirmed', 'proposed', 'unresolved', 'stale', 'unavailable', 'rejected']

type ShownLinks = { links: LinkView[]; linksOmitted: number }

export type RequirementRow = ShownLinks & {
  id: string
  requirementId: string
  scenarioId: string | null
} & ObligationStatus &
  (
    | ({ is: 'obligation' } & Omit<Obligation, 'id' | 'digest'>)
    /** Links whose scenario or requirement the owner no longer approves. */
    | { is: 'orphan' }
  )

export async function evaluateLinks(
  mappings: readonly StoredMapping[],
  approved: Approved,
  code: IndexedCode | null
): Promise<EvaluatedLink[]> {
  const links: EvaluatedLink[] = []
  for (const mapping of mappings) {
    links.push(evaluate(mapping, approved, code))
    await code?.budget.breathe()
  }
  return links
}

function shownLinks(links: readonly EvaluatedLink[]): ShownLinks {
  const others = otherLinks(links)
  const sorted = links.toSorted(
    (a, b) => ORDER.indexOf(a.status.status) - ORDER.indexOf(b.status.status)
  )
  return {
    links: sorted.slice(0, MAPPING_LIMITS.shownLinks).map((link) => linkView(link, others)),
    linksOmitted: Math.max(0, links.length - MAPPING_LIMITS.shownLinks)
  }
}

/** One row with every link of it, of which the row lists only some. */
export type LinkedRow = { row: RequirementRow; links: EvaluatedLink[] }

/**
 * Every obligation of one objective with the links that name it, then the links whose scenario is no
 * longer approved. Null links mean that their file can't be read.
 */
export async function linkedRows(
  scope: ApprovedScope,
  stored: readonly StoredMapping[] | null,
  code: IndexedCode | null
): Promise<LinkedRow[]> {
  const obligations = new ApprovedObligations(scope)
  const approved = { obligations, sourceDigest: scope.sourceDigest }
  const links = await evaluateLinks(stored ?? [], approved, code)
  const state = { indexed: code !== null, mappings: stored !== null }

  const rows = obligations.list.map(({ digest: _digest, ...obligation }): LinkedRow => {
    const own = links.filter(({ mapping }) => obligations.isFor(mapping, obligation))
    const row: RequirementRow = {
      is: 'obligation',
      ...obligation,
      requirementId: obligation.requirement.id,
      scenarioId: obligation.scenario?.id ?? null,
      ...obligationStatus(own, state),
      ...shownLinks(own)
    }
    return { row, links: own }
  })
  const left = Map.groupBy(
    links.filter(({ mapping }) => obligations.find(mapping) === null),
    ({ mapping }) =>
      digestOf([mapping.scenarioId === null, mapping.scenarioId ?? mapping.requirementId])
  )
  const orphans = [...left.values()].map((own): LinkedRow => {
    const { requirementId, scenarioId } = own.at(-1)!.mapping
    const standing = obligations.standingOf(own.at(-1)!.mapping)
    const row: RequirementRow = {
      is: 'orphan',
      id: digestOf(['orphan', requirementId, scenarioId]),
      requirementId,
      scenarioId,
      ...(standing.state === 'gone'
        ? { status: 'stale' as const, reason: standing.reason }
        : { status: 'unresolved' as const, reason: 'limit_reached' as const }),
      ...shownLinks(own)
    }
    return { row, links: own }
  })
  return [...rows, ...orphans]
}

export async function requirementRows(
  ...asked: Parameters<typeof linkedRows>
): Promise<RequirementRow[]> {
  return (await linkedRows(...asked)).map(({ row }) => row)
}
