import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { openSystemExplorer } from '@/lib/open-system-explorer'
import type { SystemExplorerPlace } from '../../../../shared/behavior-review/system-explorer'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'

/** Goes from a comparison to the paths it affects, in the panel of the host that has the source. */
export function SystemExplorerButton({
  target,
  place
}: {
  target: RuntimeClientTarget
  place: SystemExplorerPlace
}): React.JSX.Element {
  const open = async (): Promise<void> => {
    if (!(await openSystemExplorer(target, place))) {
      toast.error(
        translate(
          'components.behaviorReview.explorer.unavailable',
          'Couldn’t open the System Explorer on this host.'
        )
      )
    }
  }
  return (
    <Button type="button" variant="outline" size="xs" onClick={() => void open()}>
      {translate('components.behaviorReview.explorer.open', 'Show in System Explorer')}
    </Button>
  )
}
