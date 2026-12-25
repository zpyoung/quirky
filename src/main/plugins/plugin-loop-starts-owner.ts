import type { LoopDraftWindowTarget } from '../../shared/plugins/loop-draft-window-target'
import type { QuirkyRuntimeService } from '../runtime/quirky-runtime'
import {
  loopStartDraftsOf,
  requireLoopStartDrafts
} from '../runtime/rpc/methods/fork-loops/service-binding'
import type { LoopStartsPort } from './plugin-reviewed-starts'

/** Loops a plugin fills in, on the runtime that starts them. No window opens one on a headless host. */
export function loopStartsOwner(
  runtime: QuirkyRuntimeService,
  showInWindow: (target: LoopDraftWindowTarget) => boolean = () => false
): LoopStartsPort {
  return {
    open: async (draft) =>
      (await loopStartDraftsOf(runtime)?.open(draft, showInWindow)) ?? 'unavailable',
    read: async (operation, withdraw) => requireLoopStartDrafts(runtime).read(operation, withdraw)
  }
}
