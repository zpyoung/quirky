import { translate } from '@/i18n/i18n'
import type { BehaviorPassage } from '../../../../shared/behavior-review/behavior-review'

/** Tells a screen reader where the diff went, since focus stays on the list. */
export function ShownPassageAnnouncement({
  passage
}: {
  passage: BehaviorPassage | undefined
}): React.JSX.Element {
  return (
    <p aria-live="polite" className="sr-only">
      {passage &&
        translate('components.behaviorReview.panel.showing', 'Showing {{path}}, line {{line}}', {
          path: passage.path,
          line: passage.line
        })}
    </p>
  )
}
