import type { BehaviorChange } from '../behavior/behavior-contract'
import { digestOf } from '../content-digest'
import { GenerationGone } from '../flow/indexed-modules'
import { described, stillPublished } from '../flow/pinned-index'
import type { OpenIndex } from '../flow-provider'
import {
  answerMapping,
  confirmWorkspace,
  readCode,
  unanswered,
  type MappingAnswer,
  type MappingQuestion
} from '../mapping/mapping-answer'
import {
  answerChanged,
  approvalOfScope,
  askedRows,
  countsOf,
  storedLinks,
  whenApproved
} from '../mapping/objective-page'
import type { EvaluatedLink } from '../mapping/mapping-currency'
import {
  isStillApproved,
  readApprovedScope,
  type ApprovedScope
} from '../mapping/requirement-provider'
import { linkedRows, type LinkedRow } from '../mapping/requirement-rows'
import type { IndexContext } from '../refresh/index-context'
import { changeAtLink, linkedPlaces, type LinkedPlace } from './changed-links'
import { citedChange, compareVersions } from './compared-versions'
import { keptGaps, pageOfGaps, type JoinedGaps } from './kept-gaps'
import { indexesOf, runningObjective, type Refused } from './question-target'
import { askVerifier, joinVerdicts, type JoinedVerdicts } from './verdict-provider'
import {
  GAP_LIMITS,
  linkFindingId,
  type GapRow,
  type GapsAnswer,
  type GapsInput,
  type RequirementProof
} from './verification-contract'

/** Two versions of one workspace, as far as both and the links between them were read. */
type ComparedCode = {
  workspaceId: string
  changes: readonly BehaviorChange[]
  complete: boolean
  /** Undefined when every file was compared. */
  paths: readonly string[] | undefined
}

/** Code that is linked in another worktree isn't in the compared versions, also when it looks alike. */
const placesIn = ({ workspaceId }: ComparedCode, links: readonly EvaluatedLink[]): LinkedPlace[] =>
  linkedPlaces(links.filter(({ mapping }) => mapping.workspaceId === workspaceId))

/** One obligation with what changed at its links. No change ever says that it works, or that it doesn't. */
function gapRow({ row, links }: LinkedRow, compared: ComparedCode, objectiveId: string): GapRow {
  const { changes, complete, paths } = compared
  const places = placesIn(compared, links)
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
      Math.max(0, unresolved.length - GAP_LIMITS.cited),
    linkedCodeCompared:
      complete &&
      places.length > 0 &&
      places.every(({ was, now }) => !paths || paths.includes((now ?? was).path))
  }
}

function unlinkedChanges(compared: ComparedCode, rows: readonly LinkedRow[]) {
  const places = rows.flatMap(({ links }) => placesIn(compared, links))
  const ids = compared.changes.flatMap((change) =>
    changeAtLink(change, places) ? [] : [change.id]
  )
  return { count: ids.length, ids: ids.slice(0, GAP_LIMITS.unlinked) }
}

/** A suggestion that starts or ends a check against recorded runs, beside a link that still holds. */
const asksAboutRule = ({ links }: GapRow): boolean =>
  links.some(
    ({ status, expects, notices }) =>
      status === 'proposed' && (expects !== null || notices.includes('rule_left_out'))
  )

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
  return (
    row.status !== 'confirmed' ||
    changed ||
    (show === 'attention' && asksAboutRule(row)) ||
    (unproven && (show === 'gaps' || !isTold))
  )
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

async function joinGaps(
  question: MappingQuestion,
  input: GapsInput,
  asked: string
): Promise<{ joined: JoinedGaps } | Refused> {
  const { context, projectKey } = question
  const { workspaceId, paths, show } = input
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
  // Without an approved objective there is nothing to say, whatever became of the indexes.
  const indexes = await indexesOf(question, input)
  if ('refusal' in indexes) {
    return indexes
  }
  const { found, before } = indexes
  const code = found && readCode(question, found)
  const stored = storedLinks(question, objectiveId)
  const readCodeSide = async () => {
    const linked = await linkedRows(scope, stored, code)
    const comparison = input.before
      ? await compareVersions(question.open, { before, after: found }, paths)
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
  const limits = [...(code?.budget.limits ?? [])].sort()
  const compared: ComparedCode = {
    workspaceId: found?.record.source.workspaceId ?? workspaceId,
    changes,
    complete: comparison?.summary.complete === true && limits.length === 0,
    paths
  }
  const named = askedRows(
    linked.map((one) => gapRow(one, compared, objectiveId)),
    chosen.of,
    scope
  )
  if (!Array.isArray(named)) {
    return { refusal: named }
  }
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
            ? unlinkedChanges(compared, linked)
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
