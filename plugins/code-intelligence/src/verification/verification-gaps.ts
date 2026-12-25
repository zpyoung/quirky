import { compareIndexes, mismatch } from '../behavior/behavior-queries'
import type { BehaviorChange } from '../behavior/behavior-contract'
import { digestOf } from '../content-digest'
import { GenerationGone } from '../flow/indexed-modules'
import { described, lookUp, outdated, stillPublished, type PinnedIndex } from '../flow/pinned-index'
import { questionOf, type OpenIndex } from '../flow-provider'
import {
  answerMapping,
  confirmWorkspace,
  indexOf,
  readCode,
  unanswered,
  type MappingAnswer,
  type MappingQuestion
} from '../mapping/mapping-answer'
import type { ObligationQuestion } from '../mapping/mapping-contract'
import type { EvaluatedLink } from '../mapping/mapping-currency'
import {
  answerChanged,
  approvalOfScope,
  askedRows,
  countsOf,
  storedLinks,
  whenApproved
} from '../mapping/objective-page'
import {
  isStillApproved,
  listObjectives,
  readApprovedScope,
  type ApprovedScope
} from '../mapping/requirement-provider'
import { linkedRows, type LinkedRow } from '../mapping/requirement-rows'
import type { IndexContext } from '../refresh/index-context'
import { changeAtLink, placesOfAlternative } from './changed-links'
import { keptGaps, pageOfGaps, type JoinedGaps } from './kept-gaps'
import { askVerifier, joinVerdicts, type JoinedVerdicts } from './verdict-provider'
import {
  GAP_LIMITS,
  linkFindingId,
  type CitedChange,
  type ComparedVersions,
  type GapRow,
  type GapsAnswer,
  type GapsInput,
  type RequirementProof
} from './verification-contract'

type Refused = { refusal: MappingAnswer }
type Compared = { changes: BehaviorChange[]; summary: Omit<ComparedVersions, 'unlinked'> }

const notCompared = (reason: string): Compared => ({
  changes: [],
  summary: { status: 'unavailable', reason, complete: false, changesOmitted: 0, limits: [] }
})

async function compareVersions(
  { open: { store, budget } }: MappingQuestion,
  { before, after }: Record<'before' | 'after', PinnedIndex | null>,
  paths: GapsInput['paths']
): Promise<Compared> {
  if (!before || !after) {
    return notCompared(before ? 'after_unavailable' : 'baseline_unavailable')
  }
  const differing = mismatch({ before: before.record, after: after.record })
  if (differing) {
    return notCompared(differing.reason)
  }
  const { status, reason, changes, omitted, limits } = await compareIndexes(
    { paths, changes: GAP_LIMITS.changes },
    { before, after },
    { store, budget }
  )
  return {
    changes,
    summary: {
      status: status === 'stale' ? 'unavailable' : status,
      ...(reason === undefined ? {} : { reason }),
      complete: status === 'ok' || status === 'empty',
      changesOmitted: omitted.high + omitted.medium + omitted.low,
      limits
    }
  }
}

function linkedPlaces(links: readonly EvaluatedLink[]) {
  return links
    .filter(({ status }) => status.status !== 'rejected')
    .flatMap(({ alternatives, mapping: { choice } }) =>
      alternatives.filter((_, at) => choice === null || choice === at).flatMap(placesOfAlternative)
    )
}

/** One obligation with what changed at its links. No change ever says that it works, or that it doesn't. */
function gapRow(
  { row, links }: LinkedRow,
  changes: readonly BehaviorChange[],
  objectiveId: string
): GapRow {
  const places = linkedPlaces(links)
  const found = Map.groupBy(changes, (change) => changeAtLink(change, places))
  const idsOf = (how: 'cited' | 'unresolved') => (found.get(how) ?? []).map(({ id }) => id)
  const [cited, unresolved] = [idsOf('cited'), idsOf('unresolved')]
  const { requirementId, scenarioId } = row
  const digest = row.is === 'obligation' ? row.requirement.digest : null
  return {
    ...row,
    findingId:
      row.status === 'confirmed'
        ? null
        : linkFindingId(
            { objectiveId, requirementId, digest, scenarioId },
            links.map(({ mapping }) => mapping.linkId)
          ),
    changeIds: cited.slice(0, GAP_LIMITS.cited),
    unresolvedChangeIds: unresolved.slice(0, GAP_LIMITS.cited),
    changesOmitted:
      Math.max(0, cited.length - GAP_LIMITS.cited) +
      Math.max(0, unresolved.length - GAP_LIMITS.cited)
  }
}

function unlinkedChanges(changes: readonly BehaviorChange[], rows: readonly LinkedRow[]) {
  const places = rows.flatMap(({ links }) => linkedPlaces(links))
  const ids = changes.flatMap((change) => (changeAtLink(change, places) ? [] : [change.id]))
  return { count: ids.length, ids: ids.slice(0, GAP_LIMITS.unlinked) }
}

function citedChange(change: BehaviorChange): CitedChange {
  const { id, kind, materiality, capability } = change
  const linesOf = (side: BehaviorChange['before']) => {
    const [first] = side?.citations ?? []
    return first
      ? { path: first.path, range: first.range, contentDigest: first.contentDigest }
      : null
  }
  return {
    id,
    kind,
    materiality,
    path: capability.path,
    symbol: capability.symbol,
    before: linesOf(change.before),
    after: linesOf(change.after)
  }
}

function isShown(
  row: GapRow,
  { proofs, verification }: JoinedVerdicts,
  show: GapsInput['show']
): boolean {
  const changed = row.changeIds.length > 0 || row.unresolvedChangeIds.length > 0
  if (show === 'all' || show === 'changed') {
    return show === 'all' || changed
  }
  const { state, hasResults, workspaceRead } = verification
  // When nothing at all could be verified, saying so once is enough for a person.
  const isTold = state !== 'read' || !hasResults || workspaceRead !== 'yes'
  const unproven = proofs.get(row.requirementId)?.verified === false
  return row.status !== 'confirmed' || changed || (unproven && (show === 'gaps' || !isTold))
}

function requirementCounts(
  { requirements }: ApprovedScope,
  { proofs, verification: { state, workspaceRead } }: JoinedVerdicts
) {
  const all = proofs.size === requirements.length ? [...proofs.values()] : null
  const count = (isCounted: boolean, test: (proof: RequirementProof) => boolean) =>
    all && isCounted ? all.filter(test).length : null
  const isJudged = state === 'read' && (workspaceRead === 'yes' || workspaceRead === 'not_needed')
  return {
    total: requirements.length,
    planned: count(state !== 'unavailable', ({ planned }) => planned === 'planned'),
    verified: count(isJudged, ({ verified }) => verified),
    contradicted: count(isJudged, ({ contradicted }) => contradicted !== null)
  }
}

/** The one objective that runs in this workspace, or a refusal that names the ones to choose from. */
async function runningObjective(
  { context, projectKey }: MappingQuestion,
  workspaceId: string
): Promise<{ of: ObligationQuestion } | Refused> {
  const listed = await listObjectives(context, projectKey)
  if (!listed) {
    return { refusal: unanswered('unavailable', 'requirements_unavailable') }
  }
  const objectiveIds = listed.objectives
    .filter((one) => one.workspaceId === workspaceId && !one.ended && one.status === 'approved')
    .map(({ objectiveId }) => objectiveId)
  const [objectiveId, ...others] = objectiveIds
  if (objectiveId === undefined) {
    return {
      refusal: unanswered('unavailable', listed.complete ? 'no_objective' : 'limit_reached')
    }
  }
  // Part of a list can't show that no other objective runs here.
  return others.length === 0 && listed.complete
    ? { of: { objectiveId } }
    : { refusal: unanswered('refused', 'objective_needed', { objectiveIds }) }
}

/** The index to read and the one to compare it with. Neither is ever replaced by another one. */
async function indexesOf(
  question: MappingQuestion,
  input: GapsInput
): Promise<{ found: PinnedIndex | null; before: PinnedIndex | null } | Refused> {
  const { context, open, projectKey } = question
  const { generationId, before: baseline, requireCurrent } = input
  const found = indexOf(question, input)
  if (!found && (generationId !== undefined || requireCurrent)) {
    const reason = generationId === undefined ? 'not_indexed' : 'generation_unavailable'
    return { refusal: unanswered('unavailable', reason) }
  }
  const old =
    found && requireCurrent ? await outdated(found, questionOf(context, open).index.status) : null
  if (old) {
    return { refusal: unanswered(old.status, old.reason) }
  }
  const before = baseline ? lookUp(open.store, projectKey, baseline) : null
  if (before) {
    await confirmWorkspace(question, before.record.source.workspaceId)
  }
  return { found, before }
}

async function joinGaps(
  question: MappingQuestion,
  input: GapsInput,
  asked: string
): Promise<{ joined: JoinedGaps } | Refused> {
  const { context, projectKey } = question
  const { workspaceId, paths, show } = input
  const indexes = await indexesOf(question, input)
  if ('refusal' in indexes) {
    return indexes
  }
  const { found, before } = indexes
  const chosen = input.of ? { of: input.of } : await runningObjective(question, workspaceId)
  if ('refusal' in chosen) {
    return chosen
  }
  const { objectiveId, requirementId } = chosen.of
  const approved = whenApproved(
    await readApprovedScope(context, projectKey, objectiveId),
    objectiveId
  )
  if ('refusal' in approved) {
    return approved
  }
  const { scope } = approved
  const code = found && readCode(question, found)
  const stored = storedLinks(question, objectiveId)
  const readCodeSide = async () => {
    const linked = await linkedRows(scope, stored, code)
    const comparison = input.before
      ? await compareVersions(question, { before, after: found }, paths)
      : null
    return { linked, comparison }
  }
  const [answer, { linked, comparison }] = await Promise.all([
    askVerifier(context, projectKey, chosen.of),
    readCodeSide()
  ])
  const verdicts = joinVerdicts(answer, scope, { workspaceId, requirementId })
  if (!verdicts) {
    return { refusal: answerChanged() }
  }
  const changes = comparison?.changes ?? []
  const named = askedRows(
    linked.map((one) => gapRow(one, changes, objectiveId)),
    chosen.of,
    scope
  )
  if (!Array.isArray(named)) {
    return { refusal: named }
  }
  const limits = [...(code?.budget.limits ?? [])].sort()
  const counts = {
    links: countsOf(linked.map(({ row }) => row)),
    requirements: requirementCounts(scope, verdicts)
  }
  const joined: JoinedGaps = {
    question: asked,
    head: {
      status: 'ok',
      objectiveId,
      ...approvalOfScope(scope),
      generation: found && described(found.record),
      verification: verdicts.verification,
      // Nobody can say how many there are when a part wasn't read.
      ...(scope.complete ? { counts } : {}),
      compared: comparison && {
        ...comparison.summary,
        unlinked:
          comparison.summary.status !== 'unavailable' &&
          stored &&
          scope.complete &&
          limits.length === 0
            ? unlinkedChanges(changes, linked)
            : null
      },
      limits,
      ownership: 'unavailable'
    },
    rows: named.filter((row) => isShown(row, verdicts, show)),
    proofs: verdicts.proofs,
    changes: new Map(changes.map((change) => [change.id, citedChange(change)])),
    indexes: [found, before].filter((one) => one !== null)
  }
  return { joined }
}

/** Refuses unless the approval, the grants and the indexes are still the ones that were read. */
async function stillHolds(
  question: MappingQuestion,
  workspaceId: string,
  { head, indexes }: JoinedGaps
): Promise<'yes' | 'approval_changed' | 'index_gone'> {
  const { context, open, projectKey } = question
  const { objectiveId, approvalRevision: revision } = head
  if (!(await isStillApproved(context, projectKey, { objectiveId, revision }))) {
    return 'approval_changed'
  }
  for (const one of new Set([
    workspaceId,
    ...indexes.map(({ record }) => record.source.workspaceId)
  ])) {
    await confirmWorkspace(question, one)
  }
  return indexes.every((one) => stillPublished(open.store, one)) ? 'yes' : 'index_gone'
}

/**
 * What the owner approved beside its links, the changes to linked code and the verdict of the owner's
 * verifier. It judges nothing itself and stores nothing on disk.
 */
export function findVerificationGaps(
  context: IndexContext,
  open: OpenIndex,
  { cursor, ...input }: GapsInput
): Promise<GapsAnswer | MappingAnswer> {
  return answerMapping<GapsAnswer>(context, open, async (question) => {
    const { workspaceId } = input
    await confirmWorkspace(question, workspaceId)
    const kept = keptGaps(open.store)
    const asked = digestOf(['find_verification_gaps', question.projectKey, input])
    const [id, last] = cursor?.split('.') ?? []
    let joined: JoinedGaps | null
    if (id === undefined) {
      const answer = await joinGaps(question, input, asked)
      if ('refusal' in answer) {
        return answer.refusal
      }
      joined = answer.joined
    } else {
      joined = kept.read(id)
    }
    if (joined && joined.question !== asked) {
      return unanswered('stale', 'cursor_of_another_question')
    }
    const holds = joined && (await stillHolds(question, workspaceId, joined))
    if (holds === 'index_gone' && id === undefined) {
      throw new GenerationGone()
    }
    const found = joined && holds === 'yes' ? pageOfGaps(joined, last) : null
    return joined && found
      ? { ...found.page, cursor: found.last && `${id ?? kept.keep(joined)}.${found.last}` }
      : answerChanged()
  })
}
