import { useMemo, useRef, useState } from 'react'
import { useStore } from 'zustand'
import { Repeat } from 'lucide-react'
import { toast } from 'sonner'
import { closeUnfocusedMonacoFindOrPreventDialogDismiss } from '@/components/editor/monaco-find-widget'
import { getAutomationPromptEditorRoot } from '@/components/automations/AutomationEditorPromptEditor'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { useDetectedAgents, type AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { translate } from '@/i18n/i18n'
import { getAgentCatalog, type AgentCatalogEntry } from '@/lib/agent-catalog'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/resolved-worktree-execution-host'
import { useAppStore } from '@/store'
import {
  defaultSessionPolicyForPreset,
  LoopCreateInputSchema,
  type LoopConfig,
  type LoopCreateInput
} from '../../../shared/fork-loops/loop-types'
import { parseExecutionHostId } from '../../../shared/execution-host'
import type { TuiAgent } from '../../../shared/tui-agent'
import {
  DEFAULT_DISABLED_TUI_AGENTS,
  filterEnabledTuiAgents
} from '../../../shared/tui-agent-selection'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { loopBudgetSetupProblem } from '../../../shared/fork-loops/loop-budget-setup'
import { raceSettingsRefusal } from '../../../shared/fork-loops/loop-race-eligibility'
import {
  LOOP_JUDGE_SUPPORT,
  rubricAssessorBinary
} from '../../../shared/fork-loops/loop-judge-support'
import { rubricSetupProblem } from '../../../shared/fork-loops/loop-rubric-setup'
import { tradeoffSetupProblem } from '../../../shared/fork-loops/loop-tradeoff-setup'
import { adaptiveConfigFromDraft, type AdaptiveBuild } from './adaptive/adaptive-config-from-draft'
import {
  createAdaptiveDraft,
  enableAdaptiveDraft,
  type AdaptiveDraft,
  type AdaptiveFieldError
} from './adaptive/adaptive-draft-state'
import { agentPlanProblemText } from './adaptive/agent-plan-text'
import {
  adaptiveHostSupport,
  budgetSetupProblemText,
  tradeoffSetupProblemText,
  useLoopHostCapabilities
} from './adaptive/adaptive-host-support'
import { rubricSetupProblemText } from './adaptive/rubric-setup-problem-label'
import { LoopSetupGoal } from './adaptive/LoopSetupGoal'
import { useRaceUnavailableReason } from './adaptive/use-race-unavailable-reason'
import { useIsFolderWorkspace } from './loop-config-fields'
import {
  loopActionBlockText,
  loopContactBlock,
  loopHostContact,
  loopOwnerEnvironmentId,
  type LoopActionBlock
} from './loop-host'
import { runLoopAction } from './loop-host-api'
import { selectLoopsForWorktree, type LoopSetupPrefill } from './loops-slice'
import { handoffDraft, handoffErrorField, handoffFromDraft } from './LoopHandoffFields'
import { refereeFromChoice } from './LoopRefereeField'
import type { FieldError, LoopSetupDraft } from './LoopSetupAdvancedFields'
import { pairedLoopsStore } from './paired-loops-store'
import { useWatchPairedLoops } from './use-paired-loops'
import { LoopSetupPromptPane } from './LoopSetupPromptPane'
import { LoopSetupSettingsSidebar, presetLabel } from './LoopSetupSettingsSidebar'

const DEFAULT_MAX_ITERATIONS = '10'
const COST_REPORTING_AGENTS: readonly string[] = ['claude', 'codex']
const AUTO_NAME_MAX_LENGTH = 48
const DEFAULT_CHECK_TIMEOUT_SECONDS = '300'

const NO_GOAL_ERRORS: ReadonlySet<AdaptiveFieldError> = new Set()

function createInitialDraft(
  prefill: LoopSetupPrefill | undefined
): LoopSetupDraft & { adaptive: AdaptiveDraft } {
  return {
    name: prefill?.name ?? '',
    agent: null,
    preset: 'until-done',
    prompt: prefill?.prompt ?? '',
    repeatQueue: false,
    queueItems: [],
    intervalMinutes: '30',
    anchor: 'from-end',
    sessionPolicy: defaultSessionPolicyForPreset('until-done'),
    maxIterations: DEFAULT_MAX_ITERATIONS,
    maxActiveMinutes: '',
    maxCostUsd: '',
    checkCommand: '',
    checkTimeoutSeconds: DEFAULT_CHECK_TIMEOUT_SECONDS,
    checkRunWhen: 'every-iteration',
    evaluatorCondition: '',
    protectedPaths: '',
    ...handoffDraft(undefined),
    noProgress: true,
    checkpointCommits: false,
    askBeforeNext: false,
    resumeAtLimitReset: false,
    referee: 'off',
    adaptive: createAdaptiveDraft()
  }
}

function autoName(draft: LoopSetupDraft): string {
  const firstLine = draft.prompt.trim().split('\n')[0] ?? ''
  return draft.name.trim() || firstLine.slice(0, AUTO_NAME_MAX_LENGTH) || presetLabel(draft.preset)
}

const FIELD_ERROR_BY_PATH: Record<string, FieldError> = {
  'config.pacing.minutes': 'interval',
  'config.caps.maxIterations': 'iterations',
  'config.caps.maxActiveMinutes': 'activeMinutes',
  'config.done.check.timeoutSeconds': 'checkTimeout',
  'config.caps.maxCostUsd': 'cost'
}

/** Empty text means "unset"; anything else that is not a valid number is left for the schema to reject. */
function optionalNumber(text: string): number | undefined {
  return text.trim() === '' ? undefined : Number(text)
}

function capsFromDraft(draft: LoopSetupDraft, showCost: boolean): LoopConfig['caps'] {
  return {
    maxIterations: optionalNumber(draft.maxIterations),
    maxActiveMinutes: optionalNumber(draft.maxActiveMinutes),
    maxCostUsd: showCost ? optionalNumber(draft.maxCostUsd) : undefined
  }
}

/** Builds the create payload and reports invalid fields by running it through `LoopCreateInputSchema`. */
function buildLoopCreateInput(
  draft: LoopSetupDraft,
  worktreeId: string,
  agent: TuiAgent,
  showCost: boolean,
  allowCheckpointCommits: boolean,
  goal: AdaptiveBuild | null
): { input: LoopCreateInput } | { errors: Set<FieldError> } {
  const checkCommand = draft.checkCommand.trim()
  const evaluatorCondition = draft.evaluatorCondition.trim()
  const protectedPaths = draft.protectedPaths
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
  const handoff = handoffFromDraft(draft)
  const config: LoopConfig = {
    promptSource:
      draft.preset === 'queue'
        ? { kind: 'queue', repeatQueue: draft.repeatQueue }
        : { kind: 'repeat', body: draft.prompt.trim() },
    pacing:
      draft.preset === 'interval'
        ? {
            kind: 'interval',
            minutes: optionalNumber(draft.intervalMinutes) ?? Number.NaN,
            anchor: draft.anchor
          }
        : { kind: 'on-idle' },
    sessionPolicy: draft.sessionPolicy,
    done: {
      ...(checkCommand !== '' && !goal
        ? {
            check: {
              command: checkCommand,
              timeoutSeconds: optionalNumber(draft.checkTimeoutSeconds) ?? Number.NaN,
              runWhen: draft.checkRunWhen
            }
          }
        : {}),
      ...(evaluatorCondition !== '' && !goal
        ? { evaluator: { condition: evaluatorCondition } }
        : {})
    },
    caps: capsFromDraft(draft, showCost),
    noProgress: draft.noProgress,
    protectedPaths: protectedPaths.length > 0 ? protectedPaths : undefined,
    checkpointCommits: allowCheckpointCommits && draft.checkpointCommits,
    askBeforeNext: draft.askBeforeNext,
    resumeAtLimitReset: draft.resumeAtLimitReset,
    ...(handoff ? { handoff } : {}),
    ...(goal && 'adaptive' in goal
      ? { ...goal, referee: refereeFromChoice(draft.referee, undefined) }
      : {})
  }
  const input: LoopCreateInput = {
    worktreeId,
    name: autoName(draft),
    agent,
    ...(draft.launchOverrides ? { launchOverrides: draft.launchOverrides } : {}),
    preset: draft.preset,
    config,
    ...(draft.preset === 'queue'
      ? { queueItems: draft.queueItems.map((item) => item.body.trim()) }
      : {})
  }
  const errors = new Set<FieldError>()
  if (draft.preset !== 'queue' && draft.prompt.trim() === '') {
    errors.add('prompt')
  }
  if (draft.preset === 'queue') {
    if (draft.queueItems.length === 0) {
      errors.add('queue')
    } else if (draft.queueItems.some((item) => item.body.trim() === '')) {
      errors.add('queueItem')
    }
  }
  for (const issue of LoopCreateInputSchema.safeParse(input).error?.issues ?? []) {
    const field = issue.path.includes('handoff')
      ? handoffErrorField(issue.path.slice(issue.path.indexOf('handoff') + 1))
      : FIELD_ERROR_BY_PATH[issue.path.join('.')]
    if (field) {
      errors.add(field)
    }
  }
  return errors.size > 0 ? { errors } : { input }
}

function detectionTargetForHost(
  hostId: string | null,
  worktreeId: string
): AgentDetectionTarget | undefined {
  const host = parseExecutionHostId(hostId)
  if (!host) {
    return undefined
  }
  if (host.kind === 'ssh') {
    return { kind: 'ssh', connectionId: host.targetId }
  }
  if (host.kind === 'runtime') {
    return { kind: 'runtime', environmentId: host.environmentId, worktreeId }
  }
  return { kind: 'local' }
}

function useSelectableAgents(worktreeId: string): {
  agents: AgentCatalogEntry[]
  isLocalHost: boolean
  target: AgentDetectionTarget | undefined
} {
  // routes by the worktree's own host; the shared hook falls back to the Active Server setting
  const hostId = useAppStore((s) => getResolvedExecutionHostIdForWorktree(s, worktreeId))
  const target = useMemo(() => detectionTargetForHost(hostId, worktreeId), [hostId, worktreeId])
  const { detectedIds } = useDetectedAgents(target)
  const defaultAgent = useAppStore((s) => s.settings?.defaultTuiAgent)
  const disabledAgents = useAppStore(
    (s) => s.settings?.disabledTuiAgents ?? DEFAULT_DISABLED_TUI_AGENTS
  )
  const enabled = detectedIds ? filterEnabledTuiAgents(detectedIds, disabledAgents) : []
  const isDefault = (id: TuiAgent): number => (id === defaultAgent ? 0 : 1)
  const agents = getAgentCatalog()
    .filter((entry) => enabled.includes(entry.id))
    .sort((a, b) => isDefault(a.id) - isDefault(b.id))
  return { agents, isLocalHost: target?.kind === 'local', target }
}

/** Whether the workspace already runs a loop, on this app or on the paired host that owns it. */
function useHasRunningLoop(
  worktreeId: string,
  ownerEnvironmentId: string | null | undefined
): boolean {
  useWatchPairedLoops(
    useMemo(() => (ownerEnvironmentId ? [ownerEnvironmentId] : []), [ownerEnvironmentId])
  )
  const localLoops = useAppStore((s) => selectLoopsForWorktree(s, worktreeId))
  const pairedLoops = useStore(pairedLoopsStore, (s) =>
    ownerEnvironmentId ? s.reads.get(ownerEnvironmentId)?.loops : null
  )
  return [...localLoops, ...(pairedLoops ?? [])].some(
    (loop) => loop.worktreeId === worktreeId && loop.state === 'running'
  )
}

function LoopSetupForm({
  worktreeId,
  prefill,
  onOpenChange
}: {
  worktreeId: string
  prefill: LoopSetupPrefill | undefined
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const [draft, setDraft] = useState(() => createInitialDraft(prefill))
  const [submitting, setSubmitting] = useState(false)
  const { agents, isLocalHost, target } = useSelectableAgents(worktreeId)
  const defaultAgent = useAppStore((s) => s.settings?.defaultTuiAgent ?? null)
  const ownerEnvironmentId = useAppStore((s) => loopOwnerEnvironmentId(s, worktreeId))
  const ownerContactBlock = useAppStore((s) =>
    ownerEnvironmentId
      ? loopContactBlock(loopHostContact(s.runtimeStatusByEnvironmentId.get(ownerEnvironmentId)))
      : null
  )
  const hasRunningLoop = useHasRunningLoop(worktreeId, ownerEnvironmentId)
  const block: LoopActionBlock | null =
    ownerEnvironmentId === undefined
      ? 'owner-ambiguous'
      : ownerEnvironmentId === null && target?.kind === 'ssh'
        ? 'ssh-unsupported'
        : ownerContactBlock

  const isFolderWorkspace = useIsFolderWorkspace(worktreeId)

  const host: RuntimeClientTarget | null = ownerEnvironmentId
    ? { kind: 'environment', environmentId: ownerEnvironmentId }
    : ownerEnvironmentId === null
      ? { kind: 'local' }
      : null
  const capabilities = useLoopHostCapabilities(host)
  const support = adaptiveHostSupport(capabilities)
  const raceUnavailable = useRaceUnavailableReason(worktreeId, host, capabilities)

  const agent = draft.agent ?? agents[0]?.id ?? null
  const showCost = agent !== null && COST_REPORTING_AGENTS.includes(agent) && isLocalHost
  const goal = draft.adaptive.enabled
    ? adaptiveConfigFromDraft(
        // like the cost cap, an amount in a field that is hidden now doesn't count
        showCost
          ? draft.adaptive
          : {
              ...draft.adaptive,
              finalCheckCostUsd: '',
              race: { ...draft.adaptive.race, workerCostUsd: '' }
            },
        { isQueue: draft.preset === 'queue', stored: {} }
      )
    : null
  const adaptive = goal && 'adaptive' in goal ? goal.adaptive : null
  const goalErrors = goal && 'errors' in goal ? goal.errors : NO_GOAL_ERRORS
  const caps = capsFromDraft(draft, showCost)
  const assessorBinary = agent ? rubricAssessorBinary(agent, adaptive?.assessor) : null
  const rubricProblem =
    adaptive && agent
      ? rubricSetupProblem({
          config: {
            adaptive,
            caps,
            protectedPaths: draft.protectedPaths.trim() === '' ? undefined : [draft.protectedPaths]
          },
          workspaceKind: isFolderWorkspace ? 'folder' : 'git',
          agent,
          callsAreMetered: support.budget,
          judgeReadsScreenshots:
            support.rubricScreenshots &&
            assessorBinary !== null &&
            LOOP_JUDGE_SUPPORT[assessorBinary].readsPictures
        })
      : null
  const budgetProblem =
    goal && 'adaptive' in goal && agent && support.budget
      ? loopBudgetSetupProblem({ config: { ...goal, caps }, agent })
      : null
  const tradeoffProblem =
    goal && 'adaptive' in goal
      ? tradeoffSetupProblem({
          config: {
            ...goal,
            protectedPaths: draft.protectedPaths.trim() === '' ? undefined : [draft.protectedPaths]
          },
          workspaceKind: isFolderWorkspace ? 'folder' : 'git'
        })
      : null
  const agentPlanProblem =
    goal && 'adaptive' in goal
      ? agentPlanProblemText(
          {
            config: {
              ...goal,
              caps,
              noProgress: draft.noProgress,
              protectedPaths:
                draft.protectedPaths.trim() === '' ? undefined : [draft.protectedPaths]
            },
            workspaceKind: isFolderWorkspace ? 'folder' : 'git',
            callsAreMetered: support.budget
          },
          support
        )
      : null
  const raceConfig = goal && 'adaptive' in goal ? { ...goal, caps } : null
  const raceBlocked =
    raceConfig?.race !== undefined &&
    (raceUnavailable !== null || raceSettingsRefusal(raceConfig) !== null)
  const goalBlocked =
    draft.adaptive.enabled &&
    (goalErrors.size > 0 ||
      rubricProblem !== null ||
      budgetProblem !== null ||
      tradeoffProblem !== null ||
      agentPlanProblem !== null ||
      raceBlocked ||
      support.blockedReason !== null)
  const built = agent
    ? buildLoopCreateInput(draft, worktreeId, agent, showCost, !isFolderWorkspace, goal)
    : null
  const errors = built && 'errors' in built ? built.errors : new Set<FieldError>()
  const update = (patch: Partial<LoopSetupDraft>): void =>
    setDraft((d) => ({ ...d, ...patch, adaptive: patch.adaptive ?? d.adaptive }))

  const submit = async (): Promise<void> => {
    if (!built || !('input' in built) || submitting || block || goalBlocked) {
      return
    }
    setSubmitting(true)
    try {
      // Always sent, so a host that didn't issue the draft refuses it instead of losing track.
      const input = prefill ? { ...built.input, operationId: prefill.operationId } : built.input
      await runLoopAction(host, (api) => api.create(input))
      onOpenChange(false)
    } catch (error) {
      toast.error(translate('fork.loops.setup.createFailed', 'Could not start the loop.'), {
        description: error instanceof Error ? error.message : undefined
      })
      setSubmitting(false)
    }
  }

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <div className="flex min-h-0 flex-1 flex-row">
        <LoopSetupPromptPane
          draft={draft}
          errors={errors}
          update={update}
          namePlaceholder={autoName(draft)}
          warning={
            block
              ? loopActionBlockText(block)
              : hasRunningLoop
                ? translate(
                    'fork.loops.setup.runningLoopWarning',
                    'This workspace already has a running loop. A second loop edits the same files at the same time.'
                  )
                : null
          }
          goal={
            draft.adaptive.enabled ? (
              <LoopSetupGoal
                draft={draft}
                goal={draft.adaptive}
                update={update}
                errors={goalErrors}
                adaptive={adaptive}
                caps={caps}
                support={support}
                rubricProblem={rubricProblem && rubricSetupProblemText(rubricProblem)}
                budgetProblem={budgetProblem && budgetSetupProblemText(budgetProblem)}
                worktreeId={worktreeId}
                agent={agent}
                host={block ? null : host}
                showCost={showCost}
              />
            ) : null
          }
          onDismiss={() => onOpenChange(false)}
        />
        <LoopSetupSettingsSidebar
          draft={draft}
          errors={errors}
          update={update}
          target={target}
          agent={agent}
          defaultAgent={defaultAgent}
          showCost={showCost}
          showCheckpointCommits={!isFolderWorkspace}
          copiesWorkspace={host?.kind === 'local' ? worktreeId : null}
          goal={draft.adaptive}
          goalErrors={goalErrors}
          support={support}
          tradeoffProblem={tradeoffProblem && tradeoffSetupProblemText(tradeoffProblem)}
          agentPlanProblem={agentPlanProblem}
          raceLoop={{
            worktreeId,
            target,
            agent,
            overrides: draft.launchOverrides,
            unavailable: raceUnavailable,
            config: raceConfig
          }}
          onModeChange={(enabled) =>
            update({
              adaptive: enabled
                ? enableAdaptiveDraft(draft.adaptive, draft)
                : { ...draft.adaptive, enabled }
            })
          }
          onAgentChange={(agent, launchOverrides) => update({ agent, launchOverrides })}
        />
      </div>
      <div className="flex items-center justify-between gap-3 border-t border-border/50 px-5 py-3">
        <p className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <Repeat className="size-3.5 shrink-0" />
          <span className="truncate">
            {translate(
              'fork.loops.setup.description',
              'Run an agent in this workspace over and over until the work is done.'
            )}
          </span>
        </p>
        <div className="flex shrink-0 justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {translate('fork.loops.setup.cancel', 'Cancel')}
          </Button>
          <Button
            type="submit"
            disabled={!built || 'errors' in built || submitting || block !== null || goalBlocked}
          >
            {translate('fork.loops.setup.start', 'Start loop')}
          </Button>
        </div>
      </div>
    </form>
  )
}

/** Collects a loop's configuration and starts it on the host that owns the workspace. */
export function LoopSetupDialog({
  open,
  worktreeId,
  prefill,
  onOpenChange
}: {
  open: boolean
  worktreeId: string
  prefill?: LoopSetupPrefill
  onOpenChange: (open: boolean) => void
}): React.JSX.Element {
  const dialogContentRef = useRef<HTMLDivElement>(null)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={dialogContentRef}
        aria-describedby={undefined}
        className="h-[min(880px,90vh)] w-[min(1080px,calc(100vw-2rem))] max-w-[calc(100vw-2rem)] grid-rows-[minmax(0,1fr)] overflow-hidden sm:max-w-[1080px]"
        onOpenAutoFocus={(event) => event.preventDefault()}
        onEscapeKeyDown={(event) => {
          if (
            closeUnfocusedMonacoFindOrPreventDialogDismiss({
              root: getAutomationPromptEditorRoot(dialogContentRef.current),
              eventTarget: event.target
            })
          ) {
            event.preventDefault()
          }
        }}
      >
        {/* why: DialogContent's padding is lint-locked, so the edge-to-edge panes cancel it here */}
        <div className="-m-6 flex min-h-0 flex-col">
          <div className="flex items-center border-b border-border/50 px-5 py-2.5 pr-12">
            <DialogTitle>{translate('fork.loops.setup.title', 'New loop')}</DialogTitle>
          </div>
          <LoopSetupForm worktreeId={worktreeId} prefill={prefill} onOpenChange={onOpenChange} />
        </div>
      </DialogContent>
    </Dialog>
  )
}
