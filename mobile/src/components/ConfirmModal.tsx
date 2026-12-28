import { BottomDrawer } from './BottomDrawer'
import { ConfirmContent, type ConfirmContentProps } from './ConfirmContent'

export { ConfirmContent }
export type { ConfirmContentProps }

type Props = ConfirmContentProps & { visible: boolean }

export function ConfirmModal({ visible, ...content }: Props) {
  return (
    <BottomDrawer visible={visible} onClose={content.onCancel}>
      <ConfirmContent {...content} />
    </BottomDrawer>
  )
}
