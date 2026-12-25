import { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import type { AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { translate } from '@/i18n/i18n'
import {
  LoopEditPatchSchema,
  type LoopConfig,
  type LoopEditPatch,
  type LoopSnapshot
} from '../../../shared/fork-loops/loop-types'
import type { LoopHandoffConfig } from '../../../shared/fork-loops/loop-handoff'
import type { LoopRefereeConfig } from '../../../shared/fork-loops/loop-referee'
import { loopBudgetSetupProblem } from '../../../shared/fork-loops/loop-budget-setup'
import { hasRubric } from '../../../shared/fork-loops/loop-config-capabilities'
import { raceSettingsRefusal } from '../../../shared/fork-loops/loop-race-eligibility'
import { rubricSetupProblem } from '../../../shared/fork-loops/loop-rubric-setup'
import { tradeoffSetupProblem } from '../../../shared/fork-loops/loop-tradeoff-setup'
import type { RuntimeClientTarget } from '../../../shared/runtime-client-target'
import { adaptiveConfigFromDraft } from './adaptive/adaptive-config-from-draft'
import {
  adaptiveDraftFrom,
  enableAdaptiveDraft,
  readableGoal,
  type AdaptiveDraft,
  type AdaptiveFieldError
} from './adaptive/adaptive-draft-state'
import { agentPlanProblemText } from './adaptive/agent-plan-text'
import {
  adaptiveHostSupport,
  budgetSetupProblemText,
  rubricSetupProblemText,
  tradeoffSetupProblemText,
  useLoopHostCapabilities
} from './adaptive/adaptive-host-support'
import { AdaptiveAdvancedFields } from './adaptive/AdaptiveAdvancedFields'
import { AdaptiveGoalSection } from './adaptive/AdaptiveGoalSection'
import { LoopModeField } from './adaptive/LoopModeField'
import { RaceFields } from './adaptive/RaceFields'
import { useRaceUnavailableReason } from './adaptive/use-race-unavailable-reason'
import {
  LoopSetupAdvancedFields,
  type FieldError,
  type LoopSetupDraft
} from './LoopSetupAdvancedFields'
import { CheckboxField, SelectField, TextField } from './LoopLabeledFields'
import {
  handoffDraft,
  handoffErrorField,
  handoffFromDraft,
  pathLines,
  type LoopHandoffDraft
} from './LoopHandoffFields'
import { mergeExactCopies } from './loop-exact-copies'
import { LoopRefereeField, refereeFromChoice } from './LoopRefereeField'
import { canonicalJson, mergeList, mergeUserChanges } from './user-change-merge'
import {
  IntervalFields,
  MaxIterationsField,
  PromptField,
  SessionPolicyField,
  useIsFolderWorkspace
} from './loop-config-fields'

const NO_GOAL_ERRORS: ReadonlySet<AdaptiveFieldError> = new Set()

type PacingKind = 'on-idle' | 'interval'
type EditDraft = LoopSetupDraft & {
  pacingKind: PacingKind
  adaptive: AdaptiveDraft
}

const DEFAULT_INTERVAL_MINUTES = '30'
const DEFAULT_CHECK_TIMEOUT_SECONDS = '300'

const LOCAL_HOST: RuntimeClientTarget = { kind: 'local' }

/** Flow queries aren't shown. */
type EditedKey = Exclude<keyof LoopConfig, 'checkpoints' | 'flowQueries'>

// a setting missing here would be read but never saved, so the type asks for every one
const EDITED_CONFIG: Record<EditedKey, true> = {
  promptSource: true,
  pacing: true,
  sessionPolicy: true,
  done: true,
  caps: true,
  noProgress: true,
  protectedPaths: true,
  checkpointCommits: true,
  askBeforeNext: true,
  resumeAtLimitReset: true,
  adaptive: true,
  budget: true,
  handoff: true,
  referee: true,
  agents: true,
  race: true,
  resetApproval: true
}

function isConfigKey(key: string): key is EditedKey {
  return Object.hasOwn(EDITED_CONFIG, key)
}

const CONFIG_KEYS = Object.keys(EDITED_CONFIG).filter(isConfigKey)

const FIELD_ERROR_BY_PATH: Record<string, FieldError> = {
  'pacing.minutes': 'interval',
  'caps.maxIterations': 'iterations',
  'caps.maxActiveMinutes': 'activeMinutes',
  'caps.maxCostUsd': 'cost',
  'done.check.timeoutSeconds': 'checkTimeout'
}

function draftFromLoop(loop: LoopSnapshot): EditDraft {
  const { config } = loop
  const { promptSource, pacing, done, caps } = config
  return {
    name: loop.name,
    agent: loop.agent,
    preset: loop.preset,
    prompt: promptSource.kind === 'repeat' ? promptSource.body : '',
    repeatQueue: promptSource.kind === 'queue' ? promptSource.repeatQueue : false,
    queueItems: [],
    pacingKind: pacing.kind,
    intervalMinutes: pacing.kind === 'interval' ? String(pacing.minutes) : DEFAULT_INTERVAL_MINUTES,
    anchor: pacing.kind === 'interval' ? pacing.anchor : 'from-end',
    sessionPolicy: config.sessionPolicy,
    maxIterations: String(caps.maxIterations ?? ''),
    maxActiveMinutes: String(caps.maxActiveMinutes ?? ''),
    maxCostUsd: String(caps.maxCostUsd ?? ''),
    checkCommand: done.check?.command ?? '',
    checkTimeoutSeconds: String(done.check?.timeoutSeconds ?? DEFAULT_CHECK_TIMEOUT_SECONDS),
    checkRunWhen: done.check?.runWhen ?? 'every-iteration',
    evaluatorCondition: done.evaluator?.condition ?? '',
    protectedPaths: (config.protectedPaths ?? []).join('\n'),
    noProgress: config.noProgress,
    checkpointCommits: config.checkpointCommits,
    askBeforeNext: config.askBeforeNext,
    resumeAtLimitReset: config.resumeAtLimitReset,
    ...handoffDraft(config.handoff),
    referee: config.referee?.mode ?? 'off',
    adaptive: adaptiveDraftFrom(readableGoal(config.adaptive), config)
  }
}

/** Empty text means "unset"; anything else that is not a valid number is left for the schema to reject. */
function optionalNumber(text: string): number | undefined {
  return text.trim() === '' ? undefined : Number(text)
}

/** A goal a newer Quirky wrote. It's shown as it is, and saving never touches it. */
function hasUnreadableGoal(config: LoopConfig): boolean {
  return config.adaptive !== undefined && readableGoal(config.adaptive) === null
}

function hasGoal(draft: EditDraft, source: LoopConfig): boolean {
  return draft.adaptive.enabled || hasUnreadableGoal(source)
}

/** Without a goal there is nothing to judge progress by, and hosts refuse the pair. */
function refereeFromDraft(
  draft: EditDraft,
  source: LoopConfig,
  current: LoopRefereeConfig | undefined
): LoopRefereeConfig | undefined {
  return hasGoal(draft, source) ? refereeFromChoice(draft.referee, current) : undefined
}

function goalFromDraft(draft: EditDraft, source: LoopConfig) {
  return draft.adaptive.enabled
    ? adaptiveConfigFromDraft(draft.adaptive, {
        isQueue: source.promptSource.kind === 'queue',
        stored: source
      })
    : null
}

function configFromDraft(draft: EditDraft, source: LoopConfig): LoopConfig {
  const goal = goalFromDraft(draft, source)
  const checkCommand = draft.checkCommand.trim()
  const evaluatorCondition = draft.evaluatorCondition.trim()
  const maxIterations = optionalNumber(draft.maxIterations)
  const maxActiveMinutes = optionalNumber(draft.maxActiveMinutes)
  const maxCostUsd = optionalNumber(draft.maxCostUsd)
  return {
    promptSource:
      source.promptSource.kind === 'queue'
        ? { kind: 'queue', repeatQueue: draft.repeatQueue }
        : { kind: 'repeat', body: draft.prompt.trim() },
    pacing:
      draft.pacingKind === 'interval'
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
    caps: {
      ...(maxIterations === undefined ? {} : { maxIterations }),
      ...(maxActiveMinutes === undefined ? {} : { maxActiveMinutes }),
      ...(maxCostUsd === undefined ? {} : { maxCostUsd })
    },
    noProgress: draft.noProgress,
    protectedPaths: pathLines(draft.protectedPaths),
    checkpointCommits: draft.checkpointCommits,
    askBeforeNext: draft.askBeforeNext,
    resumeAtLimitReset: draft.resumeAtLimitReset,
    handoff: handoffFromDraft(draft, source.handoff),
    referee: refereeFromDraft(draft, source, source.referee),
    ...(goal && 'adaptive' in goal ? goal : {})
  }
}

/** Merges the fields the form shows; everything else in the handoff stays as the host has it. */
function mergeHandoff(
  draft: LoopHandoffDraft,
  opened: LoopHandoffConfig | undefined,
  live: LoopHandoffConfig | undefined
): LoopHandoffConfig | undefined {
  const before = handoffDraft(opened)
  const current = handoffDraft(live)
  return handoffFromDraft(
    {
      handoffPolicy:
        draft.handoffPolicy === before.handoffPolicy ? current.handoffPolicy : draft.handoffPolicy,
      // based on the user's list, so the order they chose survives
      handoffFiles:
        draft.handoffFiles === before.handoffFiles
          ? current.handoffFiles
          : mergeList(
              pathLines(before.handoffFiles),
              pathLines(current.handoffFiles),
              pathLines(draft.handoffFiles)
            ).join('\n'),
      handoffCopies: mergeExactCopies(
        before.handoffCopies,
        draft.handoffCopies,
        current.handoffCopies
      )
    },
    live
  )
}

/** What only a goal this form can read may change. */
const GOAL_KEYS: ReadonlySet<EditedKey> = new Set(['adaptive', 'budget', 'done', 'race'])
/** Merged field by field, so saving keeps what another client changed next to it. */
const MERGED_KEYS: readonly (keyof LoopConfig)[] = ['caps', 'done', 'protectedPaths', 'handoff']

/** Whether saving would undo what another client changed, in a setting that is only sent whole. */
function replacesNewerSetting(
  patch: LoopEditPatch,
  seen: LoopSnapshot,
  live: LoopSnapshot
): boolean {
  return (
    (patch.name !== undefined && live.name !== seen.name) ||
    [...CONFIG_KEYS, 'checkpoints' as const].some(
      (key) =>
        Object.hasOwn(patch, key) &&
        !MERGED_KEYS.includes(key) &&
        canonicalJson(live.config[key]) !== canonicalJson(seen.config[key])
    )
  )
}

/** Only what the user changed, laid over the settings in `live`. */
function editPatch(draft: EditDraft, baseline: LoopSnapshot, live: LoopConfig): LoopEditPatch {
  const next = configFromDraft(draft, baseline.config)
  // read back through the draft, so settings the form cannot show never count as changed
  const before = configFromDraft(draftFromLoop(baseline), baseline.config)
  const overLive = {
    ...next,
    caps: mergeUserChanges(before.caps, next.caps, live.caps),
    done: mergeUserChanges(before.done, next.done, live.done),
    protectedPaths: mergeUserChanges(
      before.protectedPaths,
      next.protectedPaths,
      live.protectedPaths
    ),
    handoff: mergeHandoff(draft, baseline.config.handoff, live.handoff ?? baseline.config.handoff),
    referee: refereeFromDraft(draft, baseline.config, live.referee ?? baseline.config.referee)
  }
  const patch: LoopEditPatch = {}
  const name = draft.name.trim()
  if (name !== baseline.name) {
    patch.name = name
  }
  const unreadableGoal = hasUnreadableGoal(baseline.config)
  for (const key of CONFIG_KEYS) {
    if (unreadableGoal && GOAL_KEYS.has(key)) {
      continue
    }
    if (canonicalJson(next[key]) !== canonicalJson(before[key])) {
      Object.assign(patch, { [key]: overLive[key] ?? null })
    }
  }
  // the host itself drops the policy of a loop that becomes Standard
  if (
    draft.adaptive.enabled &&
    canonicalJson(next.checkpoints) !== canonicalJson(baseline.config.checkpoints)
  ) {
    patch.checkpoints = next.checkpoints ?? null
  }
  return patch
}

function invalidFields(
  draft: EditDraft,
  baseline: LoopSnapshot,
  patch: LoopEditPatch
): ReadonlySet<FieldError> {
  const errors = new Set<FieldError>()
  if (draft.name.trim() === '') {
    errors.add('name')
  }
  if (baseline.config.promptSource.kind === 'repeat' && draft.prompt.trim() === '') {
    errors.add('prompt')
  }
  for (const issue of LoopEditPatchSchema.safeParse(patch).error?.issues ?? []) {
    const field =
      issue.path[0] === 'handoff'
        ? handoffErrorField(issue.path.slice(1))
        : FIELD_ERROR_BY_PATH[issue.path.join('.')]
    if (field) {
      errors.add(field)
    }
  }
  return errors
}

function agentTargetOf(
  target: RuntimeClientTarget | null,
  worktreeId: string
): AgentDetectionTarget | undefined {
  return target?.kind === 'environment'
    ? { kind: 'runtime', environmentId: target.environmentId, worktreeId }
    : (target ?? undefined)
}

/** Edits every setting of a running or paused loop; the queue items and agent stay as created. */
export function LoopEditForm({
  loop,
  target = LOCAL_HOST,
  busy,
  onSave,
  onCancel
}: {
  loop: LoopSnapshot
  /** The host that runs the loop; null when no single one can be named. */
  target?: RuntimeClientTarget | null
  busy: boolean
  /** `patchOver` lays the user's changes over the loop as its host has it now, or throws. */
  onSave: (patchOver: (live: LoopSnapshot) => LoopEditPatch) => void
  onCancel: () => void
}): React.JSX.Element {
  const idPrefix = useId()
  // the draft is compared with what it was filled from, not with a loop that changed since
  const [baseline] = useState(loop)
  const [draft, setDraft] = useState<EditDraft>(() => draftFromLoop(baseline))
  const isFolderWorkspace = useIsFolderWorkspace(loop.worktreeId)
  const update = (change: Partial<EditDraft>): void => setDraft((d) => ({ ...d, ...change }))
  const patch = editPatch(draft, baseline, loop.config)
  const errors = invalidFields(draft, baseline, patch)
  const goalResult = goalFromDraft(draft, baseline.config)
  const goalErrors = goalResult && 'errors' in goalResult ? goalResult.errors : NO_GOAL_ERRORS
  const isValid = errors.size === 0 && goalErrors.size === 0
  const unchanged = Object.keys(patch).length === 0
  const showCost = loop.costUsd !== undefined || loop.config.caps.maxCostUsd !== undefined
  const isQueue = baseline.config.promptSource.kind === 'queue'
  const section = { draft, errors, update }
  const capabilities = useLoopHostCapabilities(target)
  const support = adaptiveHostSupport(capabilities)
  const raceUnavailable = useRaceUnavailableReason(loop.worktreeId, target, capabilities)
  const goal = draft.adaptive
  const updateGoal = (patch: Partial<AdaptiveDraft>): void =>
    update({ adaptive: { ...goal, ...patch } })
  const next = configFromDraft(draft, baseline.config)
  const wasAdaptive = baseline.config.adaptive !== undefined
  const unreadableGoal = hasUnreadableGoal(baseline.config)
  const rubricProblem =
    next.adaptive && hasRubric(next.adaptive)
      ? rubricSetupProblem({
          config: next,
          workspaceKind: isFolderWorkspace ? 'folder' : 'git',
          agent: loop.agent,
          callsAreMetered: support.budget
        })
      : null
  const budgetProblem =
    next.adaptive && support.budget
      ? loopBudgetSetupProblem({ config: next, agent: loop.agent }, baseline.config)
      : null
  const tradeoffProblem = tradeoffSetupProblem({
    config: next,
    workspaceKind: isFolderWorkspace ? 'folder' : 'git'
  })
  const planProblemOf = (config: LoopConfig): string | null =>
    agentPlanProblemText(
      {
        config,
        workspaceKind: isFolderWorkspace ? 'folder' : 'git',
        callsAreMetered: support.budget
      },
      support
    )
  const agentPlanProblem = planProblemOf(next)
  // like the host, which lets other edits through beside a plan that never fitted
  const agentPlanBlocked =
    agentPlanProblem !== null &&
    (Boolean(patch.agents) || agentPlanProblem !== planProblemOf(baseline.config))
  const builder = loop.agents?.builder
  const { model: ownModel, effort: ownEffort } = loop.ownAgent ?? {}
  const mainModel = ownModel ?? (builder?.isMain ? (builder.model ?? undefined) : undefined)
  const replacesNewer = isValid && replacesNewerSetting(patch, baseline, loop)
  const goalChanged = wasAdaptive && isValid && Boolean(patch.adaptive)
  // like the host, which lets other edits through beside race settings that no longer fit
  const raceBlocked =
    Boolean(patch.race) && (raceUnavailable !== null || raceSettingsRefusal(next) !== null)
  const canSave =
    !busy &&
    isValid &&
    !unchanged &&
    rubricProblem === null &&
    budgetProblem === null &&
    tradeoffProblem === null &&
    !agentPlanBlocked &&
    !raceBlocked &&
    !(patch.adaptive && support.blockedReason !== null)

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (canSave) {
          onSave((live) => {
            const current = editPatch(draft, baseline, live.config)
            if (replacesNewerSetting(current, loop, live)) {
              throw new Error(
                translate(
                  'fork.loops.adaptive.edit.changedSince',
                  'A setting you changed here was just changed elsewhere. Check the loop, then save again.'
                )
              )
            }
            return current
          })
        }
      }}
    >
      <TextField
        id={`${idPrefix}-name`}
        label={translate('fork.loops.rail.edit.name', 'Name')}
        value={draft.name}
        error={
          errors.has('name')
            ? translate('fork.loops.rail.edit.errorName', 'Enter a name.')
            : undefined
        }
        onChange={(name) => update({ name })}
      />
      {unreadableGoal ? (
        <p className="text-xs text-muted-foreground">
          {translate(
            'fork.loops.adaptive.edit.unreadable',
            "This loop's goal uses settings this version of Quirky can't show. Edit this goal in a newer Quirky. Saving here leaves it as it is."
          )}
        </p>
      ) : (
        <LoopModeField
          adaptive={goal.enabled}
          blockedReason={support.blockedReason}
          isRemovingGoal={wasAdaptive && !goal.enabled}
          onChange={(enabled) =>
            updateGoal(enabled ? enableAdaptiveDraft(goal, draft) : { enabled })
          }
        />
      )}
      {isQueue ? (
        <CheckboxField
          id={`${idPrefix}-repeat-queue`}
          label={translate('fork.loops.setup.repeatQueue', 'Start over when the queue is empty')}
          checked={draft.repeatQueue}
          onChange={(repeatQueue) => update({ repeatQueue })}
        />
      ) : (
        <PromptField
          {...section}
          idPrefix={idPrefix}
          errorMessage={translate('fork.loops.rail.edit.errorPrompt', 'Enter a prompt.')}
        />
      )}
      {goal.enabled ? (
        <AdaptiveGoalSection
          draft={goal}
          errors={goalErrors}
          update={updateGoal}
          idPrefix={idPrefix}
          isQueue={isQueue}
          adaptive={next.adaptive ?? null}
          caps={next.caps}
          hostJudgesRubrics={support.rubric}
          rubricProblem={rubricProblem && rubricSetupProblemText(rubricProblem)}
          budgetProblem={budgetProblem && budgetSetupProblemText(budgetProblem)}
        />
      ) : null}
      <SelectField
        label={translate('fork.loops.rail.edit.pacing', 'Pacing')}
        value={draft.pacingKind}
        options={[
          {
            value: 'on-idle',
            label: translate('fork.loops.rail.edit.pacingOnIdle', 'As soon as the agent is idle')
          },
          {
            value: 'interval',
            label: translate('fork.loops.rail.edit.pacingInterval', 'On an interval')
          }
        ]}
        onChange={(value) => update({ pacingKind: value === 'interval' ? 'interval' : 'on-idle' })}
      />
      {draft.pacingKind === 'interval' ? <IntervalFields {...section} idPrefix={idPrefix} /> : null}
      <SessionPolicyField {...section} />
      <MaxIterationsField {...section} idPrefix={idPrefix} />
      <Collapsible>
        <CollapsibleTrigger variant="row">
          {translate('fork.loops.setup.advanced', 'Advanced')}
          <ChevronDown className="size-4 text-muted-foreground" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <LoopSetupAdvancedFields
            {...section}
            idPrefix={idPrefix}
            showCost={showCost}
            showCheckpointCommits={!isFolderWorkspace}
            showDoneSignals={!goal.enabled && !unreadableGoal}
            copiesWorkspace={target?.kind === 'local' ? loop.worktreeId : null}
          />
          {goal.enabled ? (
            <>
              <AdaptiveAdvancedFields
                draft={goal}
                errors={goalErrors}
                update={updateGoal}
                idPrefix={idPrefix}
                hostHasBudget={support.budget}
                hostComparesResults={support.tradeoffs}
                isFolderWorkspace={isFolderWorkspace}
                tradeoffProblem={tradeoffProblem && tradeoffSetupProblemText(tradeoffProblem)}
                showCost={showCost}
                recovery={{
                  hostRestores: support.checkpoints,
                  hostAsksBeforeReset: support.resetApproval,
                  adviceCanReset: draft.referee === 'act' && draft.handoffPolicy === 'adaptive'
                }}
                agentPlan={{
                  hostExplores: support.agents,
                  hostRotates: support.agentRotation,
                  agentTarget: agentTargetOf(target, loop.worktreeId),
                  main: { agent: loop.agent, model: mainModel },
                  problem: agentPlanProblem
                }}
              />
              <div className="pt-4">
                <RaceFields
                  draft={goal.race}
                  errors={goalErrors}
                  update={(race) => updateGoal({ race })}
                  idPrefix={idPrefix}
                  showCost={showCost}
                  loop={{
                    worktreeId: loop.worktreeId,
                    agent: loop.agent,
                    overrides: {
                      model: mainModel,
                      ...(ownEffort === undefined ? {} : { optionValues: { effort: ownEffort } })
                    },
                    unavailable: raceUnavailable,
                    config: isValid ? next : null
                  }}
                />
              </div>
            </>
          ) : null}
          {hasGoal(draft, baseline.config) ? (
            <div className="pt-4">
              <LoopRefereeField value={draft.referee} onChange={(referee) => update({ referee })} />
            </div>
          ) : null}
        </CollapsibleContent>
      </Collapsible>
      {goal.enabled || wasAdaptive ? (
        <div className="space-y-1 text-xs text-muted-foreground">
          <p>{translate('fork.loops.adaptive.edit.applies', 'Applies from the next iteration.')}</p>
          {goalChanged ? (
            <p>
              {translate(
                'fork.loops.adaptive.edit.goalChanged',
                'Earlier results stay in the history. Quirky needs new evidence for the new goal.'
              )}
            </p>
          ) : null}
        </div>
      ) : null}
      {replacesNewer ? (
        <p role="status" className="text-xs text-status-warning-foreground">
          {translate(
            'fork.loops.adaptive.edit.replacesNewer',
            'A setting you changed here was also changed elsewhere. Saving replaces that change.'
          )}
        </p>
      ) : null}
      {loop.ownerDecisions?.pending ? (
        <p className="text-xs text-status-warning-foreground">
          {translate(
            'fork.loops.adaptive.edit.replacesDecision',
            'Saving replaces the pending decision.'
          )}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!canSave}>
          {translate('fork.loops.rail.edit.save', 'Save')}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          {translate('fork.loops.rail.action.cancel', 'Cancel')}
        </Button>
      </div>
    </form>
  )
}
