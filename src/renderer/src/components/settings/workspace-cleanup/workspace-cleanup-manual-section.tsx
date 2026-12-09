import { List } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { Button } from '../../ui/button'
import { Label } from '../../ui/label'
import { SettingsSubsectionHeader } from '../SettingsFormControls'
import { SearchableSetting } from '../SearchableSetting'
import { getWorkspaceCleanupSettingsSearchParts } from './workspace-cleanup-settings-search'

/** Deleting workspaces by hand, whether or not any rule is on. */
export function WorkspaceCleanupManualSection(): React.JSX.Element {
  const openModal = useAppStore((state) => state.openModal)
  const search = getWorkspaceCleanupSettingsSearchParts()
  return (
    <section className="space-y-3">
      <SettingsSubsectionHeader
        title={translate('components.settings.workspaceCleanup.manual.title', 'Manual cleanup')}
      />
      <SearchableSetting {...search.review}>
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2">
          <div className="min-w-[min(15rem,100%)] flex-1 space-y-1">
            <Label className="select-text">
              {translate(
                'components.settings.workspaceCleanup.manual.label',
                'Delete workspaces you pick'
              )}
            </Label>
            <p className="select-text text-xs text-muted-foreground">{search.review.description}</p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => openModal('workspace-cleanup')}>
            <List className="size-3.5" />
            {search.review.title}
          </Button>
        </div>
      </SearchableSetting>
    </section>
  )
}
