import { functionsIn, nameOf } from '../behavior/function-matching'
import { MAX_RUNS, readableRuns } from '../check-proposal/test-evidence'
import { isOfThisAnalyzer, lookUp, type PinnedIndex } from '../flow/pinned-index'
import { placeOf, unnumbered, type IndexedCode } from '../mapping/indexed-code'
import type { CurrentPlace } from '../mapping/mapping-contract'
import { evaluate, type Approved } from '../mapping/mapping-currency'
import type { StoredMapping } from '../mapping/mapping-store'
import type { DescribedApproval } from '../observation/observation-contract'
import type { RunBinding } from '../observation/run-binding'
import { buildRefusal } from '../observed-flow/match-queries'
import { THIS_HOST } from '../refresh/index-request'
import type { GenerationRecord } from '../store/index-generation'
import type { IndexStore } from '../store/index-store'

export type ComparableRun = {
  approvalId: string
  binding: RunBinding
  /** An index of the build the run names, or null when this host has none. */
  index: PinnedIndex | null
  /** Null when no index of its build is there to say so. */
  about: 'this_index' | 'before' | 'another_version' | null
}

/** The indexes a question is about. */
export type AskedIndexes = { asked: PinnedIndex; before: PinnedIndex | null }

/** Whether two indexes were made from the same files, as far as they were captured. */
function haveSameSource(a: GenerationRecord, b: GenerationRecord): boolean {
  const isWhole = ({ coverage, within }: GenerationRecord) =>
    coverage.source.state === 'complete' && within === null
  return (
    a.id === b.id ||
    (a.source.manifestDigest === b.source.manifestDigest && isWhole(a) && isWhole(b))
  )
}

const isIndexOf = (binding: RunBinding, record: GenerationRecord): boolean =>
  record.within === null &&
  isOfThisAnalyzer(record) &&
  buildRefusal(record.source, binding) === null

function aboutOf(index: PinnedIndex, { asked, before }: AskedIndexes): ComparableRun['about'] {
  return haveSameSource(index.record, asked.record)
    ? 'this_index'
    : before && haveSameSource(index.record, before.record)
      ? 'before'
      : 'another_version'
}

/**
 * The runs of a workspace that a question compares: those of the asked index, then those of the one
 * before it, then the latest. The owner can end each of them at any time.
 */
export function comparableRuns(
  approvals: readonly DescribedApproval[],
  indexes: AskedIndexes,
  store: IndexStore,
  projectKey: string
): { runs: ComparableRun[]; omitted: number } {
  const { asked, before } = indexes
  const stored = store.generationsOf(THIS_HOST, projectKey)
  const indexOf = (binding: RunBinding): PinnedIndex | null => {
    const known = [asked, before].find((one) => one && isIndexOf(binding, one.record))
    const other = known ? null : stored.find((record) => isIndexOf(binding, record))
    return known ?? (other ? lookUp(store, projectKey, { generationId: other.id }) : null)
  }
  const runs = readableRuns(approvals, asked.record.source.workspaceId).map(
    ({ approvalId, binding }): ComparableRun => {
      const index = indexOf(binding)
      return { approvalId, binding, index, about: index && aboutOf(index, indexes) }
    }
  )
  const ranked = [
    ...runs.filter(({ about }) => about === 'this_index'),
    ...runs.filter(({ about }) => about === 'before'),
    ...runs.filter(({ about }) => about === 'another_version' || about === null)
  ]
  return { runs: ranked.slice(0, MAX_RUNS), omitted: Math.max(0, ranked.length - MAX_RUNS) }
}

export type LinkedFunction = {
  now: CurrentPlace
  /** A person confirmed the rule for other code under this name. */
  confirmedForEarlierCode: boolean
}
export type FunctionDoubt = 'code_not_found' | 'code_ambiguous' | 'limit_reached'

/** The function of a rule in the build of one run. Drift is in changed code, so that counts too. */
export function linkedFunction(
  mapping: StoredMapping,
  approved: Approved,
  code: IndexedCode
): LinkedFunction | FunctionDoubt {
  const { status, alternatives } = evaluate(mapping, approved, code)
  const now = alternatives[0]?.now
  if (status.status === 'confirmed' && now) {
    return { now, confirmedForEarlierCode: false }
  }
  if (status.status === 'unresolved') {
    return status.reason === 'limit_reached'
      ? 'limit_reached'
      : status.reason === 'several_candidates'
        ? 'code_ambiguous'
        : 'code_not_found'
  }
  const [stored] = mapping.alternatives
  if (status.status !== 'stale' || status.reason !== 'code_changed' || stored?.is !== 'function') {
    return 'code_not_found'
  }
  const { path, symbol } = stored.at
  const [named, ...others] = functionsIn(code.modules.at(path)).filter(
    (node) => unnumbered(nameOf(node)) === symbol
  )
  // A number follows the position in the file, so `symbol` with one can be another function now.
  return named && others.length === 0
    ? { now: placeOf(named), confirmedForEarlierCode: true }
    : 'code_ambiguous'
}
