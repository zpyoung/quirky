import { translate } from '@/i18n/i18n'
import type { HandoffManifest } from '../../../packages/plugin-sdk/handoff'
import { handoffPolicyLabel } from './LoopHandoffFields'

const GAP_TEXT = new Map<string, () => string>([
  [
    'workspace_shared',
    () =>
      translate(
        'fork.loops.handoff.gap.workspaceShared',
        'The new session worked in the same folder, so files left there were visible to it.'
      )
  ],
  [
    'memory_not_verified',
    () =>
      translate(
        'fork.loops.handoff.gap.memoryNotVerified',
        'Quirky could not check what the agent remembers from earlier sessions.'
      )
  ]
])

/** What the iteration's session inherited, and any isolation the host could not provide. */
export function LoopIterationHandoff({
  manifest
}: {
  manifest: HandoffManifest
}): React.JSX.Element {
  const { requested, effective } = manifest.policy
  const applied = handoffPolicyLabel(effective)
  return (
    <div className="mt-2">
      <h4 className="text-xs text-muted-foreground">
        {translate('fork.loops.handoff.inherited', 'Inherited')}
      </h4>
      <p className="mt-1 text-xs text-foreground">
        {requested === effective
          ? applied
          : translate('fork.loops.handoff.appliedInstead', '{{applied}} (set to: {{requested}})', {
              applied,
              requested: handoffPolicyLabel(requested)
            })}
      </p>
      {manifest.isolation.gaps.map((gap) => (
        <p key={gap} className="mt-1 text-xs text-muted-foreground">
          {GAP_TEXT.get(gap)?.() ?? gap}
        </p>
      ))}
      {manifest.effects.some(({ state }) => state === 'unresolved') ? (
        <p className="mt-1 text-xs text-muted-foreground">
          {translate(
            'fork.loops.handoff.unresolved',
            'It was told that an earlier attempt was cut off and may have acted outside the workspace.'
          )}
        </p>
      ) : null}
    </div>
  )
}
