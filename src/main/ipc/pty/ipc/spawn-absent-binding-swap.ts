import type { ReplacedPaneOwner } from '../pane/replaced-pane-owner'
import type { PtyIpcSpawnState } from './spawn-state'

/**
 * A gone process's binding stays until this spawn's bind swaps it, one write, so the
 * pane is never published unbound. Stable-pane adoption holds the pane's reservation through its fresh
 * launch, which keeps any other spawn off the pane meanwhile.
 * A pane on an SSH host keeps the early retire: its dead owner lives on that host.
 */
export function keepAbsentBindingForSwap(
  ctx: PtyIpcSpawnState
): ((dead: ReplacedPaneOwner) => void) | undefined {
  if (ctx.replacedPaneOwner || ctx.args.connectionId) {
    return undefined
  }
  return (dead) => {
    ctx.replacedPaneOwner = dead
  }
}
