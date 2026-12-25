import { PanelLeftClose } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { translate } from '@/i18n/i18n'
import { ReviewBehaviorList, type ReviewBehaviorListProps } from './ReviewBehaviorList'

/** The behavioral changes of a diff viewer, in a column between its files and its diffs. */
export function ReviewBehaviorColumn({
  onClose,
  ...list
}: ReviewBehaviorListProps & { onClose: () => void }): React.JSX.Element {
  const title = translate('components.behaviorReview.list.title', 'Behavioral changes')
  const close = translate('components.behaviorReview.review.close', 'Close behavioral changes')
  return (
    <aside
      aria-label={title}
      className="flex w-72 shrink-0 flex-col border-r border-border bg-background"
    >
      <div className="flex h-9 shrink-0 items-center gap-2 px-3">
        <h3 className="min-w-0 flex-1 truncate text-xs font-medium">{title}</h3>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={close}
              onClick={onClose}
            >
              <PanelLeftClose className="size-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={6}>
            {close}
          </TooltipContent>
        </Tooltip>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-sleek">
        <ReviewBehaviorList {...list} />
      </div>
    </aside>
  )
}
