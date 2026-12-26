import { ArrowUp, Plus, Trash2 } from 'lucide-react'
import AgentLaunchPicker, { type AgentLaunchPick } from '@/components/agent/AgentLaunchPicker'
import { Button } from '@/components/ui/button'
import type { AgentDetectionTarget } from '@/hooks/useDetectedAgents'
import { translate } from '@/i18n/i18n'
import { getAgentLabel } from '@/lib/agent-catalog'
import { createBrowserUuid } from '@/lib/browser-uuid'
import {
  AGENT_POOL_MAX,
  LoopExplorationSchema
} from '../../../../shared/fork-loops/loop-agent-plan'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import { SelectField, TextField } from '../LoopLabeledFields'
import {
  countsChanges,
  hasFixedRotation,
  usesAgentPlan,
  type AgentMemberDraft,
  type AgentPlanDraft
} from './agent-plan-draft'
import type { AdaptiveFieldError } from './adaptive-draft-state'
import { explorationText, explorationTooOldText, rotationTooOldText } from './agent-plan-text'
import { CriticFields } from './CriticFields'
import { UnavailableSettingRow } from './UnavailableSettingRow'
import { LIST_ADD_FOCUS, LIST_ROW_FOCUS, useListFocus } from './use-list-focus'

/** What the fields need to know about the loop's host and its own agent. */
export type AgentPlanContext = {
  hostExplores: boolean
  hostRotates: boolean
  /** Where the agents would run; undefined while no host can be named. */
  agentTarget: AgentDetectionTarget | undefined
  main: { agent: string | null; model?: string }
  /** Why the host would refuse these settings. */
  problem: string | null
}

type AgentPlanFieldsProps = AgentPlanContext & {
  isFolderWorkspace: boolean
  draft: AgentPlanDraft
  errors: ReadonlySet<AdaptiveFieldError>
  update: (patch: Partial<AgentPlanDraft>) => void
  idPrefix: string
}

function pickOf({ agent, model, effort, permissionMode }: AgentMemberDraft): AgentLaunchPick {
  const optionValues = {
    ...(effort === undefined ? {} : { effort }),
    ...(permissionMode === undefined ? {} : { permissionMode })
  }
  return {
    agent,
    overrides: {
      ...(model === undefined ? {} : { model }),
      ...(Object.keys(optionValues).length > 0 ? { optionValues } : {})
    }
  }
}

function memberFrom(before: AgentMemberDraft, pick: AgentLaunchPick): AgentMemberDraft {
  if (!isTuiAgent(pick.agent)) {
    return before
  }
  const { model, optionValues = {} } = pick.overrides ?? {}
  const { effort, permissionMode } = optionValues
  return {
    key: before.key,
    // another agent is another member, so its history doesn't mix with the old one's
    id: pick.agent === before.agent ? before.id : null,
    agent: pick.agent,
    ...(model === undefined ? {} : { model }),
    ...(typeof effort === 'string' ? { effort } : {}),
    ...(typeof permissionMode === 'string' ? { permissionMode } : {})
  }
}

function MemberRow({
  member,
  position,
  target,
  onChange,
  onMoveUp,
  onRemove
}: {
  member: AgentMemberDraft
  position: number
  target: AgentDetectionTarget | undefined
  onChange: (member: AgentMemberDraft) => void
  onMoveUp: () => void
  onRemove: () => void
}): React.JSX.Element {
  const heading = translate('fork.loops.adaptive.agents.pool.position', 'Agent {{n}}', {
    n: position
  })
  const name = member.agent ? getAgentLabel(member.agent) : heading
  return (
    <li className="flex items-start gap-1">
      <div className="min-w-0 flex-1" {...LIST_ROW_FOCUS}>
        <AgentLaunchPicker
          target={target}
          value={pickOf(member)}
          ariaLabel={heading}
          onValueChange={(pick) => onChange(memberFrom(member, pick))}
          allowBlankTerminal={false}
          hideFast
          triggerClassName="w-full min-w-0"
        />
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        disabled={position === 1}
        aria-label={translate('fork.loops.adaptive.agents.pool.moveUp', 'Move {{name}} up', {
          name
        })}
        onClick={onMoveUp}
      >
        <ArrowUp />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={translate('fork.loops.adaptive.agents.pool.remove', 'Remove {{name}}', {
          name
        })}
        onClick={onRemove}
      >
        <Trash2 />
      </Button>
    </li>
  )
}

function PoolFields({
  draft,
  errors,
  update,
  idPrefix,
  agentTarget
}: AgentPlanFieldsProps): React.JSX.Element {
  const { exploration, members } = draft
  const label = translate('fork.loops.adaptive.agents.pool.label', 'Other agents this loop may use')
  const { ref, keepAt } = useListFocus()
  /** `focusRow` is where the focus goes if the button that did this is gone or off afterwards. */
  const setMembers = (next: AgentMemberDraft[], focusRow: number): void => {
    keepAt(focusRow)
    update({ members: next })
  }
  return (
    <section ref={ref} aria-label={label} className="space-y-3">
      <div className="space-y-1">
        <h4 className="text-sm font-medium">{label}</h4>
        <p className="text-xs text-muted-foreground">
          {translate(
            'fork.loops.adaptive.agents.pool.hint',
            "Used in this order, in the same workspace and within the loop's remaining limits. The host checks that each one can take over before it starts."
          )}
        </p>
      </div>
      {members.length > 0 ? (
        <ol className="space-y-2">
          {members.map((member, index) => (
            <MemberRow
              key={member.key}
              member={member}
              position={index + 1}
              target={agentTarget}
              onChange={(next) =>
                update({
                  members: members.map((entry) => (entry.key === next.key ? next : entry))
                })
              }
              onMoveUp={() =>
                setMembers(
                  [
                    ...members.slice(0, index - 1),
                    member,
                    members[index - 1],
                    ...members.slice(index + 1)
                  ],
                  index - 1
                )
              }
              onRemove={() =>
                setMembers(
                  members.filter(({ key }) => key !== member.key),
                  index
                )
              }
            />
          ))}
        </ol>
      ) : null}
      {errors.has('agentMembers') ? (
        <p className="text-xs text-destructive">
          {translate(
            'fork.loops.adaptive.agents.pool.incomplete',
            'Choose an agent in each row, or remove the row.'
          )}
        </p>
      ) : null}
      {members.length < AGENT_POOL_MAX ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          {...LIST_ADD_FOCUS}
          onClick={() =>
            setMembers(
              [...members, { key: createBrowserUuid(), id: null, agent: null }],
              members.length
            )
          }
        >
          <Plus />
          {translate('fork.loops.adaptive.agents.pool.add', 'Add agent')}
        </Button>
      ) : null}
      {exploration === 'keep-going' && (members.length > 0 || hasFixedRotation(draft)) ? (
        <TextField
          inputMode="numeric"
          id={`${idPrefix}-rotate-every`}
          label={translate(
            'fork.loops.adaptive.agents.rotation.label',
            'Iterations before the agent changes'
          )}
          hint={translate(
            'fork.loops.adaptive.agents.rotation.hint',
            "Your agent and the ones above take turns. A queue item stays with its agent until it's done. The loop still pauses when progress stalls."
          )}
          value={draft.rotateEvery}
          error={
            errors.has('rotateEvery')
              ? translate(
                  'fork.loops.adaptive.agents.rotation.error',
                  'Enter a whole number from 1 to 100.'
                )
              : undefined
          }
          onChange={(rotateEvery) => update({ rotateEvery })}
        />
      ) : null}
    </section>
  )
}

/** How far a stalled loop may go on its own, who else may work on it, and who reviews the work. */
export function AgentPlanFields(props: AgentPlanFieldsProps): React.JSX.Element {
  const { draft, errors, update, idPrefix, hostExplores, hostRotates, problem } = props
  const { exploration, members } = draft
  const levelLabel = translate('fork.loops.adaptive.agents.level.label', 'Exploration level')
  const poolLabel = translate(
    'fork.loops.adaptive.agents.pool.label',
    'Other agents this loop may use'
  )
  if (!hostExplores && !usesAgentPlan(draft)) {
    return (
      <>
        <UnavailableSettingRow label={levelLabel} reason={explorationTooOldText()} />
        <UnavailableSettingRow label={poolLabel} reason={rotationTooOldText()} />
        <UnavailableSettingRow
          label={translate('fork.loops.adaptive.agents.critic.label', 'Independent critic')}
          reason={translate(
            'fork.loops.adaptive.agents.host.noCritic',
            "This host's Quirky version can't run a critic. Update Quirky on the host."
          )}
        />
      </>
    )
  }
  const showsPool = hostRotates || members.length > 0
  const levels = LoopExplorationSchema.options.filter(
    (level) => level !== 'other-agents' || hostRotates || level === exploration
  )
  return (
    <>
      <div className="space-y-2">
        <SelectField
          label={levelLabel}
          hint={translate(
            'fork.loops.adaptive.agents.level.hint',
            "The level never raises a limit, skips a check or picks an agent you didn't add."
          )}
          value={exploration}
          options={levels.map((value) => ({ value, label: explorationText(value).label }))}
          onChange={(value) => {
            const level = LoopExplorationSchema.safeParse(value)
            if (level.success) {
              update({ exploration: level.data })
            }
          }}
        />
        <p className="text-xs text-muted-foreground">{explorationText(exploration).hint}</p>
      </div>
      {showsPool ? (
        exploration === 'new-approach' ? null : (
          <PoolFields {...props} />
        )
      ) : (
        <UnavailableSettingRow label={poolLabel} reason={rotationTooOldText()} />
      )}
      {countsChanges(draft) ? (
        <TextField
          inputMode="numeric"
          id={`${idPrefix}-max-agent-changes`}
          label={translate(
            'fork.loops.adaptive.agents.cap.label',
            'Most changes of session, approach or agent'
          )}
          hint={translate(
            'fork.loops.adaptive.agents.cap.hint',
            "Counted for the whole loop. Resuming doesn't add more."
          )}
          value={draft.maxChanges}
          error={
            errors.has('maxChanges')
              ? translate(
                  'fork.loops.adaptive.agents.cap.error',
                  'Enter a whole number from 1 to 50.'
                )
              : undefined
          }
          onChange={(maxChanges) => update({ maxChanges })}
        />
      ) : null}
      <CriticFields {...props} />
      {problem === null ? null : (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
    </>
  )
}
