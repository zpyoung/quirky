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
import type { LoopHandoffConfig } from '../../../shared/fork-loops/loop-handoff'
import {
  LoopSetupAdvancedFields,
  type FieldError,
  type LoopSetupDraft
} from './LoopSetupAdvancedFields'
import { CheckboxField, SelectField, TextField } from './LoopLabeledFields'
import {
  handoffDraft,
  handoffFromDraft,
  pathLines,
  type LoopHandoffDraft
} from './LoopHandoffFields'
import { LoopRefereeField, refereeFromChoice, type LoopRefereeChoice } from './LoopRefereeField'
import {
  IntervalFields,
  MaxIterationsField,
  PromptField,
  SessionPolicyField,
  useIsFolderWorkspace
} from './loop-config-fields'

type PacingKind = 'on-idle' | 'interval'
type EditDraft = LoopSetupDraft & { pacingKind: PacingKind; referee: LoopRefereeChoice }

const DEFAULT_INTERVAL_MINUTES = '30'
const DEFAULT_CHECK_TIMEOUT_SECONDS = '300'

const CONFIG_KEYS = [
  'promptSource',
  'pacing',
  'sessionPolicy',
  'done',
  'caps',
  'noProgress',
  'protectedPaths',
  'checkpointCommits',
  'askBeforeNext',
  'resumeAtLimitReset',
  'handoff',
  'referee'
] as const satisfies readonly (keyof LoopConfig)[]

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
    referee: config.referee?.mode ?? 'off'
  }
}

/** Empty text means "unset"; anything else that is not a valid number is left for the schema to reject. */
function optionalNumber(text: string): number | undefined {
  return text.trim() === '' ? undefined : Number(text)
}

function configFromDraft(draft: EditDraft, source: LoopConfig): LoopConfig {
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
      ...(checkCommand !== ''
        ? {
            check: {
              command: checkCommand,
              timeoutSeconds: optionalNumber(draft.checkTimeoutSeconds) ?? Number.NaN,
              runWhen: draft.checkRunWhen
            }
          }
        : {}),
      ...(evaluatorCondition !== '' ? { evaluator: { condition: evaluatorCondition } } : {})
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
    referee: refereeFromChoice(draft.referee, source.referee)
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

/** Applies what `changed` added to and removed from `before` to `base`, in the order of `base`. */
function mergeList<T>(before: readonly T[], changed: readonly T[], base: readonly T[]): T[] {
  const kept = base.filter((item) => changed.includes(item) || !before.includes(item))
  return [...new Set([...kept, ...changed.filter((item) => !before.includes(item))])]
}

/** Lays only what the user changed over the host's current value, so nothing changed elsewhere reverts. */
function mergeUserChanges(before: unknown, next: unknown, live: unknown): unknown {
  if (Array.isArray(before) && Array.isArray(next) && Array.isArray(live)) {
    return mergeList<unknown>(before, next, live)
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
            ).join('\n')
    },
    live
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
    referee: refereeFromChoice(draft.referee, live.referee ?? baseline.config.referee)
  }
  const patch: LoopEditPatch = {}
  const name = draft.name.trim()
  if (name !== baseline.name) {
    patch.name = name
  }
  for (const key of CONFIG_KEYS) {
    if (canonicalJson(next[key]) !== canonicalJson(before[key])) {
      Object.assign(patch, { [key]: overLive[key] ?? null })
    }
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
      issue.path[0] === 'handoff' ? 'handoffFiles' : FIELD_ERROR_BY_PATH[issue.path.join('.')]
    if (field) {
      errors.add(field)
    }
  }
  return errors
}

/** Edits every setting of a running or paused loop; the queue items and agent stay as created. */
export function LoopEditForm({
  loop,
  busy,
  onSave,
  onCancel
}: {
  loop: LoopSnapshot
  busy: boolean
  /** `patchOver` lays the user's changes over the settings the loop's host has now. */
  onSave: (patchOver: (live: LoopConfig) => LoopEditPatch) => void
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
  const unchanged = Object.keys(patch).length === 0
  const showCost = loop.costUsd !== undefined || loop.config.caps.maxCostUsd !== undefined
  const isQueue = baseline.config.promptSource.kind === 'queue'
  const section = { draft, errors, update }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (errors.size === 0 && !unchanged) {
          onSave((live) => editPatch(draft, baseline, live))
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
          />
          {loop.config.adaptive ? (
            <div className="pt-4">
              <LoopRefereeField value={draft.referee} onChange={(referee) => update({ referee })} />
            </div>
          ) : null}
        </CollapsibleContent>
      </Collapsible>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy || unchanged || errors.size > 0}>
          {translate('fork.loops.rail.edit.save', 'Save')}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          {translate('fork.loops.rail.action.cancel', 'Cancel')}
        </Button>
      </div>
    </form>
  )
}
