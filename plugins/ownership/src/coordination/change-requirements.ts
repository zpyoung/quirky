import type { OwnershipMap, OwnershipMatch } from '@quirky/plugin-sdk/ownership'
import type {
  Domain,
  PlannedChange,
  Requirement,
  RequirementItem
} from '../store/ownership-records'
import { digestOf, guidanceOf, lookupAt } from './mapped-guidance'
import { OwnershipRefusal } from './review-scope'

const UNPLANNED = 'unplanned'

export type ChangedFile = { path: string; oid: string }
export type OtherWork = {
  changeId: string
  workspaceId: string
  /** Behaviors that change writes, and every path it is known to touch. */
  writes: string[]
  paths: string[]
}
export type RequirementInput = {
  map: OwnershipMap
  baseline: string
  evidence: Record<string, string | null>
  domains: readonly Domain[]
  planned: readonly PlannedChange[]
  /** Null before there is a diff to read. */
  files: readonly ChangedFile[] | null
  /** Set when a folder has no history, so files outside the plan can't be ruled out. */
  unlistedReason: string | null
  /** Open changes that were there first. */
  earlier: readonly OtherWork[]
}
export type ChangeRequirements = {
  requirements: Requirement[]
  answers: { id: string; status: string; matches: OwnershipMatch[] }[]
  /** Everything this change reads from another owner's behavior without having to ask. */
  consumes: string[]
  /** Domains the map names that nobody has set up here. */
  unconfigured: string[]
}

/** Whether a domain root, contract or rule path, a folder ending in `/` or one file, holds a path. */
export const covers = (prefix: string, path: string) =>
  prefix.endsWith('/') ? path.startsWith(prefix) : path === prefix

export function domainOf(domains: readonly Domain[], path: string): Domain | null {
  const matching = domains.flatMap((domain) =>
    domain.roots.filter((root) => covers(root, path)).map((root) => ({ domain, root }))
  )
  return matching.toSorted((a, b) => b.root.length - a.root.length)[0]?.domain ?? null
}

/** Items that need a person, because no agent can vouch for what they leave open. */
export function needsPerson(requirement: Requirement): boolean {
  return (
    requirement.conflicts.length > 0 ||
    requirement.items.some(({ reasons }) =>
      reasons.some((reason) => reason.startsWith('unlisted_changes:'))
    )
  )
}

export function writesOf(requirements: readonly Requirement[]): string[] {
  return [
    ...new Set(
      requirements.flatMap(({ items }) =>
        items.flatMap((item) =>
          item.mechanism && ['mechanism', 'contract', 'competing'].includes(item.class)
            ? [item.mechanism]
            : []
        )
      )
    )
  ]
}

function classify(match: OwnershipMatch): RequirementItem['class'] | null {
  switch (match.relation) {
    case 'writer':
      return 'mechanism'
    case 'competing':
      return 'competing'
    case 'consumer':
      // An edit to a file that merely calls the behavior is recorded, not reviewed.
      return match.via.every((via) => via === 'path') ? null : 'dependency'
    case 'sanctioned':
      return null
    case 'unverified':
      return match.reasons.includes('contract_version_changed') ? 'contract' : 'unverified'
  }
}

/** Which domains have a say in a change, and in what. Reads only its arguments. */
export function requirementsFor(input: RequirementInput): ChangeRequirements {
  const { map, domains, planned, files, earlier } = input
  const mechanisms = new Map(map.mechanisms.map((mechanism) => [mechanism.id, mechanism]))
  const oids = new Map(files?.map(({ path, oid }) => [path, oid]))
  const plannedPaths = new Set(planned.flatMap(({ paths }) => paths))
  const unplanned = files?.map(({ path }) => path).filter((path) => !plannedPaths.has(path)) ?? []
  const changes = [
    ...planned.map((change) => ({
      ...change,
      paths: files ? change.paths.filter((path) => oids.has(path)) : change.paths
    })),
    ...(unplanned.length > 0
      ? [{ id: UNPLANNED, behavior: null, paths: unplanned, contracts: [], newMechanism: null }]
      : [])
  ].filter((change) => !files || change.paths.length > 0)
  const answer = planned.some(({ id }) => id === UNPLANNED)
    ? null
    : lookupAt(map, input.baseline, input.evidence, changes)
  if (!answer) {
    throw new OwnershipRefusal(
      'invalid_input',
      `Give each change its own ID, other than "${UNPLANNED}", and exact file paths from the repository root.`
    )
  }

  const items = new Map<string, RequirementItem[]>()
  const unconfigured = new Set<string>()
  const consumes = new Set<string>()
  const isConfigured = (domain: string) => domains.some(({ id }) => id === domain)
  const add = (domain: string, item: RequirementItem) => {
    if (isConfigured(domain)) {
      items.set(domain, [...(items.get(domain) ?? []), item])
    } else {
      unconfigured.add(domain)
    }
  }

  for (const change of changes) {
    const answered = answer.changes.find(({ id }) => id === change.id)
    const isPlanned = change.id !== UNPLANNED
    const written = new Set<string>()
    for (const match of answered?.matches ?? []) {
      const mechanism = mechanisms.get(match.mechanism)
      const kind = classify(match)
      if (!mechanism) {
        continue
      }
      if (match.relation === 'consumer') {
        consumes.add(mechanism.id)
      }
      if (!kind) {
        continue
      }
      const modules = mechanism.authority.modules.map(({ path }) => path)
      const paths =
        kind === 'mechanism' && !match.reasons.includes('unlisted_paths')
          ? change.paths.filter((path) => modules.includes(path))
          : change.paths
      if (kind === 'mechanism' && isConfigured(mechanism.domain)) {
        modules.forEach((path) => written.add(path))
      }
      const item = {
        class: kind,
        mechanism: mechanism.id,
        paths,
        reasons: [
          ...match.reasons,
          ...(match.exception ? [`exception_${match.exception.state}:${match.exception.id}`] : [])
        ],
        planned: isPlanned
      }
      add(mechanism.domain, item)
      const contractPaths = domains.find(({ id }) => id === mechanism.domain)?.contracts ?? []
      if (
        kind === 'contract' ||
        (kind === 'mechanism' &&
          paths.some((path) => contractPaths.some((contract) => covers(contract, path))))
      ) {
        const readers = mechanism.readers
          .map(({ domain }) => domain)
          .filter((domain) => domain !== mechanism.domain)
        new Set(readers).forEach((domain) => add(domain, { ...item, class: 'contract' }))
      }
    }
    const byDomain = Map.groupBy(
      change.paths.filter((path) => !written.has(path)),
      (path) => domainOf(domains, path)
    )
    const declared =
      change.newMechanism !== null
        ? ['new_mechanism']
        : answered?.status === 'unmapped' && change.behavior !== null
          ? ['behavior_unmapped']
          : []
    for (const [domain, paths] of byDomain) {
      if (!domain) {
        continue
      }
      const contracts = paths.filter((path) =>
        domain.contracts.some((contract) => covers(contract, path))
      )
      const internal = paths.filter((path) => !contracts.includes(path))
      for (const [kind, owned] of [
        ['contract', contracts],
        ['internal', internal]
      ] as const) {
        if (owned.length > 0) {
          add(domain.id, {
            class: kind,
            mechanism: null,
            paths: owned,
            reasons: declared,
            planned: isPlanned
          })
        }
      }
    }
  }

  const { unlistedReason } = input
  if (unlistedReason) {
    for (const domain of domains) {
      if (domain.enforced || items.has(domain.id)) {
        add(domain.id, {
          class: 'unverified',
          mechanism: null,
          paths: [],
          reasons: [`unlisted_changes:${unlistedReason}`],
          planned: false
        })
      }
    }
  }

  const phase = files ? 'diff' : 'plan'
  const requirements = [...items].map(([domain, owned]): Requirement => {
    const named = [...new Set(owned.flatMap(({ mechanism }) => mechanism ?? []))].toSorted()
    const writes = owned.flatMap((item) =>
      item.mechanism && item.class !== 'dependency' && item.class !== 'unverified'
        ? [item.mechanism]
        : []
    )
    const conflicts = earlier
      .filter((other) => other.writes.some((mechanism) => writes.includes(mechanism)))
      .map(({ changeId }) => changeId)
      .toSorted()
    const paths = [...new Set(owned.flatMap((item) => item.paths))].toSorted()
    return {
      domain,
      phase,
      items: owned,
      conflicts,
      basis: digestOf([
        phase,
        domain,
        owned.map((item) => [item.class, item.mechanism, item.reasons, item.paths.toSorted()]),
        paths.map((path) => [path, oids.get(path) ?? null]),
        named.flatMap((id) => {
          const mechanism = mechanisms.get(id)
          return mechanism ? [guidanceOf(mechanism)] : []
        }),
        conflicts
      ])
    }
  })
  return {
    requirements,
    answers: answer.changes,
    consumes: [...consumes].toSorted(),
    unconfigured: [...unconfigured].toSorted()
  }
}
