import { functionsIn, nameOf } from '../behavior/function-matching'
import { digestOf } from '../content-digest'
import { pageOf } from '../flow/pinned-answer'
import { described, type PinnedIndex } from '../flow/pinned-index'
import type { OpenIndex } from '../flow-provider'
import type { IndexContext } from '../refresh/index-context'
import { codeOf, type IndexedCode } from './indexed-code'
import {
  answerMapping,
  confirmWorkspace,
  hostRefusal,
  indexOf,
  mappingsOf,
  readCode,
  requirePublished,
  unanswered,
  type MappingAnswer,
  type MappingQuestion
} from './mapping-answer'
import {
  ADVISORY,
  MAPPING_LIMITS,
  type Alternative,
  type LinkView,
  type TraceInput
} from './mapping-contract'
import {
  linkView,
  otherLinks,
  type Approved,
  type EvaluatedLink,
  type OtherLinks
} from './mapping-currency'
import { MappingsUnavailable, type StoredMapping } from './mapping-store'
import { findStep, type StepPlace } from './mapping-targets'
import { ApprovedObligations } from './obligations'
import {
  approvalGap,
  listObjectives,
  readApprovedScope,
  type ApprovedScope
} from './requirement-provider'
import { evaluateLinks, requirementRows, type RequirementRow } from './requirement-rows'

const PAGE_BYTES = 40 * 1024
/** Objectives whose approval one reverse question reads. */
const MAX_OBJECTIVES = 20
/** Events of one version, newest first in what is kept. */
const MAX_EVENTS = 20

type TraceOf = NonNullable<TraceInput['of']>
type Named<Key extends string> = Extract<TraceOf, Record<Key, unknown>>

/** `attention` leaves out what a confirmed link that still holds covers. */
export type TraceQuestion = TraceInput & { show?: 'all' | 'attention' }

type Asked = {
  question: MappingQuestion
  workspaceId: string
  found: PinnedIndex | null
  code: IndexedCode | null
  show: 'all' | 'attention'
  page: string
  /** Where the page before this one ended, and the approval it was read from. */
  after: { revision: number | undefined; last: string } | null
}

function cursorOf(cursor: string | undefined) {
  const [, revision, page, last] = /^(?:r(\d+)\.)?([^.]+)\.(.+)$/.exec(cursor ?? '') ?? []
  return page === undefined || last === undefined
    ? null
    : { page, last, revision: revision === undefined ? undefined : Number(revision) }
}

function pageRows<Row extends { id: string }>(
  { page, after }: Asked,
  rows: readonly Row[],
  revision?: number | null
): { rows: Row[]; cursor: string | null } | null {
  const from = after ? rows.findIndex(({ id }) => id === after.last) + 1 : 0
  if (after && from === 0) {
    return null
  }
  const shown = pageOf(rows.slice(from, from + MAPPING_LIMITS.page), undefined, PAGE_BYTES)!.rows
  const last = shown.at(-1)
  const more = last !== undefined && from + shown.length < rows.length
  const pinned = revision ? `r${revision}.` : ''
  return { rows: shown, cursor: more ? `${pinned}${page}.${last.id}` : null }
}

const CHANGED = () => unanswered('stale', 'answer_changed')

function approvalOfScope({
  revision,
  current,
  changePending,
  sourceChanged,
  complete
}: ApprovedScope) {
  return { approvalRevision: revision, current, changePending, sourceChanged, complete }
}

async function traceObjectives(asked: Asked): Promise<MappingAnswer> {
  const { question } = asked
  const listed = await listObjectives(question.context, question.projectKey)
  if (!listed) {
    return unanswered('unavailable', 'requirements_unavailable')
  }
  const shown = pageRows(
    asked,
    listed.objectives.map(({ sourceDigest: _sourceDigest, ...objective }) => ({
      id: digestOf(objective.objectiveId),
      ...objective
    }))
  )
  return shown
    ? {
        status: 'ok',
        objectives: shown.rows,
        cursor: shown.cursor,
        complete: listed.complete,
        ...ADVISORY
      }
    : CHANGED()
}

/** Links that can't be read must not hide what the owner approved. */
function storedLinks(question: MappingQuestion, objectiveId: string): StoredMapping[] | null {
  try {
    return mappingsOf(question).ofObjective(question.projectKey, objectiveId)
  } catch (error) {
    if (error instanceof MappingsUnavailable) {
      return null
    }
    throw error
  }
}

function countsOf(rows: readonly RequirementRow[]) {
  const counts: Record<RequirementRow['status'], number> = {
    confirmed: 0,
    proposed: 0,
    unresolved: 0,
    stale: 0,
    unmapped: 0,
    unavailable: 0
  }
  let orphans = 0
  for (const { is, status } of rows) {
    if (is === 'orphan') {
      orphans += 1
    } else {
      counts[status] += 1
    }
  }
  return { ...counts, orphans }
}

async function scopeOfPage(
  { question, after }: Asked,
  objectiveId: string
): Promise<ApprovedScope | null | 'revision_gone'> {
  try {
    return await readApprovedScope(
      question.context,
      question.projectKey,
      objectiveId,
      after?.revision
    )
  } catch (error) {
    if (after?.revision !== undefined && hostRefusal(error) === null) {
      return 'revision_gone'
    }
    throw error
  }
}

async function traceObjective(
  asked: Asked,
  { objectiveId, requirementId, scenarioId }: Named<'objectiveId'>
): Promise<MappingAnswer> {
  const { question, code, show } = asked
  const scope = await scopeOfPage(asked, objectiveId)
  if (scope === 'revision_gone') {
    return CHANGED()
  }
  const gap = approvalGap(scope)
  if (gap || !scope) {
    return unanswered('unavailable', gap ?? 'requirements_unavailable', {
      objectiveId,
      ...(scope?.unsupportedReason ? { unsupportedReason: scope.unsupportedReason } : {})
    })
  }
  const all = await requirementRows(scope, storedLinks(question, objectiveId), code)
  const named = all.filter(
    (row) =>
      (requirementId === undefined || row.requirementId === requirementId) &&
      (scenarioId === undefined || row.scenarioId === scenarioId)
  )
  if (named.length === 0 && (requirementId !== undefined || scenarioId !== undefined)) {
    const unknown = scenarioId === undefined ? 'requirement_unknown' : 'scenario_unknown'
    return unanswered('refused', scope.complete ? unknown : 'limit_reached', { objectiveId })
  }
  const rows = named.filter(({ status }) => show === 'all' || status !== 'confirmed')
  const shown = pageRows(asked, rows, scope.revision)
  return shown
    ? {
        status: 'ok',
        objectiveId,
        ...approvalOfScope(scope),
        // Nobody can say how many there are when a part wasn't read.
        ...(scope.complete ? { counts: countsOf(all) } : {}),
        obligations: shown.rows,
        cursor: shown.cursor,
        ...ADVISORY
      }
    : CHANGED()
}

async function approvedNow(
  question: MappingQuestion,
  objectiveId: string
): Promise<{ scope: ApprovedScope | null; approved: Approved }> {
  const scope = await readApprovedScope(question.context, question.projectKey, objectiveId)
  const obligations = scope && approvalGap(scope) === null ? new ApprovedObligations(scope) : null
  return { scope, approved: { obligations, sourceDigest: scope?.sourceDigest ?? null } }
}

/** Objectives that the host still names. Links of any other one are nobody's business. */
async function namedObjectives({ context, projectKey }: MappingQuestion) {
  const listed = await listObjectives(context, projectKey)
  return listed && new Set(listed.objectives.map(({ objectiveId }) => objectiveId))
}

function eventsOf(question: MappingQuestion, { mappingId }: LinkView) {
  const events = mappingsOf(question).events(mappingId)
  return {
    events: events.slice(-MAX_EVENTS),
    eventsOmitted: Math.max(0, events.length - MAX_EVENTS)
  }
}

/** What closes one of these gaps or gives one a rule now. Only the code can tell, so it is compared too. */
async function othersFor(
  question: MappingQuestion,
  objectiveId: string,
  links: readonly EvaluatedLink[],
  approved: Approved,
  code: IndexedCode | null
): Promise<OtherLinks> {
  const asked = new Set(links.map(({ mapping }) => mapping.linkId))
  const confirmed = mappingsOf(question)
    .ofObjective(question.projectKey, objectiveId)
    .filter(
      ({ decision, linkId, replaces }) =>
        decision === 'confirmed' &&
        (asked.has(linkId) || (replaces !== null && asked.has(replaces)))
    )
  return otherLinks(await evaluateLinks(confirmed, approved, code))
}

async function traceLink(asked: Asked, { linkId }: Named<'linkId'>): Promise<MappingAnswer> {
  const { question, code } = asked
  const named = await namedObjectives(question)
  if (!named) {
    return unanswered('unavailable', 'requirements_unavailable')
  }
  const versions = mappingsOf(question).ofLink(question.projectKey, linkId)
  const [first] = versions
  if (!first || !named.has(first.objectiveId)) {
    return unanswered('refused', 'link_unknown')
  }
  const { objectiveId } = first
  const { scope, approved } = await approvedNow(question, objectiveId)
  const links = await evaluateLinks(versions, approved, code)
  const others = await othersFor(question, objectiveId, links, approved, code)
  const { requirementId, scenarioId } = first
  const obligation = approved.obligations?.find(first)
  return {
    status: 'ok',
    objectiveId,
    requirementId: obligation?.requirement.id ?? requirementId,
    scenarioId,
    title: obligation?.scenario?.title ?? null,
    ...(scope ? approvalOfScope(scope) : {}),
    versions: links
      .map((link) => linkView(link, others))
      .map((view) => ({ ...view, ...eventsOf(question, view) })),
    ...ADVISORY
  }
}

type Place = { path: string; symbol?: string | undefined }

/** What one reverse question looks for, by the places that can carry a link to it. */
type Wanted = { places: Place[]; step: StepPlace | null; codes: ReadonlySet<string> }

function isAt({ path, symbol }: Place, at: Place): boolean {
  return at.path === path && (symbol === undefined || at.symbol === symbol)
}

/** Whether a link leads to what was asked about, where it was made or where it lives now. */
function leadsHere(
  { mapping, alternatives, status }: EvaluatedLink,
  { places, step, codes }: Wanted
): boolean {
  return mapping.alternatives.some((stored: Alternative, at) => {
    if (stored.is === 'nowhere' || (mapping.choice !== null && mapping.choice !== at)) {
      return false
    }
    // A link that moved away belongs to the place it has now.
    const own = alternatives[at]!.now ?? stored.at
    if (!step) {
      const led = stored.is === 'call' && 'path' in stored.to ? stored.to : null
      // Nobody can say yet where this one went, and here is code that it can have meant.
      const possible =
        status.status === 'unresolved' &&
        status.reason !== 'missing_code' &&
        codes.has(stored.at.code)
      return possible || places.some((place) => isAt(place, own) || (led && isAt(place, led)))
    }
    const [from, to] = places
    if (stored.is === 'call') {
      return step.call !== null && stored.call === step.call.at && isAt(from!, own)
    }
    return isAt(from!, own) || (to !== undefined && isAt(to, own))
  })
}

function placesOfStep({ node, call }: StepPlace): Place[] {
  const to = call && 'path' in call.to ? [call.to] : []
  return [
    { path: node.module.path, symbol: nameOf(node) },
    ...to.map(({ path, symbol }) => ({ path, symbol }))
  ]
}

function codesAt(code: IndexedCode, { path, symbol }: Place): string[] {
  return functionsIn(code.modules.at(path))
    .filter((node) => symbol === undefined || nameOf(node) === symbol)
    .map(codeOf)
}

async function wantedBy(
  { question, found }: Asked,
  code: IndexedCode,
  of: Named<'path'> | Named<'stepId'>
): Promise<Wanted | string> {
  const step = 'path' in of ? null : await findStep(of, found!, question.open, code)
  if (typeof step === 'string') {
    return step
  }
  const places = 'path' in of ? [of] : placesOfStep(step!)
  return { places, step, codes: new Set(places.flatMap((place) => codesAt(code, place))) }
}

/** One link that leads to the place, with the obligation it was made for. */
type ReverseRow = {
  id: string
  objectiveId: string
  requirementId: string
  scenarioId: string | null
  title: string | null
  approvalRevision: number | null
  link: LinkView
}

async function tracePlace(
  asked: Asked,
  of: Named<'path'> | Named<'stepId'>
): Promise<MappingAnswer> {
  const { question, code } = asked
  if (!code) {
    return unanswered('unavailable', 'not_indexed')
  }
  const wanted = await wantedBy(asked, code, of)
  if (typeof wanted === 'string') {
    return unanswered('refused', wanted)
  }
  const named = await namedObjectives(question)
  if (!named) {
    return unanswered('unavailable', 'requirements_unavailable')
  }
  const { projectKey } = question
  const codes = [...wanted.codes]
  const candidates = new Map(
    wanted.places
      .flatMap((place) => mappingsOf(question).atPlace(projectKey, { ...place, codes }))
      .filter(({ objectiveId }) => named.has(objectiveId))
      .map((mapping) => [mapping.id, mapping])
  )
  const byObjective = Map.groupBy(candidates.values(), ({ objectiveId }) => objectiveId)
  const rows: ReverseRow[] = []
  for (const [objectiveId, mappings] of [...byObjective].slice(0, MAX_OBJECTIVES)) {
    const { scope, approved } = await approvedNow(question, objectiveId)
    const compared = await evaluateLinks(mappings, approved, code)
    const links = compared.filter((one) => leadsHere(one, wanted))
    const others = await othersFor(question, objectiveId, links, approved, code)
    for (const link of links) {
      const { mapping } = link
      const obligation = approved.obligations?.find(mapping)
      rows.push({
        id: mapping.id,
        objectiveId,
        requirementId: obligation?.requirement.id ?? mapping.requirementId,
        scenarioId: mapping.scenarioId,
        title: obligation?.scenario?.title ?? null,
        approvalRevision: scope?.revision ?? null,
        link: linkView(link, others)
      })
    }
  }
  const shown = pageRows(asked, rows)
  return shown
    ? {
        status: 'ok',
        links: shown.rows,
        cursor: shown.cursor,
        objectivesOmitted: Math.max(0, byObjective.size - MAX_OBJECTIVES),
        ...ADVISORY
      }
    : CHANGED()
}

function answerOf(asked: Asked, of: TraceInput['of']): Promise<MappingAnswer> {
  if (!of) {
    return traceObjectives(asked)
  }
  if ('objectiveId' in of) {
    return traceObjective(asked, of)
  }
  return 'linkId' in of ? traceLink(asked, of) : tracePlace(asked, of)
}

/** Answers from the approval, the links and one index as they are now, and stores nothing. */
export function traceRequirements(
  context: IndexContext,
  open: OpenIndex,
  { cursor, show = 'all', ...input }: TraceQuestion
): Promise<MappingAnswer> {
  return answerMapping(context, open, async (question) => {
    const { workspaceId, generationId, of } = input
    await confirmWorkspace(question, workspaceId)
    const found = indexOf(question, input)
    if (generationId !== undefined && !found) {
      return unanswered('unavailable', 'generation_unavailable')
    }
    const generation = found && described(found.record)
    const page = digestOf(['trace_requirements', question.projectKey, generation?.id, show, input])
    const after = cursorOf(cursor)
    if (after && after.page !== page) {
      return unanswered('stale', 'cursor_of_another_question')
    }
    const code = found && readCode(question, found)
    const answer = await answerOf({ question, workspaceId, found, code, show, page, after }, of)
    await confirmWorkspace(question, workspaceId)
    requirePublished(question, found)
    return { ...answer, generation, limits: [...(code?.budget.limits ?? [])].sort() }
  })
}
