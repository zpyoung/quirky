import type { Invocation } from '@quirky/plugin-sdk'
import { digestOf } from '../content-digest'
import type { OpenIndex } from '../flow-provider'
import type { PinnedIndex } from '../flow/pinned-index'
import { approvalOf } from '../project-approval'
import type { IndexContext } from '../refresh/index-context'
import type { IndexedCode } from './indexed-code'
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
  EVIDENCE_VERSION,
  type DecisionInput,
  type LinkView,
  type ProposalInput,
  type Proposer,
  type RunRule,
  type StoredTargets
} from './mapping-contract'
import { evaluate, linkView, otherLinks, type Approved } from './mapping-currency'
import type { NewMapping, StoredMapping } from './mapping-store'
import { evidenceKey, placeKey, resolveTargets } from './mapping-targets'
import { ApprovedObligations, type Obligation } from './obligations'
import {
  approvalGap,
  isStillApproved,
  listObjectives,
  readApprovedScope,
  type ApprovedScope
} from './requirement-provider'

const refused = (reason: string, detail?: Record<string, unknown>) =>
  unanswered('refused', reason, detail)

type Approval = { scope: ApprovedScope; obligations: ApprovedObligations }

async function readApproval(
  { context, projectKey }: MappingQuestion,
  objectiveId: string
): Promise<Approval | MappingAnswer> {
  const scope = await readApprovedScope(context, projectKey, objectiveId)
  if (!scope) {
    return unanswered('unavailable', 'requirements_unavailable')
  }
  const gap = approvalGap(scope)
  return gap
    ? refused('not_approved', { objectiveStatus: gap })
    : { scope, obligations: new ApprovedObligations(scope) }
}

function obligationOf(
  { scope, obligations }: Approval,
  { requirementId, scenarioId }: Pick<ProposalInput, 'requirementId' | 'scenarioId'>
): Obligation | string {
  const found = obligations.find({ requirementId, scenarioId })
  if (found?.requirement.id === requirementId) {
    return found
  }
  if (!scope.complete) {
    return 'limit_reached'
  }
  return obligations.knowsRequirement(requirementId) ? 'scenario_unknown' : 'requirement_unknown'
}

/** Said in one way, so that another order of environments isn't another version of the link. */
function ruleOf({ rule, environments, steps }: RunRule): RunRule {
  const sorted = [...new Set(environments)].sort()
  return { rule, environments: sorted, ...(steps === undefined ? {} : { steps }) }
}

/** Runs can be held against one function, and a rule is one reading of one scenario. */
function ruleRefusal(
  { expects, scenarioId }: ProposalInput,
  { kind, alternatives }: StoredTargets
): string | null {
  if (!expects) {
    return null
  }
  if (scenarioId === null) {
    return 'rule_needs_scenario'
  }
  return kind === 'range' && alternatives.length === 1 ? null : 'rule_needs_one_function'
}

function mappingFrom(
  { projectKey }: MappingQuestion,
  input: ProposalInput,
  {
    scope,
    obligation,
    targets,
    proposer
  }: {
    scope: ApprovedScope
    obligation: Obligation
    targets: StoredTargets
    proposer: Proposer
  }
): NewMapping {
  const { workspaceId, generationId, objectiveId, requirementId, scenarioId } = input
  const { kind, alternatives } = targets
  const replaces = input.replaces ?? null
  const expects = input.expects ? ruleOf(input.expects) : null
  // A scenario keeps its links when the approval puts it under another requirement.
  const identity = [projectKey, objectiveId, scenarioId === null ? [requirementId] : scenarioId]
  const linkId = digestOf([identity, kind, placeKey(alternatives[0]!)])
  return {
    id: digestOf([
      EVIDENCE_VERSION,
      linkId,
      obligation.digest,
      workspaceId,
      replaces,
      alternatives.map(evidenceKey),
      // Links from before there were rules keep their IDs.
      ...(expects ? [expects] : [])
    ]),
    linkId,
    projectKey,
    objectiveId,
    requirementId,
    scenarioId,
    requirementRevision: input.approvalRevision,
    requirementDigest: obligation.requirement.digest,
    obligationDigest: obligation.digest,
    sourceDigest: scope.sourceDigest ?? '',
    generationId,
    workspaceId,
    replaces,
    proposer,
    confidence: input.confidence,
    rationale: input.rationale,
    expects,
    kind,
    alternatives
  }
}

function linkOf(
  mapping: StoredMapping,
  approved: Approved,
  { code, all }: { code: IndexedCode; all: readonly StoredMapping[] }
): LinkView {
  const link = evaluate(mapping, approved, code)
  const { linkId } = mapping
  const near = all.filter((one) => one.linkId === linkId || one.replaces === linkId)
  return linkView(link, otherLinks(near.map((one) => evaluate(one, approved, code))))
}

/** Checks again, right before a write, what the answer to a question can have outlived. */
async function outlived(
  question: MappingQuestion,
  { workspaceId, scope }: { workspaceId: string; scope: ApprovedScope },
  found: PinnedIndex
): Promise<MappingAnswer | null> {
  const { context, projectKey } = question
  if (!(await isStillApproved(context, projectKey, scope))) {
    return refused('approval_changed')
  }
  await confirmWorkspace(question, workspaceId)
  requirePublished(question, found)
  return null
}

/** Keeps a link for a person to confirm. It changes nothing about what the owner approved. */
export function proposeMapping(
  context: IndexContext,
  open: OpenIndex,
  input: ProposalInput,
  proposer: Proposer
): Promise<MappingAnswer> {
  return answerMapping(context, open, async (question) => {
    const { workspaceId, objectiveId, replaces } = input
    await confirmWorkspace(question, workspaceId)
    const store = mappingsOf(question)
    const found = indexOf(question, input)
    if (!found) {
      return unanswered('unavailable', 'generation_unavailable')
    }
    const approval = await readApproval(question, objectiveId)
    if ('status' in approval) {
      return approval
    }
    const { scope, obligations } = approval
    if (scope.revision !== input.approvalRevision) {
      return refused('approval_changed', { approvalRevision: scope.revision })
    }
    const obligation = obligationOf(approval, input)
    if (typeof obligation === 'string') {
      return refused(obligation)
    }
    const all = store.ofObjective(question.projectKey, objectiveId)
    const isGap = (one: StoredMapping) =>
      one.linkId === replaces && one.kind === 'missing' && obligations.isFor(one, obligation)
    if (replaces !== undefined && (input.targets[0]!.kind === 'missing' || !all.some(isGap))) {
      return refused('gap_unknown')
    }
    const code = readCode(question, found)
    const targets = await resolveTargets(input.targets, found, open, code)
    if (typeof targets === 'string') {
      return refused(targets)
    }
    const unfit = ruleRefusal(input, targets)
    if (unfit) {
      return refused(unfit)
    }
    const mapping = mappingFrom(question, input, { scope, obligation, targets, proposer })
    const approved = { obligations, sourceDigest: scope.sourceDigest }
    const outdated = all
      .filter(({ linkId, decision }) => linkId === mapping.linkId && decision === 'proposed')
      .filter(
        (one) =>
          one.evidenceVersion !== EVIDENCE_VERSION ||
          evaluate(one, approved, code).status.status === 'stale'
      )
      .map(({ id }) => id)
    const late = await outlived(question, { workspaceId, scope }, found)
    if (late) {
      return late
    }
    const kept = store.propose(mapping, outdated)
    if (typeof kept === 'string') {
      return refused(kept)
    }
    return {
      status: 'ok',
      created: kept.created,
      objectiveId,
      approvalRevision: scope.revision,
      link: linkOf(kept.mapping, approved, { code, all }),
      ...ADVISORY
    }
  })
}

/**
 * Only a live panel session may decide. The host stamps it, so a tool, a command line and an agent
 * that proposed something can't confirm it themselves.
 */
export function deciderOf(
  invocation: Invocation | undefined | null
): Exclude<Proposer, 'agent'> | null {
  const { panel, kind } = invocation ?? {}
  return panel === true && (kind === 'desktop' || kind === 'paired-device') ? kind : null
}

/** Whether the host still names the objective, or that nobody can say. */
async function isListed({ context, projectKey }: MappingQuestion, objectiveId: string) {
  const listed = await listObjectives(context, projectKey)
  return listed && listed.objectives.some((one) => one.objectiveId === objectiveId)
}

async function readDecisionApproval(
  question: MappingQuestion,
  objectiveId: string
): Promise<Approval | MappingAnswer> {
  try {
    return await readApproval(question, objectiveId)
  } catch (error) {
    // It was listed a moment ago, and a decision must not say more than that it is gone.
    if (hostRefusal(error) === 'scope_denied') {
      return refused('mapping_unknown')
    }
    throw error
  }
}

async function confirmMapping(
  question: MappingQuestion,
  mapping: StoredMapping,
  { generationId, choice: asked }: Extract<DecisionInput, { action: 'confirm' }>,
  actor: Exclude<Proposer, 'agent'>
): Promise<MappingAnswer> {
  const { workspaceId, objectiveId, alternatives } = mapping
  await confirmWorkspace(question, workspaceId)
  const found = indexOf(question, { workspaceId, generationId })
  if (!found) {
    return unanswered('unavailable', 'generation_unavailable')
  }
  const approval = await readDecisionApproval(question, objectiveId)
  if ('status' in approval) {
    return approval
  }
  const { scope, obligations } = approval
  const choice = asked ?? (alternatives.length === 1 ? 0 : null)
  if (alternatives.length > 0 && (choice === null || !alternatives[choice])) {
    return refused('choice_required')
  }
  const code = readCode(question, found)
  const approved = { obligations, sourceDigest: scope.sourceDigest }
  // As a proposal, because what was rejected before can hold again.
  const chosen = evaluate({ ...mapping, choice, decision: 'proposed' }, approved, code).status
  if (chosen.status !== 'proposed') {
    return refused('not_current', { link: chosen })
  }
  const late = await outlived(question, { workspaceId, scope }, found)
  if (late) {
    return late
  }
  const { id, revision, projectKey } = mapping
  const decided = mappingsOf(question).decide({
    projectKey,
    id,
    revision,
    decision: 'confirmed',
    choice,
    reason: null,
    actor
  })
  return typeof decided === 'string'
    ? refused(decided)
    : {
        status: 'ok',
        objectiveId,
        approvalRevision: scope.revision,
        link: linkOf(decided, approved, {
          code,
          all: mappingsOf(question).ofObjective(projectKey, objectiveId)
        }),
        ...ADVISORY
      }
}

/** Records what a person said in the panel, against exactly the version that they saw. */
export function decideMapping(
  context: IndexContext,
  open: OpenIndex,
  input: DecisionInput
): Promise<MappingAnswer> {
  const actor = deciderOf(context.invocation)
  if (!actor) {
    throw new Error('scope_denied')
  }
  return answerMapping(context, open, async (question) => {
    const { projectKey } = question
    const { mappingId, revision } = input
    const mapping = mappingsOf(question).get(projectKey, mappingId)
    if (!mapping) {
      return refused('mapping_unknown')
    }
    const { objectiveId } = mapping
    const listed = await isListed(question, objectiveId)
    if (listed === null) {
      return unanswered('unavailable', 'requirements_unavailable')
    }
    if (!listed) {
      return refused('mapping_unknown')
    }
    if (mapping.revision !== revision) {
      return refused('mapping_changed')
    }
    if (input.action === 'confirm') {
      return confirmMapping(question, mapping, input, actor)
    }
    // A link of a removed worktree can still be rejected, so only the project has to be granted.
    const catalog = await context.projects.catalog()
    if (!approvalOf(catalog).has(projectKey)) {
      throw new Error('scope_denied')
    }
    const decided = mappingsOf(question).decide({
      projectKey,
      id: mappingId,
      revision,
      decision: 'rejected',
      choice: mapping.choice,
      reason: input.reason ?? null,
      actor
    })
    return typeof decided === 'string'
      ? refused(decided)
      : { status: 'ok', objectiveId, mappingId, revision: decided.revision, ...ADVISORY }
  })
}
