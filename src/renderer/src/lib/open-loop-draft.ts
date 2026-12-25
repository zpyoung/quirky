import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import type { LoopDraftWindowTarget } from '../../../shared/plugins/loop-draft-window-target'

/** Fills New loop with what a plugin prepared. Nothing starts until the person presses Start loop. */
export function openLoopDraft({ worktreeId, ...draft }: LoopDraftWindowTarget): void {
  const { loopSetupDialog, openLoopSetup } = useAppStore.getState()
  if (loopSetupDialog.open) {
    // Replacing it would lose what the person typed there.
    toast.info(translate('fork.loops.setup.alreadyOpen', 'Finish or close the open loop first.'))
    return
  }
  openLoopSetup({ worktreeId, draft })
}
