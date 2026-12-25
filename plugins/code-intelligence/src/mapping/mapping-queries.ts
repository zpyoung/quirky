import { functionsIn, nameOf } from '../behavior/function-matching'
import { digestOf } from '../content-digest'
import { described, type PinnedIndex } from '../flow/pinned-index'
import type { OpenIndex } from '../flow-provider'
import type { IndexContext } from '../refresh/index-context'
import { placesOfAlternative, reachOfPlaces } from '../verification/changed-links'
import { citedAt, citedCode, type CitedCode } from './cited-code'
import { codeOf, type IndexedCode } from './indexed-code'
import {
  answerMapping,
  confirmWorkspace,
  indexOf,
  mappingsOf,
  readCode,
  requirePublished,
  unanswered,
  type MappingAnswer,
  type MappingQuestion
} from './mapping-answer'
import { ADVISORY, type Alternative, type LinkView, type TraceInput } from './mapping-contract'
import {
  linkView,
  otherLinks,
  type Approved,
  type EvaluatedLink,
  type OtherLinks
} from './mapping-currency'
import { findStep, type StepPlace } from './mapping-targets'
import {
  answerChanged,
  approvalOfScope,
  askedRows,
  countsOf,
  cursorOf,
  pageRows,
  scopeOfPage,
  storedLinks,
  whenApproved
} from './objective-page'
import { ApprovedObligations } from './obligations'
import {
  approvalGap,
  listObjectives,
  readApprovedScope,
  type ApprovedScope
} from './requirement-provider'
import { evaluateLinks, requirementRows } from './requirement-rows'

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
    : answerChanged()
}

async function traceObjective(asked: Asked, of: Named<'objectiveId'>): Promise<MappingAnswer> {
  const { question, code, show } = asked
  const { objectiveId } = of
  const read = await scopeOfPage(asked, objectiveId)
  if (read === 'revision_gone') {
    return answerChanged()
  }
  const approved = whenApproved(read, objectiveId)
  if ('refusal' in approved) {
    return approved.refusal
  }
  const { scope } = approved
  const all = await requirementRows(scope, storedLinks(question, objectiveId), code)
  const named = askedRows(all, of, scope)
  if (!Array.isArray(named)) {
    return named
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
    : answerChanged()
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
type Wanted = {
  places: Place[]
  step: StepPlace | null
  codes: ReadonlySet<string>
  /** Set for a change, which can be inside linked code or have moved it. */
  change: { whole: boolean } | null
  /** Set for lines that another answer cited. */
  cited: CitedCode[] | null
}

function isAt({ path, symbol }: Place, at: Place): boolean {
  return at.path === path && (symbol === undefined || at.symbol === symbol)
}

/** Whether a link leads to what was asked about, where it was made or where it lives now. */
function leadsHere(
  { mapping, alternatives, status }: EvaluatedLink,
  { places, step, codes, change }: Wanted
): boolean {
  return mapping.alternatives.some((stored: Alternative, at) => {
    if (stored.is === 'nowhere' || (mapping.choice !== null && mapping.choice !== at)) {
      return false
    }
    const view = alternatives[at]!
    // A link that moved away belongs to the place it has now.
    const own = view.now ?? stored.at
    if (!step) {
      const led = stored.is === 'call' && 'path' in stored.to ? stored.to : null
      // Nobody can say yet where this one went, and here is code that it can have meant.
      const possible =
        status.status === 'unresolved' &&
        status.reason !== 'missing_code' &&
        codes.has(stored.at.code)
      if (possible || !change) {
        return possible || places.some((one) => isAt(one, own) || (led !== null && isAt(one, led)))
      }
      const changed = places.map(({ path, symbol = null }) => ({ path, symbol }))
      const named = { later: changed[0] ?? null, whole: change.whole }
      return placesOfAlternative(view).some((link) => reachOfPlaces(changed, link, named) !== null)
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

type PlaceQuestion = Named<'path'> | Named<'stepId'> | Named<'citations'>

async function wantedBy(
  { question, found }: Asked,
  code: IndexedCode,
  of: PlaceQuestion
): Promise<Wanted | string> {
  if ('citations' in of) {
    const cited = citedCode(of.citations, code)
    // The function around cited lines can be the one that is linked, so whole files are looked up.
    const places = [...new Set(cited.flatMap((one) => one.paths))].map((path) => ({ path }))
    const codes = new Set(cited.flatMap((one) => one.codes))
    return { places, step: null, codes, change: null, cited }
  }
  const step = 'path' in of ? null : await findStep(of, found!, question.open, code)
  if (typeof step === 'string') {
    return step
  }
  const places = 'path' in of ? [of, ...(of.was ?? [])] : placesOfStep(step!)
  const codes = new Set(places.flatMap((place) => codesAt(code, place)))
  const change = 'path' in of && of.was ? { whole: of.whole ?? false } : null
  return { places, step, codes, change, cited: null }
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
  /** Which of the cited lines the link covers, by their position in the question. */
  cited?: number[]
}

async function tracePlace(asked: Asked, of: PlaceQuestion): Promise<MappingAnswer> {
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
      .flatMap(({ path, symbol }) =>
        mappingsOf(question).atPlace(projectKey, {
          path,
          // The function around a change can be the one that is linked.
          symbol: wanted.change ? undefined : symbol,
          codes
        })
      )
      .filter(({ objectiveId }) => named.has(objectiveId))
      .map((mapping) => [mapping.id, mapping])
  )
  const byObjective = Map.groupBy(candidates.values(), ({ objectiveId }) => objectiveId)
  const rows: ReverseRow[] = []
  for (const [objectiveId, mappings] of [...byObjective].slice(0, MAX_OBJECTIVES)) {
    const { scope, approved } = await approvedNow(question, objectiveId)
    const compared = await evaluateLinks(mappings, approved, code)
    const leading = compared.flatMap((link) => {
      const cited = wanted.cited && citedAt(link, wanted.cited)
      const leads = cited ? cited.length > 0 : leadsHere(link, wanted)
      return leads ? [{ link, cited }] : []
    })
    const links = leading.map(({ link }) => link)
    const others = await othersFor(question, objectiveId, links, approved, code)
    for (const { link, cited } of leading) {
      const { mapping } = link
      const obligation = approved.obligations?.find(mapping)
      rows.push({
        id: mapping.id,
        objectiveId,
        requirementId: obligation?.requirement.id ?? mapping.requirementId,
        scenarioId: mapping.scenarioId,
        title: obligation?.scenario?.title ?? null,
        approvalRevision: scope?.revision ?? null,
        link: linkView(link, others),
        ...(cited ? { cited } : {})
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
    : answerChanged()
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
