import { ChevronDown } from 'lucide-react'
import AgentLaunchPicker from '@/components/agent/AgentLaunchPicker'
import type { AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { isTuiAgent } from '../../../shared/tui-agent-config'
import type { AgentLaunchOverrides } from '../../../shared/fork-automation-launch-settings/agent-launch-overrides'
import { AUTOMATION_EDITOR_PICKER_TRIGGER_CLASS } from '@/components/automations/AutomationEditorDialog'
import {
  AUTOMATION_EDITOR_SECTION_LABEL_CLASS,
  Field
} from '@/components/automations/automation-page-parts'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { translate } from '@/i18n/i18n'
import {
  defaultSessionPolicyForPreset,
  LoopPresetSchema,
  LoopSessionPolicySchema,
  type LoopPreset
} from '../../../shared/fork-loops/loop-types'
import type { TuiAgent } from '../../../shared/tui-agent'
import { AdaptiveAdvancedFields } from './adaptive/AdaptiveAdvancedFields'
import type { AdaptiveDraft, AdaptiveFieldError } from './adaptive/adaptive-draft-state'
import type { AdaptiveHostSupport } from './adaptive/adaptive-host-support'
import { RaceFields, type RaceFieldsLoop } from './adaptive/RaceFields'
import { LoopModeField } from './adaptive/LoopModeField'
import { IntervalFields } from './loop-config-fields'
import { LoopRefereeField } from './LoopRefereeField'
import {
  LoopSetupAdvancedFields,
  wholeNumberError,
  type SectionProps
} from './LoopSetupAdvancedFields'

export function presetLabel(preset: LoopPreset): string {
  if (preset === 'interval') {
    return translate('fork.loops.setup.presetInterval', 'On an interval')
  }
  if (preset === 'queue') {
    return translate('fork.loops.setup.presetQueue', 'Queue')
  }
  return translate('fork.loops.setup.presetUntilDone', 'Until done')
}

function SectionHint({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <p className="text-[11px] text-muted-foreground">{children}</p>
}

function RunField({ draft, errors, update }: SectionProps): React.JSX.Element {
  return (
    <Field
      labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}
      label={translate('fork.loops.setup.preset', 'Run')}
    >
      <ToggleGroup
        type="single"
        variant="segmented"
        spacing={1}
        size="sm"
        className="grid w-full grid-cols-3"
        value={draft.preset}
        onValueChange={(value) => {
          const preset = LoopPresetSchema.safeParse(value)
          if (preset.success) {
            update({
              preset: preset.data,
              sessionPolicy: defaultSessionPolicyForPreset(preset.data)
            })
          }
        }}
      >
        {LoopPresetSchema.options.map((preset) => (
          <ToggleGroupItem key={preset} value={preset} aria-label={presetLabel(preset)}>
            <span className="truncate text-xs">{presetLabel(preset)}</span>
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {draft.preset === 'interval' ? (
        <div className="pt-2">
          <IntervalFields draft={draft} errors={errors} update={update} />
        </div>
      ) : null}
    </Field>
  )
}

function SessionField({ draft, update }: SectionProps): React.JSX.Element {
  return (
    <Field
      labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}
      label={translate('fork.loops.setup.session', 'Session')}
    >
      <ToggleGroup
        type="single"
        variant="segmented"
        spacing={1}
        size="sm"
        className="grid w-full grid-cols-2"
        value={draft.sessionPolicy}
        onValueChange={(value) => {
          const policy = LoopSessionPolicySchema.safeParse(value)
          if (policy.success) {
            update({ sessionPolicy: policy.data })
          }
        }}
      >
        <ToggleGroupItem value="fresh">
          <span className="text-xs">
            {translate('fork.loops.setup.sessionFreshShort', 'Fresh')}
          </span>
        </ToggleGroupItem>
        <ToggleGroupItem value="continue">
          <span className="text-xs">
            {translate('fork.loops.setup.sessionContinueShort', 'Continue')}
          </span>
        </ToggleGroupItem>
      </ToggleGroup>
      <SectionHint>
        {draft.sessionPolicy === 'continue'
          ? translate('fork.loops.setup.sessionContinue', 'Continue the same session')
          : translate('fork.loops.setup.sessionFresh', 'Fresh session each iteration')}
      </SectionHint>
    </Field>
  )
}

function MaxIterationsSection({ draft, errors, update }: SectionProps): React.JSX.Element {
  const invalid = errors.has('iterations')
  return (
    <Field
      labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}
      label={translate('fork.loops.setup.maxIterations', 'Maximum iterations')}
    >
      <Input
        id="loop-setup-max-iterations"
        inputMode="numeric"
        aria-label={translate('fork.loops.setup.maxIterations', 'Maximum iterations')}
        aria-invalid={invalid}
        value={draft.maxIterations}
        onChange={(event) => update({ maxIterations: event.target.value })}
      />
      {invalid ? (
        <p className="text-[11px] text-destructive">{wholeNumberError()}</p>
      ) : (
        <SectionHint>
          {translate('fork.loops.setup.maxIterationsHint', 'Clear to run with no limit.')}
        </SectionHint>
      )}
    </Field>
  )
}

/** The right-hand settings column of the loop setup dialog, laid out like the automation editor's. */
export function LoopSetupSettingsSidebar({
  target,
  agent,
  defaultAgent,
  showCost,
  showCheckpointCommits,
  copiesWorkspace,
  goal,
  goalErrors,
  support,
  tradeoffProblem,
  agentPlanProblem,
  raceLoop,
  onModeChange,
  onAgentChange,
  ...section
}: SectionProps & {
  target?: AgentDetectionTarget
  agent: TuiAgent | null
  defaultAgent: React.ComponentProps<typeof AgentLaunchPicker>['defaultAgent']
  showCost: boolean
  showCheckpointCommits: boolean
  copiesWorkspace: string | null
  goal: AdaptiveDraft
  goalErrors: ReadonlySet<AdaptiveFieldError>
  support: AdaptiveHostSupport
  /** Why the host would refuse to compare results. */
  tradeoffProblem: string | null
  agentPlanProblem: string | null
  raceLoop: RaceFieldsLoop
  onModeChange: (adaptive: boolean) => void
  onAgentChange: (agent: TuiAgent, overrides?: AgentLaunchOverrides) => void
}): React.JSX.Element {
  return (
    <aside className="scrollbar-sleek flex w-[320px] shrink-0 flex-col gap-5 overflow-auto border-l border-border/50 bg-muted/20 px-5 py-5">
      <Field
        labelClassName={AUTOMATION_EDITOR_SECTION_LABEL_CLASS}
        label={translate('fork.loops.setup.agent', 'Agent')}
      >
        <AgentLaunchPicker
          target={target}
          value={{ agent, overrides: section.draft.launchOverrides }}
          ariaLabel={translate('fork.loops.setup.agent', 'Agent')}
          onValueChange={({ agent: next, overrides }) => {
            if (isTuiAgent(next)) {
              onAgentChange(next, overrides)
            }
          }}
          defaultAgent={defaultAgent}
          allowBlankTerminal={false}
          triggerClassName={`h-9 w-full min-w-0 ${AUTOMATION_EDITOR_PICKER_TRIGGER_CLASS}`}
        />
      </Field>
      <LoopModeField
        adaptive={goal.enabled}
        blockedReason={support.blockedReason}
        onChange={onModeChange}
      />
      <RunField {...section} />
      <SessionField {...section} />
      <MaxIterationsSection {...section} />
      <Collapsible>
        <CollapsibleTrigger variant="row">
          {translate('fork.loops.setup.advanced', 'Advanced')}
          <ChevronDown className="size-4 text-muted-foreground" />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <LoopSetupAdvancedFields
            {...section}
            showCost={showCost}
            showCheckpointCommits={showCheckpointCommits}
            showDoneSignals={!goal.enabled}
            copiesWorkspace={copiesWorkspace}
          />
          {goal.enabled ? (
            <>
              <AdaptiveAdvancedFields
                draft={goal}
                errors={goalErrors}
                update={(patch) => section.update({ adaptive: { ...goal, ...patch } })}
                idPrefix="loop-setup"
                hostHasBudget={support.budget}
                hostComparesResults={support.tradeoffs}
                // only a Git workspace can commit checkpoints
                isFolderWorkspace={!showCheckpointCommits}
                tradeoffProblem={tradeoffProblem}
                showCost={showCost}
                recovery={{
                  hostRestores: support.checkpoints,
                  hostAsksBeforeReset: support.resetApproval,
                  adviceCanReset:
                    section.draft.referee === 'act' && section.draft.handoffPolicy === 'adaptive'
                }}
                agentPlan={{
                  hostExplores: support.agents,
                  hostRotates: support.agentRotation,
                  agentTarget: target,
                  main: { agent, model: section.draft.launchOverrides?.model },
                  problem: agentPlanProblem
                }}
              />
              <div className="pt-4">
                <RaceFields
                  draft={goal.race}
                  errors={goalErrors}
                  update={(race) => section.update({ adaptive: { ...goal, race } })}
                  idPrefix="loop-setup"
                  showCost={showCost}
                  loop={raceLoop}
                />
              </div>
              <div className="pt-4">
                <LoopRefereeField
                  value={section.draft.referee}
                  onChange={(referee) => section.update({ referee })}
                />
              </div>
            </>
          ) : null}
        </CollapsibleContent>
      </Collapsible>
    </aside>
  )
}
