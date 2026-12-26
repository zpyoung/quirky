import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { describeScopes, type ResourceContext } from './approved-projects'
import { INVESTIGATOR } from './investigation-agent'
import { lookForAgent, requireLinked } from './preset-agent-start'
import { ReferenceRefusal } from './reference-refusal'
import { OWNING_HOST } from './resource-entry'
import { id, projectKey, steppedCommand, type Call, type InStore } from './scoped-command'
import {
  agentsIn,
  healthOfEach,
  lookAt,
  placesToStart,
  refusalFor,
  requireReachable,
  startOf,
  withdrawalsOf,
  workstreamsRefusal
} from './start-checks'
import { requireSendable } from './start-dispatch'
import {
  cutText,
  digestOfStart,
  MAX_START_RESOURCES,
  MAX_WORKERS,
  startTargetSchema,
  type StartPayload
} from './start-draft'
import { describeStart } from './start-progress'
import { promptFor, savedTextOf, titleFor } from './start-prompt'
import { manifestOf, trustedScopeOf } from './agent-manifest'
import { goalSchema, refuseCredentials } from './user-text'

const MINUTE_MS = 60_000
const CONFIRM_WITHIN_MS = 10 * MINUTE_MS
/** New loop stays open for a while before someone presses its button. */
const LOOP_CONFIRM_WITHIN_MS = 30 * MINUTE_MS
const DEFAULT_WORKERS = 4
/** A session, a loop and a Workstream can all have a title this long. */
const MAX_TITLE = 180

const planInput = z
  .strictObject({
    projectKey,
    target: startTargetSchema,
    goal: goalSchema.refine((text) => text.trim() !== ''),
    /** Absent for a Workstream, which makes a folder of its own. */
    workspaceId: z.string().min(1).max(4110).optional(),
    /** Absent for an investigation and for a loop, whose dialog asks for it. */
    agent: z.string().min(1).max(64).optional(),
    workerLimit: z.int().min(1).max(MAX_WORKERS).optional(),
    resources: z
      .array(z.strictObject({ id, includeText: z.boolean().default(false) }))
      .min(1)
      .max(MAX_START_RESOURCES),
    /** The step of a preset run that this agent is for. It approves nothing. */
    preset: z.strictObject({ runId: id, stepId: id }).optional(),
    /** The launching surface's own task identity, when it has one before launch. */
    taskId: z.string().min(1).max(200).optional()
  })
  .refine(({ target, workspaceId }) => (target === 'workstream') === (workspaceId === undefined))
  .refine(
    ({ target, agent }) => (target === 'task' || target === 'workstream') === (agent !== undefined)
  )
  .refine(({ target, workerLimit }) => target === 'workstream' || workerLimit === undefined)
  .refine(({ resources }) => new Set(resources.map((one) => one.id)).size === resources.length)
type PlanInput = z.infer<typeof planInput>

/** Refuses what can't be started, whichever of these the user has to change first. */
function chosenBy(call: Call<PlanInput>) {
  const { resources, catalog, input } = call
  const { target, workspaceId } = input
  const workspace = workspaceId
    ? placesToStart(catalog, input.projectKey).find((place) => place.id === workspaceId)
    : null
  if (workspace === undefined) {
    throw new ReferenceRefusal('unknown_workspace')
  }
  const linked = linkedBy(input)
  if (linked) {
    requireLinked(call, linked, {
      target,
      workspaceId: workspace?.id ?? null,
      agent: target === 'investigation' ? INVESTIGATOR : (input.agent ?? null)
    })
  }
  const entries = input.resources.map((one) => resources.require(one.id))
  for (const entry of entries) {
    const refusal = refusalFor(entry, target, workspace?.id ?? null)
    if (refusal) {
      throw new ReferenceRefusal(refusal)
    }
  }
  return { workspace, entries }
}

async function agentFor(
  context: ResourceContext,
  { projectKey: project, target, workspaceId, agent }: PlanInput
) {
  if (target === 'loop') {
    return { agent: null, surface: null, permissionMode: null }
  }
  if (target === 'workstream' && (await workstreamsRefusal(context, project))) {
    throw new ReferenceRefusal('start_unavailable')
  }
  const wanted = target === 'investigation' ? INVESTIGATOR : agent
  const agents = await agentsIn(context, {
    projectKey: project,
    workspaceId: workspaceId ?? null
  })
  const found = agents.find((one) => one.id === wanted)
  const start = found && startOf(found, target)
  if (!start) {
    throw new ReferenceRefusal('start_unavailable')
  }
  return { agent: found.id, surface: start.surface, permissionMode: start.permissionMode }
}

const firstLineOf = (goal: string): string =>
  goal
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line !== '') ?? goal

/** Null when it isn't for a preset. */
const linkedBy = ({ projectKey: project, preset }: PlanInput) =>
  preset ? { projectKey: project, link: preset } : null

async function plan(context: ResourceContext, input: PlanInput, inStore: InStore<PlanInput>) {
  refuseCredentials(input.goal)
  const chosen = await inStore(chosenBy)
  const place = { projectKey: input.projectKey, workspaceId: chosen.workspace?.id ?? null }
  const linked = linkedBy(input)
  const [look] = await Promise.all([
    lookAt(context, place, chosen.entries),
    linked && lookForAgent(context, { ...linked, startId: null }, inStore)
  ])
  requireReachable(look)
  const start = await agentFor(context, input)
  return inStore((call) => {
    const { workspace, entries } = chosenBy(call)
    // The files were looked at as they were saved then.
    if (
      entries.some(({ binding }, index) => {
        const before = chosen.entries[index]
        return binding.revision !== before?.binding.revision
      })
    ) {
      throw new ReferenceRefusal('start_changed')
    }
    const { target, goal } = input
    const [scope] = describeScopes(call.catalog, new Set([input.projectKey]))
    const project = scope?.label ?? input.projectKey
    const health = healthOfEach(call, entries, look)
    const ticked = new Set(input.resources.filter((one) => one.includeText).map((one) => one.id))
    const manifestCtx = {
      inputs: call.inputs,
      agentPolicies: call.agentPolicies,
      catalog: call.catalog,
      projectKey: input.projectKey
    }
    const taskIdentity =
      input.preset !== undefined
        ? `${input.preset.runId}:${input.preset.stepId}`
        : (input.taskId ?? null)
    const manifest = manifestOf(manifestCtx, entries, {
      includeTextIds: ticked,
      ...trustedScopeOf(manifestCtx, workspace?.id ?? null, taskIdentity)
    })
    for (const item of manifest.items) {
      if (item.policy === 'human-only' || item.disposition === 'excluded') {
        throw new ReferenceRefusal('people_only')
      }
      if (item.disposition === 'unresolved') {
        throw new ReferenceRefusal('policy_unresolved')
      }
    }
    const manifestById = new Map(manifest.items.map((item) => [item.resourceId, item]))
    const resources = entries.map((entry, index) => {
      const tickedText = input.resources[index]?.includeText ?? false
      const now = health.get(entry.id)
      const item = manifestById.get(entry.id)
      if (!now || !item) {
        throw new ReferenceRefusal('start_changed')
      }
      const includeText =
        tickedText && (item.policy === 'required' || item.basis === 'visibility-agents')
      const includedText = includeText ? savedTextOf(entry) : null
      if (includedText !== null && item.disposition !== 'delivered') {
        throw new ReferenceRefusal('policy_unresolved')
      }
      return {
        source: entry.source,
        frozen: {
          id: entry.id,
          revision: entry.revision,
          bindingRevision: entry.binding.revision,
          title: titleFor(entry, includeText),
          includedText,
          health: now,
          ...(item.basis === 'visibility-agents'
            ? {}
            : { policy: item.policy, ...(item.handle ? { handle: item.handle } : {}) }),
          ...(item.evidence ? { evidence: item.evidence } : {})
        }
      }
    })
    const title = cutText(firstLineOf(goal), MAX_TITLE)
    const payload: StartPayload = {
      version: 1,
      taskId: manifest.taskId,
      target,
      goal,
      projectKey: input.projectKey,
      hostId: OWNING_HOST,
      withdrawals: withdrawalsOf(call.catalog, input.projectKey),
      workspace: workspace && { id: workspace.id, name: workspace.name },
      ...start,
      workerLimit: target === 'workstream' ? (input.workerLimit ?? DEFAULT_WORKERS) : null,
      title,
      prompt: promptFor({
        target,
        goal,
        project: target === 'workstream' ? project : null,
        resources
      }),
      resources: resources.map(({ frozen }) => frozen)
    }
    const { subject } = call.caller
    const text = JSON.stringify(payload)
    const signed = {
      id: `stt_${randomUUID()}`,
      projectKey: input.projectKey,
      subject,
      payload: text,
      expiresAt: Date.now() + (target === 'loop' ? LOOP_CONFIRM_WITHIN_MS : CONFIRM_WITHIN_MS)
    }
    const draft = {
      id: signed.id,
      subject,
      digest: digestOfStart(signed),
      expiresAt: signed.expiresAt
    }
    requireSendable(draft, payload)
    call.starts.tidy(subject)
    call.starts.draft(
      {
        ...draft,
        summary: title,
        placeName: workspace?.name ?? project,
        presetRunId: input.preset?.runId ?? null,
        presetStepId: input.preset?.stepId ?? null
      },
      { text, value: payload }
    )
    return describeStart(call.caller, call.starts.require(draft.id, subject), { preview: true })
  })
}

/** Saves what is about to be reviewed. Nothing is asked of anyone yet. */
export const startPlanCommand = steppedCommand(planInput, plan)
