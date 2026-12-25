import { ConfirmModal } from '../../components/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { mobileUndoConfirmation, mobileUndoStop } from './mobile-turn-undo-wording'
import type { MobileTurnUndo } from './use-mobile-turn-undo'

/** Shows what the computer says an undo would do and asks once, then says why when it did not
 *  happen. */
export function MobileTurnUndoConfirm({
  undo
}: {
  undo: MobileTurnUndo
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const { step, confirm, again } = undo
  // The modal closes after its own confirm press, which may already show why that one failed.
  const close = () => {
    if (undo.getStep() === step) {
      undo.close()
    }
  }
  const closeLabel = t('session.turnUndo.close', 'Close')
  if (step.at === 'confirming') {
    const canConfirm = step.preview.previewId !== null
    return (
      <ConfirmModal
        visible
        {...mobileUndoConfirmation(step.preview, t)}
        confirmLabel={canConfirm ? t('session.turnUndo.undo', 'Undo') : closeLabel}
        cancelLabel={canConfirm ? t('session.turnUndo.cancel', 'Cancel') : null}
        {...(canConfirm ? { onConfirm: confirm } : {})}
        onCancel={close}
      />
    )
  }
  if (step.at === 'stopped') {
    const canAskAgain = step.stop.reason !== 'gone'
    return (
      <ConfirmModal
        visible
        {...mobileUndoStop(step.stop, t)}
        confirmLabel={canAskAgain ? t('session.turnUndo.checkAgain', 'Check again') : closeLabel}
        cancelLabel={canAskAgain ? closeLabel : null}
        {...(canAskAgain ? { onConfirm: again } : {})}
        onCancel={close}
      />
    )
  }
  return null
}
