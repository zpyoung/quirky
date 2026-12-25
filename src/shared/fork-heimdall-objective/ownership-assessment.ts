import type {
  OwnershipAnswer,
  OwnershipChange,
  OwnershipMatch
} from '../../packages/plugin-sdk/ownership'
import {
  OWNERSHIP_FINDING_PATHS_MAX,
  type DeclaredOwnership,
  type OwnershipDeclaration,
  type OwnershipFinding,
  type OwnershipFindingCode,
  type OwnershipMechanismEvidence
} from './ownership-review-types'
import { objectivePathMatchesTerritory, type ObjectivePlanTask } from './plan-schema'

/** The most files one change may carry in a provider's lookup. */
const UNPLANNED_CHANGE_PATHS = 1_000
const LISTED_PATHS = 5

export type OwnershipTask = Pick<
  ObjectivePlanTask,
  'taskKey' | 'deps' | 'declaredPaths' | 'territory'
>
export type OwnershipClaim = {
  change: OwnershipChange
  /** Null for files the integrated diff changed outside every planned path. */
  taskKey: string | null
  declared: DeclaredOwnership | null
}
type Answered = Extract<OwnershipAnswer, { status: 'answered' }>
export type AnsweredOwnership = Pick<Answered, 'changes' | 'mechanisms'>

const FINDING_LEVEL: Record<OwnershipFindingCode, OwnershipFinding['level']> = {
  'duplicate-writer': 'objection',
  'second-writer': 'objection',
  'stale-mapping': 'question',
  'ambiguous-behavior': 'question',
  'paths-unknown': 'question',
  'new-mechanism': 'question',
  'missing-dependency': 'question',
  'owner-unavailable': 'question',
  'ownership-unknown': 'question',
  'declaration-unreadable': 'question',
  'undeclared-plan': 'question',
  'unplanned-writer': 'question',
  'unreviewed-writer': 'question',
  'unneeded-dependency': 'note',
  'unlisted-paths': 'note',
  unmapped: 'note',
  'undeclared-writer': 'note',
  sanctioned: 'note',
  'unplanned-paths': 'note',
  'mapping-changed': 'note'
}

export function ownershipFinding(
  code: OwnershipFindingCode,
  detail: string,
  fields: Partial<Omit<OwnershipFinding, 'code' | 'level' | 'detail'>> = {}
): OwnershipFinding {
  return {
    code,
    level: FINDING_LEVEL[code],
    behavior: null,
    mechanism: null,
    rationale: null,
    subject: null,
    detail: detail.slice(0, 2_000),
    ...fields,
    taskKeys: [...new Set(fields.taskKeys)].sort(),
    paths: [...new Set(fields.paths)].sort().slice(0, OWNERSHIP_FINDING_PATHS_MAX)
  }
}

function listPaths(paths: readonly string[]): string {
  const shown = paths.slice(0, LISTED_PATHS).join(', ')
  return paths.length > LISTED_PATHS ? `${shown} and ${paths.length - LISTED_PATHS} more` : shown
}

/**
 * Turns a plan, or a plan and its integrated diff, into lookup changes. With `changedPaths`, every
 * change keeps only files that really changed and the rest are unplanned.
 */
export function ownershipClaims(args: {
  tasks: readonly OwnershipTask[]
  declaration: OwnershipDeclaration | null
  changedPaths: readonly string[] | null
}): OwnershipClaim[] {
  const { tasks, changedPaths } = args
  const changed = changedPaths && new Set(changedPaths)
  const byKey = new Map(tasks.map((task) => [task.taskKey, task]))
  const planned = new Set<string>()
  const claims: OwnershipClaim[] = []
  const add = (
    taskKey: string,
    paths: readonly string[],
    declared: DeclaredOwnership | null
  ): void => {
    const actual = changed ? paths.filter((path) => changed.has(path)) : [...paths]
    for (const path of paths) {
      planned.add(path)
    }
    if (actual.length === 0 && (changed || declared === null)) {
      return
    }
    claims.push({
      taskKey,
      declared,
      change: {
        id: `c${claims.length}`,
        behavior: declared?.behavior ?? null,
        paths: actual,
        contracts: declared?.contracts ?? [],
        newMechanism:
          declared?.role === 'new' && declared.rationale ? { rationale: declared.rationale } : null
      }
    })
  }

  const declarations = args.declaration?.changes ?? []
  const plannedAnywhere = new Set([
    ...tasks.flatMap((task) => task.declaredPaths ?? []),
    ...declarations.flatMap(({ paths }) => paths ?? [])
  ])
  const declaredPaths = new Map<string, Set<string>>()
  for (const declared of declarations) {
    const task = byKey.get(declared.taskKey)
    if (!task) {
      continue
    }
    const isOnlyOne = declarations.filter(({ taskKey }) => taskKey === task.taskKey).length === 1
    // An amendment can move a task to other files without touching what it declared.
    const named = [
      ...new Set([
        ...(declared.paths ?? []),
        ...(isOnlyOne || !declared.paths ? (task.declaredPaths ?? []) : [])
      ])
    ]
    const { territory } = task
    // A writer built in another file than the plan named is still that writer.
    const isElsewhere =
      changed !== null &&
      declared.role !== 'consumer' &&
      named.length > 0 &&
      !named.some((path) => changed.has(path))
    const paths = isElsewhere
      ? [...changed].filter(
          (path) =>
            !plannedAnywhere.has(path) &&
            (!territory || objectivePathMatchesTerritory(path, territory))
        )
      : named.length === 0 && changedPaths
        ? changedPaths.filter((path) => objectivePathMatchesTerritory(path, territory ?? []))
        : named
    declaredPaths.set(
      declared.taskKey,
      new Set([...(declaredPaths.get(declared.taskKey) ?? []), ...paths])
    )
    add(declared.taskKey, paths, declared)
  }
  for (const { taskKey, declaredPaths: taskPaths } of tasks) {
    const covered = declaredPaths.get(taskKey)
    add(
      taskKey,
      (taskPaths ?? []).filter((path) => !covered?.has(path)),
      null
    )
  }
  const unplanned = (changedPaths ?? []).filter((path) => !planned.has(path))
  for (let start = 0; start < unplanned.length; start += UNPLANNED_CHANGE_PATHS) {
    claims.push({
      taskKey: null,
      declared: null,
      change: {
        id: `unplanned-${start / UNPLANNED_CHANGE_PATHS}`,
        behavior: null,
        paths: unplanned.slice(start, start + UNPLANNED_CHANGE_PATHS),
        contracts: [],
        newMechanism: null
      }
    })
  }
  return claims
}

function dependencyReach(tasks: readonly OwnershipTask[]): (from: string, to: string) => boolean {
  const deps = new Map(tasks.map((task) => [task.taskKey, task.deps]))
  return (from, to) => {
    const seen = new Set<string>()
    const pending = [...(deps.get(from) ?? [])]
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      if (next === to) {
        return true
      }
      if (!seen.has(next)) {
        seen.add(next)
        pending.push(...(deps.get(next) ?? []))
      }
    }
    return false
  }
}

type Claimed = OwnershipClaim & { taskKey: string; declared: DeclaredOwnership }
type MatchedClaim = { claim: OwnershipClaim; match: OwnershipMatch }

function isClaimed(claim: OwnershipClaim): claim is Claimed {
  return claim.taskKey !== null && claim.declared !== null
}

/** Tasks that edit the same writer one after another hand it over; they do not duplicate it. */
function independentWriters(
  claims: readonly OwnershipClaim[],
  reaches: (from: string, to: string) => boolean
): OwnershipClaim[] {
  const areApart = ({ taskKey: left }: OwnershipClaim, { taskKey: right }: OwnershipClaim) =>
    left !== right &&
    (left === null || right === null || !(reaches(left, right) || reaches(right, left)))
  const independent = claims.filter((claim) => claims.some((other) => areApart(claim, other)))
  return independent.length > 0 ? independent : claims.slice(0, 1)
}

function claimScope(
  claims: readonly OwnershipClaim[]
): Pick<OwnershipFinding, 'taskKeys' | 'paths' | 'rationale'> {
  const rationales = claims.flatMap(({ change }) => change.newMechanism?.rationale ?? [])
  return {
    taskKeys: claims.flatMap(({ taskKey }) => taskKey ?? []),
    paths: claims.flatMap(({ change }) => change.paths),
    rationale: rationales.length > 0 ? rationales.join('\n') : null
  }
}

function mechanismFindings(
  mechanism: AnsweredOwnership['mechanisms'][number],
  matched: readonly MatchedClaim[],
  reaches: (from: string, to: string) => boolean
): OwnershipFinding[] {
  const reference = { id: mechanism.id, revision: mechanism.revision }
  const findings: OwnershipFinding[] = []
  const report = (
    code: OwnershipFindingCode,
    detail: string,
    claims: readonly OwnershipClaim[]
  ): void => {
    if (claims.length > 0) {
      findings.push(
        ownershipFinding(code, detail, {
          mechanism: reference,
          behavior: mechanism.id,
          ...claimScope(claims)
        })
      )
    }
  }
  const having = (test: (entry: MatchedClaim) => boolean): OwnershipClaim[] =>
    matched.filter(test).map(({ claim }) => claim)
  const isNamed = ({ claim, match }: MatchedClaim): boolean =>
    claim.declared !== null && match.via.includes('behavior')
  const isStale = ({ match }: MatchedClaim): boolean =>
    match.reasons.includes('mapping_stale') || match.reasons.includes('contract_version_changed')
  const isAmbiguous = ({ match }: MatchedClaim): boolean =>
    match.reasons.includes('behavior_ambiguous')

  const writerPaths = mechanism.authority.modules.map(({ path }) => path)
  const existing = `${mechanism.id} (${mechanism.behavior}) in ${listPaths(writerPaths)}`
  const competing = having(({ match }) => match.relation === 'competing')
  const writers = having(
    (entry) =>
      isNamed(entry) &&
      !isAmbiguous(entry) &&
      (entry.match.relation === 'writer' ||
        (isStale(entry) && entry.claim.declared?.role !== 'consumer'))
  )
  const implementing = [...competing, ...independentWriters(writers, reaches)]
  if (new Set(implementing.map(({ taskKey }) => taskKey)).size > 1) {
    report(
      'duplicate-writer',
      `More than one task implements ${existing}. Keep one writer and make the others its consumers.`,
      implementing
    )
  } else {
    const outdated = matched.find(
      ({ claim, match }) => competing.includes(claim) && match.exception?.state === 'outdated'
    )
    report(
      'second-writer',
      `This would be a second implementation of ${existing}.${outdated ? ` Exception ${outdated.match.exception?.id} was approved for an earlier revision.` : ''} Use the existing one, or have its owner accept the exception.`,
      competing
    )
  }
  const stale = matched.filter(isStale)
  if (stale.some(({ claim }) => claim.declared !== null)) {
    const files = mechanism.freshness.reasons.map(({ path }) => path)
    report(
      'stale-mapping',
      `The mapping of ${existing} is out of date${files.length > 0 ? ` for ${listPaths(files)}` : ''}. Read the code before relying on it.`,
      stale.map(({ claim }) => claim)
    )
  }
  report(
    'paths-unknown',
    `The plan names ${existing} but no files or contract, so writer and consumer can't be told apart.`,
    having(({ match }) => match.reasons.includes('paths_unknown'))
  )
  report(
    'sanctioned',
    `An approved exception to ${existing} covers these files: ${[...new Set(matched.flatMap(({ match }) => (match.exception?.state === 'current' ? match.exception.id : [])))].join(', ')}.`,
    having(({ match }) => match.relation === 'sanctioned')
  )
  report(
    'unlisted-paths',
    `This names ${existing} and has files the mapping doesn't list. Compare them with the writer.`,
    having(({ match }) => match.reasons.includes('unlisted_paths'))
  )
  const touchesWriter = ({ claim }: MatchedClaim): boolean =>
    claim.change.paths.some((path) => writerPaths.includes(path))
  report(
    'undeclared-writer',
    `This edits the writer of ${existing} without saying so.`,
    having((entry) => entry.claim.taskKey !== null && !isNamed(entry) && touchesWriter(entry))
  )
  report(
    'unplanned-writer',
    `The integrated diff changes the writer of ${existing} outside every planned path.`,
    having((entry) => entry.claim.taskKey === null && touchesWriter(entry))
  )

  const writerTasks = writers.flatMap(({ taskKey }) => taskKey ?? [])
  const consumers = matched.flatMap((entry) =>
    isNamed(entry) && entry.claim.declared?.role === 'consumer' && isClaimed(entry.claim)
      ? [entry.claim]
      : []
  )
  for (const claim of consumers) {
    for (const writer of new Set(writerTasks)) {
      if (writer === claim.taskKey) {
        continue
      }
      const depends = reaches(claim.taskKey, writer)
      if (claim.declared.needsWriterResult && !depends) {
        report(
          'missing-dependency',
          `${claim.taskKey} needs what ${writer} changes in ${mechanism.id} but doesn't depend on it.`,
          [claim]
        )
      } else if (!claim.declared.needsWriterResult && depends) {
        report(
          'unneeded-dependency',
          `${claim.taskKey} waits for ${writer} although it doesn't need its result.`,
          [claim]
        )
      }
    }
  }
  return findings
}

/** Deterministic findings only. Similar names never become an objection by themselves. */
export function ownershipFindings(args: {
  tasks: readonly OwnershipTask[]
  claims: readonly OwnershipClaim[]
  answer: AnsweredOwnership | null
}): OwnershipFinding[] {
  const { claims, answer } = args
  const reaches = dependencyReach(args.tasks)
  const answers = new Map(answer?.changes.map((change) => [change.id, change]))
  const findings = (answer?.mechanisms ?? []).flatMap((mechanism) =>
    mechanismFindings(
      mechanism,
      claims.flatMap((claim) =>
        (answers.get(claim.change.id)?.matches ?? [])
          .filter((match) => match.mechanism === mechanism.id)
          .map((match) => ({ claim, match }))
      ),
      reaches
    )
  )

  const unmapped = new Map<string, Claimed[]>()
  for (const claim of claims) {
    const status = answers.get(claim.change.id)?.status
    if (!isClaimed(claim)) {
      continue
    }
    const { behavior } = claim.declared
    if (status === 'ambiguous') {
      const candidates = answers.get(claim.change.id)?.matches.map(({ mechanism }) => mechanism)
      findings.push(
        ownershipFinding(
          'ambiguous-behavior',
          `"${behavior}" fits ${[...new Set(candidates)].join(' and ')}. An owner has to say which one this is.`,
          { behavior, ...claimScope([claim]) }
        )
      )
    } else if (status === 'unmapped' || status === 'new' || status === undefined) {
      unmapped.set(behavior, [...(unmapped.get(behavior) ?? []), claim])
    }
  }
  for (const [behavior, named] of unmapped) {
    const writers = independentWriters(
      named.filter(({ declared }) => declared.role !== 'consumer'),
      reaches
    )
    if (writers.length > 1) {
      findings.push(
        ownershipFinding(
          'duplicate-writer',
          `More than one task implements "${behavior}". Keep one writer and make the others its consumers.`,
          { behavior, ...claimScope(writers) }
        )
      )
    }
    const added = named.filter(({ declared }) => declared.role === 'new')
    if (added.length > 0) {
      const scope = claimScope(added)
      findings.push(
        ownershipFinding('new-mechanism', `Adds "${behavior}": ${scope.rationale ?? ''}`, {
          behavior,
          ...scope
        })
      )
    }
    if (answer && added.length < named.length) {
      findings.push(
        ownershipFinding(
          'unmapped',
          `No reviewed mapping covers "${behavior}". That is not an approval.`,
          { behavior, ...claimScope(named.filter(({ declared }) => declared.role !== 'new')) }
        )
      )
    }
  }

  const paths = claims.flatMap(({ taskKey, change }) => (taskKey === null ? change.paths : []))
  if (paths.length > 0) {
    findings.push(
      ownershipFinding(
        'unplanned-paths',
        `The integrated diff has files no task named: ${listPaths(paths)}.`,
        { paths }
      )
    )
  }
  return findings
}

export function ownershipEvidence(
  mechanisms: AnsweredOwnership['mechanisms']
): OwnershipMechanismEvidence[] {
  return mechanisms.map(
    ({ id, revision, behavior, authority, constraints, reviewRule, freshness }) => ({
      id,
      revision,
      behavior,
      writers: authority.modules.map(({ path, declares }) => ({ path, declares })),
      contract: authority.provider
        ? `${authority.provider.plugin} ${authority.provider.operations.join(', ')} @${authority.provider.version}`
        : null,
      constraints,
      reviewRule,
      fresh: freshness.state === 'current'
    })
  )
}
