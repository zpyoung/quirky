import map from './ownership-map.json' with { type: 'json' }
import { isCheckInput, isSameCheckInput } from './check-results.js'
import { DIGEST, OID, TOKEN, hasExactKeys, isName, matches } from './wire-values.js'

export const OWNERSHIP_VERSION = 1
export const OWNERSHIP_CHANGE_LIMIT = 256
export const OWNERSHIP_PATH_LIMIT = 10_000

/** The hand-reviewed pilot map. Bind it to a real project by replacing `scope`. */
export const QUIRKY_OWNERSHIP_MAP = map

const VERSIONED = { version: (value) => value === OWNERSHIP_VERSION }
const STALE_REASONS = ['mapping_stale', 'contract_version_changed']
const MEMBER = { key: isName, host: isName }

function isToken(value) {
  return matches(value, TOKEN)
}

function isRevision(value) {
  return Number.isSafeInteger(value) && value >= 1
}

function isRecord(value, fields) {
  return (
    hasExactKeys(value, Object.keys(fields)) &&
    Object.entries(fields).every(([key, valid]) => valid(value[key]))
  )
}

function listOf(valid, limit = OWNERSHIP_CHANGE_LIMIT) {
  return (value) => Array.isArray(value) && value.length <= limit && value.every(valid)
}

function record(fields) {
  return (value) => isRecord(value, fields)
}

function nullable(valid) {
  return (value) => value === null || valid(value)
}

function isRepositoryPath(value) {
  return (
    isName(value) &&
    value.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
  )
}

function hasUniqueIds(values) {
  return new Set(values.map(({ id }) => id)).size === values.length
}

const isMember = record(MEMBER)
const isPaths = listOf(isRepositoryPath, OWNERSHIP_PATH_LIMIT)
const isException = record({
  id: isToken,
  paths: isPaths,
  rationale: isName,
  approvedBy: isName,
  sourceRevision: (value) => matches(value, OID),
  mechanismRevision: isRevision
})
const isMechanism = record({
  id: isToken,
  domain: isToken,
  revision: isRevision,
  behavior: isName,
  aliases: listOf(isToken),
  authority: record({
    modules: (value) =>
      listOf(
        record({
          path: isRepositoryPath,
          declares: listOf(isName),
          digest: (digest) => matches(digest, DIGEST)
        })
      )(value) && value.length > 0,
    provider: nullable(
      record({ plugin: isToken, version: isRevision, operations: listOf(isToken) })
    )
  }),
  readers: listOf(record({ domain: isToken, paths: isPaths })),
  constraints: listOf(isName),
  reviewRule: record({ id: isToken, text: isName }),
  exceptions: listOf(isException)
})
const isMap = record({
  ...VERSIONED,
  id: isToken,
  revision: isRevision,
  sourceRevision: (value) => matches(value, OID),
  scope: record({ project: isName, member: isMember }),
  mechanisms: (value) => listOf(isMechanism)(value) && hasUniqueIds(value)
})
const isGrant = record({
  id: isToken,
  revision: isToken,
  project: isName,
  members: listOf(isMember)
})
const isQuery = record({
  ...VERSIONED,
  project: isName,
  member: isMember,
  input: isCheckInput,
  changes: (value) =>
    listOf(
      record({
        id: isToken,
        behavior: nullable(isToken),
        paths: isPaths,
        contracts: listOf(record({ plugin: isToken, operation: isToken, version: isRevision })),
        newMechanism: nullable(record({ rationale: isName }))
      })
    )(value) && hasUniqueIds(value)
})

function isSameMember(left, right) {
  return left.key === right.key && left.host === right.host
}

function unavailable(reason) {
  return { version: OWNERSHIP_VERSION, status: 'unavailable', reason }
}

/** Every path whose content the snapshot must report for the map to be judged. */
export function ownershipEvidencePaths(map) {
  return [
    ...new Set(map.mechanisms.flatMap(({ authority }) => authority.modules.map(({ path }) => path)))
  ]
}

function freshnessOf(mechanism, files) {
  const reasons = mechanism.authority.modules.flatMap(({ path, digest }) => {
    const observed = Object.hasOwn(files, path) ? files[path] : undefined
    if (observed === digest) {
      return []
    }
    const code =
      observed === null
        ? 'evidence_missing'
        : matches(observed, DIGEST)
          ? 'evidence_changed'
          : 'evidence_unobserved'
    return [{ code, path }]
  })
  return { state: reasons.length === 0 ? 'current' : 'stale', reasons }
}

function namedMechanisms(behavior, mechanisms) {
  const exact = mechanisms.filter(({ id }) => id === behavior)
  return exact.length > 0 ? exact : mechanisms.filter(({ aliases }) => aliases.includes(behavior))
}

function exceptionFor(mechanism, outside) {
  const covering = mechanism.exceptions.filter(
    ({ paths }) => outside.length > 0 && outside.every((path) => paths.includes(path))
  )
  const current = covering.find((entry) => entry.mechanismRevision === mechanism.revision)
  const exception = current ?? covering[0]
  return exception
    ? { id: exception.id, state: current === undefined ? 'outdated' : 'current' }
    : null
}

function relate(mechanism, freshness, change, isNamed) {
  const { modules, provider } = mechanism.authority
  const authorityPaths = modules.map(({ path }) => path)
  const readerPaths = mechanism.readers.flatMap(({ paths }) => paths)
  const outside = change.paths.filter(
    (path) => !authorityPaths.includes(path) && !readerPaths.includes(path)
  )
  const contracts = change.contracts.filter(
    ({ plugin, operation }) =>
      provider?.plugin === plugin && provider.operations.includes(operation)
  )
  const writes = change.paths.some((path) => authorityPaths.includes(path))
  const reads = change.paths.some((path) => readerPaths.includes(path))
  const via = [
    ...(isNamed ? ['behavior'] : []),
    ...(writes || reads ? ['path'] : []),
    ...(contracts.length > 0 ? ['contract'] : [])
  ]
  if (via.length === 0) {
    return null
  }
  const reasons = [
    ...(freshness.state === 'stale' ? ['mapping_stale'] : []),
    ...(contracts.some(({ version }) => version !== provider.version)
      ? ['contract_version_changed']
      : [])
  ]
  const match = { mechanism: mechanism.id, via, reasons, exception: null }
  if (reasons.length > 0) {
    return { ...match, relation: 'unverified' }
  }
  if (change.paths.length === 0 && contracts.length === 0) {
    return { ...match, reasons: ['paths_unknown'], relation: 'unverified' }
  }
  const exception = isNamed ? exceptionFor(mechanism, outside) : null
  const isSanctioned = exception?.state === 'current'
  const isUnlisted = isNamed && outside.length > 0
  if (writes || contracts.length > 0 || (reads && !isUnlisted)) {
    return {
      ...match,
      exception,
      // A second implementation can be wired into the writer or claim its contract.
      reasons: isUnlisted && !isSanctioned ? ['unlisted_paths'] : [],
      relation: writes ? 'writer' : 'consumer'
    }
  }
  return { ...match, exception, relation: isSanctioned ? 'sanctioned' : 'competing' }
}

function assessChange(change, mechanisms, freshness) {
  const named = change.behavior === null ? [] : namedMechanisms(change.behavior, mechanisms)
  const ambiguous = named.length > 1
  const found = mechanisms.flatMap((mechanism) => {
    const isNamed = named.includes(mechanism)
    const match = relate(mechanism, freshness.get(mechanism), change, isNamed)
    if (match === null) {
      return []
    }
    return isNamed && ambiguous
      ? [{ ...match, relation: 'unverified', reasons: [...match.reasons, 'behavior_ambiguous'] }]
      : [match]
  })
  const statusOf = () => {
    if (found.some(({ reasons }) => reasons.some((reason) => STALE_REASONS.includes(reason)))) {
      return 'stale'
    }
    if (ambiguous) {
      return 'ambiguous'
    }
    if (named.length === 1 || (change.behavior === null && found.length > 0)) {
      return 'mapped'
    }
    return change.newMechanism === null ? 'unmapped' : 'new'
  }
  return { id: change.id, status: statusOf(), matches: found }
}

export function lookupOwnership(query, { map, grant, snapshot }) {
  if (typeof query?.version === 'number' && query.version !== OWNERSHIP_VERSION) {
    return unavailable('unsupported_version')
  }
  if (!isQuery(query)) {
    return unavailable('malformed_query')
  }
  if (
    !isGrant(grant) ||
    grant.project !== query.project ||
    !grant.members.some((member) => isSameMember(member, query.member))
  ) {
    return { version: OWNERSHIP_VERSION, status: 'denied' }
  }
  if (
    !isMap(map) ||
    map.scope.project !== query.project ||
    !isSameMember(map.scope.member, query.member)
  ) {
    return unavailable('map_unavailable')
  }
  if (
    !isCheckInput(snapshot?.input) ||
    snapshot.input.kind === 'unavailable' ||
    typeof snapshot.files !== 'object' ||
    snapshot.files === null
  ) {
    return unavailable('snapshot_unavailable')
  }
  if (!isSameCheckInput(query.input, snapshot.input)) {
    return unavailable('input_changed')
  }
  const freshness = new Map(
    map.mechanisms.map((mechanism) => [mechanism, freshnessOf(mechanism, snapshot.files)])
  )
  const changes = query.changes.map((change) => assessChange(change, map.mechanisms, freshness))
  const matched = new Set(
    changes.flatMap((change) => change.matches.map((match) => match.mechanism))
  )
  return {
    version: OWNERSHIP_VERSION,
    status: 'answered',
    basis: {
      map: { id: map.id, revision: map.revision, sourceRevision: map.sourceRevision },
      project: query.project,
      member: query.member,
      input: query.input,
      grant: { id: grant.id, revision: grant.revision }
    },
    changes,
    mechanisms: map.mechanisms
      .filter(({ id }) => matched.has(id))
      .map((mechanism) => ({ ...mechanism, freshness: freshness.get(mechanism) }))
  }
}
