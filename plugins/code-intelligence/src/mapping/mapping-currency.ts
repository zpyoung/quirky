import { functionsIn, isMoreThanChance, localName, nameOf } from '../behavior/function-matching'
import type { FlowNode } from '../flow/indexed-modules'
import { codeOf, lastName, placeOf, unnumbered, type IndexedCode } from './indexed-code'
import { haveSameName, testsIn } from './indexed-tests'
import {
  EVIDENCE_VERSION,
  type Alternative,
  type AlternativeView,
  type FunctionEvidence,
  type LinkNotice,
  type LinkStatus,
  type LinkView,
  type ObligationStatus,
  type StaleReason,
  type UnresolvedReason
} from './mapping-contract'
import type { StoredMapping } from './mapping-store'
import type { ApprovedObligations, Standing } from './obligations'

type Doubt =
  | { state: 'stale'; reason: StaleReason }
  | { state: 'unresolved'; reason: UnresolvedReason }
type Found = { state: 'current'; node: FlowNode | null; moved: boolean } | Doubt

const stale = (reason: StaleReason): Doubt => ({ state: 'stale', reason })
const unresolved = (reason: UnresolvedReason): Doubt => ({ state: 'unresolved', reason })

/** The function that has this code now that its place is gone, if only one can be meant. */
function movedTo(
  at: FunctionEvidence,
  code: IndexedCode,
  accept: (node: FlowNode) => boolean = () => true
): Found {
  if (!code.whole) {
    return unresolved('index_incomplete')
  }
  const { nodes, limited } = code.withCode(at.code)
  if (limited) {
    return unresolved('limit_reached')
  }
  const [node, ...others] = nodes.filter(accept)
  if (!node) {
    return stale('code_gone')
  }
  const certain =
    others.length === 0 &&
    !at.twin &&
    isMoreThanChance(localName(node) === lastName(at.symbol), at.parts)
  return certain ? { state: 'current', node, moved: true } : unresolved('several_candidates')
}

function functionNow(at: FunctionEvidence, code: IndexedCode): Found {
  const module = code.modules.at(at.path)
  if (!module) {
    return code.has(at.path) ? unresolved('limit_reached') : movedTo(at, code)
  }
  const same = module.contentDigest === at.content ? code.functionAt(module, at.symbol) : null
  if (same) {
    return { state: 'current', node: same, moved: false }
  }
  // A number among equal names follows the position, so it can't tell that something changed.
  const named = functionsIn(module).filter(
    (node) => unnumbered(nameOf(node)) === unnumbered(at.symbol)
  )
  const [node, ...others] = named.filter((one) => codeOf(one) === at.code)
  if (node) {
    return others.length === 0
      ? { state: 'current', node, moved: false }
      : unresolved('several_candidates')
  }
  return named.length > 0 ? stale('code_changed') : movedTo(at, code)
}

function testNow(
  { at, suites, title }: Extract<Alternative, { is: 'test' }>,
  code: IndexedCode
): Found {
  const isNamed = (node: FlowNode) =>
    testsIn(node.module).some(
      (one) =>
        one.node.symbol === node.symbol && (title === null || haveSameName(one, { suites, title }))
    )
  const module = code.modules.at(at.path)
  if (!module) {
    return code.has(at.path) ? unresolved('limit_reached') : movedTo(at, code, isNamed)
  }
  const tests = testsIn(module)
  const [test, ...others] = tests.filter((one) =>
    title === null ? nameOf(one.node) === at.symbol : haveSameName(one, { suites, title })
  )
  if (others.length > 0) {
    return unresolved('several_candidates')
  }
  if (test) {
    return codeOf(test.node) === at.code
      ? { state: 'current', node: test.node, moved: false }
      : stale('test_changed')
  }
  return tests.some(({ node }) => codeOf(node) === at.code)
    ? stale('test_changed')
    : movedTo(at, code, isNamed)
}

function placeNow(one: Alternative, code: IndexedCode): Found {
  if (one.is === 'nowhere') {
    return { state: 'current', node: null, moved: false }
  }
  const found = one.is === 'test' ? testNow(one, code) : functionNow(one.at, code)
  if (found.state !== 'current' || !found.node || one.is === 'test') {
    return found
  }
  // An import can lead elsewhere while the text around the call stays as it was.
  const calls = code.callsOf(found.node, one.is === 'function')
  if (one.is === 'call') {
    const leads = calls[one.call]?.to.some((to) => code.leadsTo(one.to, to)) ?? false
    return leads ? found : stale('step_gone')
  }
  const kept =
    one.calls.every(({ call, to }) => calls[call]?.to.some((now) => code.leadsTo(to, now))) &&
    (one.others === null || one.others === code.targetsOf(found.node).others)
  return kept ? found : stale('code_changed')
}

function stateOf(one: Alternative, code: IndexedCode): Found {
  const found = placeNow(one, code)
  // What wasn't read looks like something that isn't there.
  return code.budget.spent ? unresolved('limit_reached') : found
}

/** One stored link, compared with the approval and one index. */
export type EvaluatedLink = {
  mapping: StoredMapping
  status: LinkStatus
  notices: LinkNotice[]
  alternatives: AlternativeView[]
}

function viewOf(one: Alternative, found: Found | null): AlternativeView {
  if (one.is === 'nowhere') {
    return { path: null, symbol: null, leadsTo: null, now: null }
  }
  const { path, symbol } = one.at
  const node = found?.state === 'current' ? found.node : null
  return {
    path,
    symbol,
    leadsTo:
      one.is !== 'call'
        ? null
        : 'path' in one.to
          ? { path: one.to.path, symbol: one.to.symbol }
          : { name: one.to.name },
    now: node && placeOf(node)
  }
}

function codeStatus({ mapping, found }: { mapping: StoredMapping; found: Found[] }): LinkStatus {
  const open = found.find(({ state }) => state !== 'stale')
  const [first] = found
  if (!open && first && first.state === 'stale') {
    return { status: 'stale', reason: first.reason }
  }
  // Nobody has said yet which of them is meant, so one that still holds proves nothing.
  if (found.length > 1) {
    return { status: 'unresolved', reason: 'several_candidates' }
  }
  if (first && first.state === 'unresolved') {
    return { status: 'unresolved', reason: first.reason }
  }
  return mapping.kind === 'missing' && mapping.decision === 'confirmed'
    ? { status: 'unresolved', reason: 'missing_code' }
    : { status: mapping.decision }
}

function linkStatus(
  mapping: StoredMapping,
  standing: Standing,
  code: IndexedCode | null,
  found: Found[]
): LinkStatus {
  if (mapping.decision === 'rejected') {
    return { status: 'rejected' }
  }
  if (standing.state === 'unavailable') {
    return { status: 'unavailable', reason: 'approval_unavailable' }
  }
  if (standing.state === 'changed' || standing.state === 'gone') {
    return { status: 'stale', reason: standing.reason }
  }
  if (standing.state === 'unread') {
    return { status: 'unresolved', reason: 'limit_reached' }
  }
  if (mapping.evidenceVersion !== EVIDENCE_VERSION) {
    return { status: 'unresolved', reason: 'evidence_outdated' }
  }
  if (!code) {
    return { status: 'unavailable', reason: 'not_indexed' }
  }
  if (code.workspaceId !== mapping.workspaceId) {
    return { status: 'unresolved', reason: 'not_in_workspace' }
  }
  return codeStatus({ mapping, found })
}

/** What changed around the link without making it wrong. */
function noticesOf(
  mapping: StoredMapping,
  { obligations, sourceDigest }: Approved,
  found: Found[]
): LinkNotice[] {
  const requirement = obligations?.find(mapping)?.requirement
  return [
    ...(sourceDigest !== null && sourceDigest !== mapping.sourceDigest
      ? ['source_advanced' as const]
      : []),
    ...(requirement && requirement.digest !== mapping.requirementDigest
      ? ['requirement_changed' as const]
      : []),
    ...(found.length === 1 && found[0]?.state === 'current' && found[0].moved
      ? ['moved' as const]
      : [])
  ]
}

/** The approval that links are held against. Without obligations nobody can say what it asks for. */
export type Approved = { obligations: ApprovedObligations | null; sourceDigest: string | null }

/** Compares a link with what is approved and indexed now. It writes nothing back. */
export function evaluate(
  mapping: StoredMapping,
  approved: Approved,
  code: IndexedCode | null
): EvaluatedLink {
  const { alternatives, choice } = mapping
  const readable = code && code.workspaceId === mapping.workspaceId ? code : null
  // After a rejection a person can choose again, so every place counts.
  const isAsked = (at: number) =>
    choice === null || choice === at || mapping.decision === 'rejected'
  const states = alternatives.map((one, at) =>
    readable && isAsked(at) ? stateOf(one, readable) : null
  )
  const found = states.filter((one) => one !== null)
  const standing: Standing = approved.obligations?.standingOf(mapping) ?? { state: 'unavailable' }
  return {
    mapping,
    status: linkStatus(mapping, standing, code, found),
    notices: noticesOf(mapping, approved, found),
    alternatives: alternatives.map((one, at) => viewOf(one, states[at] ?? null))
  }
}

/** The links that can close a gap: they name one, and what a person confirmed still holds. */
function closersIn(links: readonly EvaluatedLink[]): StoredMapping[] {
  return links.flatMap(({ mapping, status }) =>
    mapping.replaces !== null && status.status === 'confirmed' ? [mapping] : []
  )
}

/** The link that closed a gap, unless somebody said later that the code is still missing. */
function closerOf(
  { linkId, createdAt, decidedAt }: StoredMapping,
  closers: readonly StoredMapping[]
): string | null {
  const since = decidedAt ?? createdAt
  const closer = closers.find((one) => one.replaces === linkId && (one.decidedAt ?? 0) >= since)
  return closer?.linkId ?? null
}

/** What the links of one objective say about each other. */
export type OtherLinks = {
  closers: readonly StoredMapping[]
  counted: ReadonlyMap<string, EvaluatedLink>
  /** What counts instead once the counted version is rejected. */
  successors: ReadonlyMap<string, EvaluatedLink>
}

export function otherLinks(links: readonly EvaluatedLink[]): OtherLinks {
  const counted = countedVersions(links)
  const others = links.filter(
    ({ mapping }) => counted.get(versionPlace(mapping))?.mapping.id !== mapping.id
  )
  return { closers: closersIn(links), counted, successors: countedVersions(others) }
}

export function linkView(
  { mapping, status, notices, alternatives }: EvaluatedLink,
  { closers, counted, successors }: OtherLinks
): LinkView {
  const place = versionPlace(mapping)
  const current = counted.get(place)?.mapping
  const counts = current?.id === mapping.id
  const successor = counts ? successors.get(place)?.mapping : undefined
  const endsRule =
    mapping.decision === 'proposed' && mapping.expects === null && Boolean(current?.expects)
  return {
    linkId: mapping.linkId,
    mappingId: mapping.id,
    revision: mapping.revision,
    kind: mapping.kind,
    ...status,
    notices: endsRule ? [...notices, 'rule_left_out'] : notices,
    alternatives,
    choice: mapping.choice,
    rationale: mapping.rationale,
    confidence: mapping.confidence,
    expects: mapping.expects,
    counts,
    successor: successor ? { decidedAt: successor.decidedAt, expects: successor.expects } : null,
    proposer: mapping.proposer,
    decidedOn: mapping.decidedOn,
    rejectionReason: mapping.decision === 'rejected' ? mapping.rejectionReason : null,
    replaces: mapping.replaces,
    closedBy: closerOf(mapping, closers),
    approvalRevision: mapping.requirementRevision,
    generationId: mapping.generationId,
    createdAt: mapping.createdAt,
    decidedAt: mapping.decidedAt
  }
}

/** One link can lead to the same place in two worktrees, and each has versions of its own. */
const versionPlace = ({ linkId, workspaceId }: StoredMapping) => `${linkId} ${workspaceId}`

/**
 * For each link in each workspace, the confirmed version that holds, or else the last one confirmed.
 * Among several, the last decision counts, also when a person went back to an older version.
 */
export function countedVersions(links: readonly EvaluatedLink[]): Map<string, EvaluatedLink> {
  const confirmed = links
    .filter(({ mapping }) => mapping.decision === 'confirmed')
    .toSorted((a, b) => (a.mapping.decidedAt ?? 0) - (b.mapping.decidedAt ?? 0))
  const held = confirmed.filter(({ status }) => isHeld(status))
  return new Map([...confirmed, ...held].map((link) => [versionPlace(link.mapping), link]))
}

/** Links that still say something: the version that holds makes the others of its link history. */
function standingLinks(links: readonly EvaluatedLink[]): EvaluatedLink[] {
  const closers = closersIn(links)
  const held = new Map(
    [...countedVersions(links).values()]
      .filter(({ status }) => isHeld(status))
      .map(({ mapping }) => [mapping.linkId, mapping.id])
  )
  return links.filter(({ mapping }) => {
    const holder = held.get(mapping.linkId)
    return (
      mapping.decision !== 'rejected' &&
      closerOf(mapping, closers) === null &&
      (holder === undefined || holder === mapping.id)
    )
  })
}

function isHeld(status: LinkStatus): boolean {
  return (
    status.status === 'confirmed' ||
    (status.status === 'unresolved' && status.reason === 'missing_code')
  )
}

function outdated(links: readonly EvaluatedLink[]): ObligationStatus | undefined {
  return links.flatMap(({ status }) => (status.status === 'stale' ? [status] : []))[0]
}

/** One word for an obligation. The first rule that fits wins, and doubt comes before a link that holds. */
export function obligationStatus(
  all: readonly EvaluatedLink[],
  state: { indexed: boolean; mappings: boolean }
): ObligationStatus {
  if (!state.mappings) {
    return { status: 'unavailable', reason: 'mappings_unavailable' }
  }
  if (!state.indexed) {
    return { status: 'unavailable', reason: 'not_indexed' }
  }
  const links = standingLinks(all)
  const decided = links.filter(({ mapping }) => mapping.decision === 'confirmed')
  const elsewhere = ({ status }: EvaluatedLink) =>
    status.status === 'unresolved' && status.reason === 'not_in_workspace'
  const isConfirmed = ({ mapping, status }: EvaluatedLink) =>
    status.status === 'confirmed' && (mapping.kind === 'step' || mapping.kind === 'range')
  const confirmed = decided.some(isConfirmed)

  const doubts = decided.flatMap((link) =>
    link.status.status === 'unresolved' && !elsewhere(link) ? [link.status.reason] : []
  )
  const doubt = doubts.find((reason) => reason === 'missing_code') ?? doubts[0]
  if (doubt) {
    return { status: 'unresolved', reason: doubt }
  }
  // An edit doesn't write the missing code, so a gap counts until it is closed or rejected.
  const gap = outdated(decided.filter(({ mapping }) => mapping.kind === 'missing'))
  if (gap) {
    return gap
  }
  if (confirmed) {
    return { status: 'confirmed' }
  }
  const changed = outdated(decided)
  if (changed) {
    return changed
  }
  const open = links.filter(
    ({ mapping, status }) =>
      mapping.decision === 'proposed' && mapping.kind !== 'test' && status.status !== 'stale'
  )
  const here = open.filter((link) => !elsewhere(link))
  if (new Set(here.map(({ mapping }) => mapping.linkId)).size > 1) {
    return { status: 'unresolved', reason: 'several_proposals' }
  }
  const [proposal] = here
  if (proposal) {
    return proposal.status.status === 'unresolved' ? proposal.status : { status: 'proposed' }
  }
  if (links.some(elsewhere)) {
    return { status: 'unresolved', reason: 'not_in_workspace' }
  }
  return links.some(({ status }) => status.status !== 'stale')
    ? { status: 'unmapped', reason: 'tests_only' }
    : { status: 'unmapped' }
}
