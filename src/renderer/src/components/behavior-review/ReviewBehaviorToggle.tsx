import type { Ref } from 'react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'

/** Opens and closes the behavioral changes of a diff viewer. */
export function ReviewBehaviorToggle({
  open,
  onOpenChange,
  ref
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  ref?: Ref<HTMLButtonElement>
}): React.JSX.Element {
  return (
    <Button
      ref={ref}
      type="button"
      variant={open ? 'secondary' : 'outline'}
      size="xs"
      aria-expanded={open}
      onClick={() => onOpenChange(!open)}
    >
      {translate('components.behaviorReview.review.toggle', 'Behavior')}
    </Button>
  )
}
