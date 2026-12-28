import { z } from 'zod'
import { AgentLaunchOptionSelectionParam } from './agent-launch-option-selection'
import { isAutomationAgentId, isPiBoltAutomationAgentId } from '../automation-agent-id'
import { isTuiAgent } from '../tui-agent-config'
import {
  OptionalBoolean,
  OptionalPlainString,
  OptionalPositiveInt,
  OptionalString,
  requiredNumber,
  requiredString
} from './rpc-param-primitives'
import { normalizeExecutionHostId } from '../execution-host'
import { isKnownTimeZone, unknownTimeZoneMessage } from '../automation-timezone'
import {
  getAutomationScheduleInputError,
  isRunnableAutomationSchedule
} from '../automation-schedule-parsing'
import {
  MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS,
  normalizeAutomationPrecheckTimeoutSeconds
} from '../automation-precheck'

export const TuiAgent = requiredString('Missing provider').refine(isTuiAgent, {
  message: 'Unknown provider'
})

/** A stored automation agent: a TUI agent, or Pi-Bolt's plugin id (chat only, checked below). */
export const AutomationAgent = requiredString('Missing provider').refine(isAutomationAgentId, {
  message: 'Unknown provider'
})

function refinePiBoltChatSurface(
  value: { agentId?: string; launchSurface?: string },
  ctx: z.RefinementCtx,
  path: string[]
): void {
  if (
    isPiBoltAutomationAgentId(value.agentId) &&
    value.launchSurface !== undefined &&
    value.launchSurface !== 'chat'
  ) {
    ctx.addIssue({
      code: 'custom',
      path: [...path, 'agentId'],
      message: 'Pi-Bolt automations run as chat.'
    })
  }
}

export const AutomationWorkspaceMode = z.enum(['existing', 'new_per_run']).optional()

export const SetupDecision = z.enum(['inherit', 'run', 'skip']).optional()

export const ExecutionHostId = requiredString('Missing host id').transform((value, ctx) => {
  const hostId = normalizeExecutionHostId(value)
  if (!hostId) {
    ctx.addIssue({ code: 'custom', message: 'Invalid host id' })
    return z.NEVER
  }
  return hostId
})

// Why: new input only; older clients send their own resolved zone, which Intl always knows.
const AutomationTimeZone = OptionalString.superRefine((value, ctx) => {
  if (value !== undefined && !isKnownTimeZone(value)) {
    ctx.addIssue({ code: 'custom', message: unknownTimeZoneMessage(value) })
  }
})

export const AutomationSchedule = requiredString('Missing trigger').superRefine((value, ctx) => {
  const message = getAutomationScheduleInputError(value)
  if (message) {
    ctx.addIssue({ code: 'custom', message })
  }
})

/** An edit may resend a stored schedule the strict input rules now refuse; the update handler
 *  applies them only to a changed value (automationUpdateScheduleInputError). */
const RunnableAutomationSchedule = requiredString('Missing trigger').refine(
  isRunnableAutomationSchedule,
  { message: 'Invalid automation trigger' }
)

/** The strict new-input refusal for an edit's schedule fields, skipped where a field resends
 *  its stored value, so older clients can still edit what they did not change. */
export function automationUpdateScheduleInputError(
  stored: { rrule: string; timezone?: string | null },
  updates: { rrule?: string; timezone?: string }
): string | null {
  if (updates.rrule !== undefined && updates.rrule !== stored.rrule) {
    const message = getAutomationScheduleInputError(updates.rrule)
    if (message) {
      return message
    }
  }
  if (
    updates.timezone !== undefined &&
    updates.timezone !== (stored.timezone ?? undefined) &&
    !isKnownTimeZone(updates.timezone)
  ) {
    return unknownTimeZoneMessage(updates.timezone)
  }
  return null
}

export const AutomationPrecheck = z
  .object({
    command: requiredString('Missing precheck command'),
    timeoutSeconds: OptionalPositiveInt.transform((value) =>
      normalizeAutomationPrecheckTimeoutSeconds(value)
    ).refine((value) => value <= MAX_AUTOMATION_PRECHECK_TIMEOUT_SECONDS, {
      message: 'Precheck timeout is too large'
    })
  })
  .nullable()
  .optional()

export const OptionalNullablePlainString = z
  .unknown()
  .transform((value) => (value === null || typeof value === 'string' ? value : undefined))
  .pipe(z.union([z.string(), z.null(), z.undefined()]))
  .optional()

// A GitHub identity is only usable with both fields present and non-blank.
const GithubIdentityField = z.string().refine((value) => value.trim().length > 0, {
  message: 'Required'
})

export const TaskProviderIdentity = z
  .discriminatedUnion('provider', [
    z
      .object({
        provider: z.literal('github'),
        // Why refine, not .trim(): normalizeTaskProviderIdentity treats a blank owner or repo as
        // no identity at all, so blank must be rejected here — but trimming would rewrite the
        // parsed value and change what the handler receives.
        owner: GithubIdentityField,
        repo: GithubIdentityField,
        host: z.string().optional()
      })
      .passthrough(),
    z
      .object({
        provider: z.literal('gitlab'),
        projectId: z.string().nullable().optional(),
        namespace: z.string().nullable().optional(),
        project: z.string().nullable().optional(),
        webUrl: z.string().nullable().optional()
      })
      .passthrough(),
    z
      .object({
        provider: z.literal('linear'),
        workspaceId: z.string().nullable().optional(),
        workspaceName: z.string().nullable().optional(),
        teamId: z.string().nullable().optional(),
        teamKey: z.string().nullable().optional()
      })
      .passthrough(),
    z
      .object({
        provider: z.literal('jira'),
        siteId: z.string().nullable().optional(),
        siteUrl: z.string().nullable().optional(),
        projectKey: z.string().nullable().optional()
      })
      .passthrough()
  ])
  .optional()
  .nullable()

export const TaskSourceContext = z
  .object({
    kind: z.literal('task-source'),
    provider: z.enum(['github', 'gitlab', 'linear', 'jira']),
    projectId: requiredString('Missing source project id'),
    hostId: ExecutionHostId,
    projectHostSetupId: OptionalNullablePlainString,
    repoId: OptionalNullablePlainString,
    providerIdentity: TaskProviderIdentity,
    accountLabel: OptionalNullablePlainString
  })
  .optional()
  .nullable()

export const WorkspaceRunContext = z
  .object({
    kind: z.literal('workspace-run'),
    projectId: requiredString('Missing run project id'),
    hostId: ExecutionHostId,
    projectHostSetupId: requiredString('Missing project host setup id'),
    repoId: requiredString('Missing repo id'),
    path: requiredString('Missing run path')
  })
  .optional()
  .nullable()

export const LaunchOverrides = AgentLaunchOptionSelectionParam.extend({
  // Retired: older clients still send it; the store folds it into extraAgentArgs.
  agentArgs: z.string().max(4096).optional()
})
  .optional()
  .nullable()

export const SshTargetGeneration = requiredNumber('Missing SSH target generation').refine(
  (value) => Number.isSafeInteger(value) && value >= 1,
  { message: 'Invalid SSH target generation' }
)

export const OwnedSshSelector = z.object({
  kind: z.literal('ssh'),
  targetId: requiredString('Missing SSH target id'),
  targetGeneration: SshTargetGeneration
})

/** Orphan is accepted here, unlike a destination: a record with no executable host is still deletable. */
export const OwnerPreconditionSelector = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('self') }),
  OwnedSshSelector,
  z.object({ kind: z.literal('orphan') })
])

export const DestinationSelector = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('self') }),
  OwnedSshSelector
])

export const ExpectedOwner = z.object({ selector: OwnerPreconditionSelector }).optional()

export const Destination = z.object({ selector: DestinationSelector }).optional()

export const ListScopeSelector = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('self') }),
  z.object({
    kind: z.literal('ssh'),
    targetId: requiredString('Missing SSH target id'),
    expectedTargetGeneration: SshTargetGeneration
  }),
  z.object({ kind: z.literal('orphan') })
])

/** An omitted selector is the legacy request; old clients keep the authority's complete list. */
export const AutomationList = z.object({ selector: ListScopeSelector.optional() })

export const AutomationId = z.object({
  id: requiredString('Missing automation id'),
  expectedOwner: ExpectedOwner
})

export const AutomationRuns = z.object({
  automationId: OptionalString,
  expectedOwner: ExpectedOwner,
  limit: OptionalPositiveInt,
  cursor: OptionalString,
  /** Reply with a byte-bounded page of rows whose output is cut to a preview. */
  preview: OptionalBoolean,
  /** Reply with this one full run as `{ run }`; requires `automationId`. */
  runId: OptionalString
})

// Why strict: null or a non-string must fail rather than fall back to "omitted", which preserves.
const ExtraAgentArgs = z.string({ message: 'Extra agent arguments must be text.' }).optional()
const ApprovedSetupHash = z.string().regex(/^[a-f0-9]{64}$/)

export const AutomationCreate = z
  .object({
    creationKey: OptionalString,
    name: requiredString('Missing automation name'),
    prompt: requiredString('Missing automation prompt'),
    precheck: AutomationPrecheck,
    agentId: AutomationAgent,
    launchSurface: z.enum(['terminal', 'chat']).optional(),
    extraAgentArgs: ExtraAgentArgs,
    launchOverrides: LaunchOverrides,
    runContext: WorkspaceRunContext,
    sourceContext: TaskSourceContext,
    repo: OptionalString,
    workspace: OptionalString,
    workspaceMode: AutomationWorkspaceMode,
    baseBranch: OptionalPlainString,
    setupDecision: SetupDecision,
    approvedSetupHash: ApprovedSetupHash.optional(),
    reuseSession: OptionalBoolean,
    timezone: AutomationTimeZone,
    rrule: AutomationSchedule,
    dtstart: requiredNumber('Missing trigger start time'),
    enabled: OptionalBoolean,
    missedRunGraceMinutes: OptionalPositiveInt,
    destination: Destination
  })
  .superRefine((value, ctx) => {
    // Why fail closed here: an older host's TUI-only schema rejects Pi-Bolt instead of
    // stripping it to a terminal agent, and this host refuses a terminal Pi-Bolt outright.
    if (isPiBoltAutomationAgentId(value.agentId) && value.launchSurface !== 'chat') {
      ctx.addIssue({
        code: 'custom',
        path: ['agentId'],
        message: 'Pi-Bolt automations run as chat.'
      })
    }
  })

export const AutomationUpdateFields = z
  .object({
    name: OptionalString,
    prompt: OptionalString,
    precheck: AutomationPrecheck,
    agentId: AutomationAgent.optional(),
    launchSurface: z.enum(['terminal', 'chat']).optional(),
    extraAgentArgs: ExtraAgentArgs,
    launchOverrides: LaunchOverrides,
    runContext: WorkspaceRunContext,
    sourceContext: TaskSourceContext,
    repo: OptionalString,
    workspace: OptionalString,
    workspaceMode: AutomationWorkspaceMode,
    // Why: update patches distinguish omitted from null so callers can clear a saved base branch.
    baseBranch: OptionalNullablePlainString,
    setupDecision: SetupDecision,
    approvedSetupHash: ApprovedSetupHash.nullable().optional(),
    reuseSession: OptionalBoolean,
    timezone: OptionalString,
    rrule: RunnableAutomationSchedule.optional(),
    dtstart: requiredNumber('Missing trigger start time').optional(),
    enabled: OptionalBoolean,
    missedRunGraceMinutes: OptionalPositiveInt
  })
  .superRefine((value, ctx) => {
    // An omitted surface preserves the stored one; persistence validates the merged record.
    refinePiBoltChatSurface(value, ctx, [])
  })

export const AutomationUpdate = z.object({
  id: requiredString('Missing automation id'),
  updates: AutomationUpdateFields,
  expectedOwner: ExpectedOwner,
  destination: Destination,
  // An edit relying on the current new-per-run mode is refused if the stored mode changed first.
  expectedWorkspaceMode: z.literal('new_per_run').optional()
})
