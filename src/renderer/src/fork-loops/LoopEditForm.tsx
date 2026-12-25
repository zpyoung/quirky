import { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { translate } from '@/i18n/i18n'
import {
  LoopEditPatchSchema,
  type LoopConfig,
  type LoopEditPatch,
  type LoopSnapshot
} from '../../../shared/fork-loops/loop-types'
import { loopBudgetSetupProblem } from '../../../shared/fork-loops/loop-budget-setup'
import { hasRubric } from '../../../shared/fork-loops/loop-config-capabilities'
import type { LoopRevisions } from '../../../shared/fork-loops/loop-owner-decision'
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
import {
  CheckboxField,
  LoopSetupAdvancedFields,
  SelectField,
  TextField,
  type FieldError,
  type LoopSetupDraft
} from './LoopSetupAdvancedFields'
import {
  IntervalFields,
  MaxIterationsField,
  PromptField,
  SessionPolicyField,
  useIsFolderWorkspace
} from './loop-config-fields'

const NO_GOAL_ERRORS: ReadonlySet<AdaptiveFieldError> = new Set()

type PacingKind = 'on-idle' | 'interval'
type EditDraft = LoopSetupDraft & { pacingKind: PacingKind; adaptive: AdaptiveDraft }

const DEFAULT_INTERVAL_MINUTES = '30'
const DEFAULT_CHECK_TIMEOUT_SECONDS = '300'

const LOCAL_HOST: RuntimeClientTarget = { kind: 'local' }

/** A checkpoint policy is saved only when trade-offs need another one than the loop has. */
type EditedKey = Exclude<keyof LoopConfig, 'checkpoints'>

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
  budget: true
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
    adaptive: adaptiveDraftFrom(readableGoal(config.adaptive), config.budget, config.checkpoints)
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
    protectedPaths: draft.protectedPaths
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== ''),
    checkpointCommits: draft.checkpointCommits,
    askBeforeNext: draft.askBeforeNext,
    resumeAtLimitReset: draft.resumeAtLimitReset,
    ...(goal && 'adaptive' in goal ? goal : {})
  }
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, nested: unknown) =>
    typeof nested === 'object' && nested !== null && !Array.isArray(nested)
      ? Object.fromEntries(Object.entries(nested).sort(([a], [b]) => a.localeCompare(b)))
      : nested
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Lays only what the user changed over the host's current value, so nothing changed elsewhere reverts. */
function mergeUserChanges(before: unknown, next: unknown, live: unknown): unknown {
  if (Array.isArray(before) && Array.isArray(next) && Array.isArray(live)) {
    const kept = live.filter((item) => next.includes(item) || !before.includes(item))
    return [...new Set([...kept, ...next.filter((item) => !before.includes(item))])]
  }
  if (!isRecord(before) || !isRecord(next) || !isRecord(live)) {
    return next
  }
  const merged = { ...live }
  for (const key of new Set([...Object.keys(before), ...Object.keys(next)])) {
    if (canonicalJson(before[key]) === canonicalJson(next[key])) {
      continue
    }
    if (next[key] === undefined) {
      delete merged[key]
    } else {
      merged[key] = mergeUserChanges(before[key], next[key], live[key])
    }
  }
  return merged
}

const MERGED_KEYS: readonly (keyof LoopConfig)[] = ['caps', 'done', 'protectedPaths']

/** Whether saving would undo what another client changed, in a setting that is only sent whole. */
function replacesNewerSetting(
  patch: LoopEditPatch,
  opened: LoopSnapshot,
  live: LoopSnapshot
): boolean {
  return (
    (patch.name !== undefined && live.name !== opened.name) ||
    [...CONFIG_KEYS, 'checkpoints' as const].some(
      (key) =>
        Object.hasOwn(patch, key) &&
        !MERGED_KEYS.includes(key) &&
        canonicalJson(live.config[key]) !== canonicalJson(opened.config[key])
    )
  )
}

type EditOutcome =
  | { patch: LoopEditPatch }
  | { errors: ReadonlySet<FieldError>; goalErrors: ReadonlySet<AdaptiveFieldError> }

/** Builds a `LoopEditPatch` holding only what the user changed, or reports the invalid fields. */
function buildEditPatch(draft: EditDraft, baseline: LoopSnapshot, live: LoopConfig): EditOutcome {
  const next = configFromDraft(draft, baseline.config)
  // read back through the draft, so settings the form cannot show never count as changed
  const before = configFromDraft(draftFromLoop(baseline), baseline.config)
  const patch: LoopEditPatch = {}
  const name = draft.name.trim()
  if (name !== baseline.name) {
    patch.name = name
  }
  const unreadableGoal = hasUnreadableGoal(baseline.config)
  for (const key of CONFIG_KEYS) {
    if (unreadableGoal && (key === 'adaptive' || key === 'budget' || key === 'done')) {
      continue
    }
    if (canonicalJson(next[key]) !== canonicalJson(before[key])) {
      const value = MERGED_KEYS.includes(key)
        ? mergeUserChanges(before[key], next[key], live[key])
        : key === 'adaptive' || key === 'budget'
          ? (next[key] ?? null)
          : next[key]
      Object.assign(patch, { [key]: value })
    }
  }
  if (
    next.checkpoints &&
    canonicalJson(next.checkpoints) !== canonicalJson(baseline.config.checkpoints)
  ) {
    patch.checkpoints = next.checkpoints
  }
  const errors = new Set<FieldError>()
  if (name === '') {
    errors.add('name')
  }
  if (next.promptSource.kind === 'repeat' && next.promptSource.body === '') {
    errors.add('prompt')
  }
  for (const issue of LoopEditPatchSchema.safeParse(patch).error?.issues ?? []) {
    const field = FIELD_ERROR_BY_PATH[issue.path.join('.')]
    if (field) {
      errors.add(field)
    }
  }
  const goal = goalFromDraft(draft, baseline.config)
  const goalErrors = goal && 'errors' in goal ? goal.errors : NO_GOAL_ERRORS
  return errors.size > 0 || goalErrors.size > 0 ? { errors, goalErrors } : { patch }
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
  /** `seen` is the revision the patch was laid over, so the host can refuse a stale save. */
  onSave: (patch: LoopEditPatch, seen?: LoopRevisions) => void
  onCancel: () => void
}): React.JSX.Element {
  const idPrefix = useId()
  // the draft is compared with what it was filled from, not with a loop that changed since
  const [baseline] = useState(loop)
  const [draft, setDraft] = useState<EditDraft>(() => draftFromLoop(baseline))
  const isFolderWorkspace = useIsFolderWorkspace(loop.worktreeId)
  const update = (patch: Partial<EditDraft>): void => setDraft((d) => ({ ...d, ...patch }))
  const outcome = buildEditPatch(draft, baseline, loop.config)
  const errors = 'errors' in outcome ? outcome.errors : new Set<FieldError>()
  const goalErrors = 'goalErrors' in outcome ? outcome.goalErrors : NO_GOAL_ERRORS
  const unchanged = 'patch' in outcome && Object.keys(outcome.patch).length === 0
  const showCost = loop.costUsd !== undefined || loop.config.caps.maxCostUsd !== undefined
  const isQueue = baseline.config.promptSource.kind === 'queue'
  const section = { draft, errors, update }
  const support = adaptiveHostSupport(useLoopHostCapabilities(target))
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
  const replacesNewer = 'patch' in outcome && replacesNewerSetting(outcome.patch, baseline, loop)
  const goalChanged = wasAdaptive && 'patch' in outcome && Boolean(outcome.patch.adaptive)
  const canSave =
    !busy &&
    'patch' in outcome &&
    !unchanged &&
    rubricProblem === null &&
    budgetProblem === null &&
    tradeoffProblem === null &&
    !(outcome.patch.adaptive && support.blockedReason !== null)

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (canSave) {
          onSave(outcome.patch, ...(loop.revisions ? [loop.revisions] : []))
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
          />
          {goal.enabled ? (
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
            />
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
