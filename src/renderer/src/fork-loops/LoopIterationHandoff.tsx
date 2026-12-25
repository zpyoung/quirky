import { translate } from '@/i18n/i18n'
import type { HandoffManifest } from '../../../packages/plugin-sdk/handoff'
import { exactCopyNumber } from '../../../shared/fork-loops/loop-handoff'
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

function leftOutText(number: number, reason: string): string {
  switch (reason) {
    case 'grant_withdrawn':
      return translate(
        'fork.loops.handoff.leftOut.grantWithdrawn',
        'Exact copy {{number}} was left out because it was no longer allowed.',
        { number }
      )
    case 'grant_unknown':
      return translate(
        'fork.loops.handoff.leftOut.grantUnknown',
        'Exact copy {{number}} was left out because Quirky couldn’t confirm that it was allowed.',
        { number }
      )
    case 'expired':
      return translate(
        'fork.loops.handoff.leftOut.expired',
        'Exact copy {{number}} was left out because it had expired.',
        { number }
      )
    case 'deleted':
      return translate(
        'fork.loops.handoff.leftOut.deleted',
        'Exact copy {{number}} was left out because it had been deleted.',
        { number }
      )
    case 'content_changed':
      return translate(
        'fork.loops.handoff.leftOut.contentChanged',
        'Exact copy {{number}} was left out because it didn’t match what was approved.',
        { number }
      )
    case 'content_unavailable':
      return translate(
        'fork.loops.handoff.leftOut.contentUnavailable',
        'Exact copy {{number}} was left out because it wasn’t available.',
        { number }
      )
    case 'policy':
      return translate(
        'fork.loops.handoff.leftOut.policy',
        'Exact copy {{number}} was left out because this policy passes required copies only.',
        { number }
      )
    default:
      return translate(
        'fork.loops.handoff.leftOut.other',
        'Exact copy {{number}} was left out ({{reason}}).',
        { number, reason: reason.replaceAll('_', ' ') }
      )
  }
}

/** What the iteration's session inherited or not, and any isolation the host could not provide. */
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
      {manifest.audit.withheld.map(({ id, reason }) => {
        const number = exactCopyNumber(id)
        return number === null ? null : (
          <p key={id} className="mt-1 text-xs text-muted-foreground">
            {leftOutText(number, reason)}
          </p>
        )
      })}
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
