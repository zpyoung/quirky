import { Check, Plus, UserRound } from 'lucide-react'
import {
  DropdownMenuItem,
  DropdownMenuPortal,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger
} from '@/components/ui/dropdown-menu'
import { translate } from '@/i18n/i18n'
import { BROWSER_FAMILY_LABELS } from '../../../../../shared/constants'
import type { BrowserSessionProfile } from '../../../../../shared/browser-workspace-types'

export type BrowserToolbarProfileSubProps = {
  browserPageId: string
  allProfiles: BrowserSessionProfile[]
  effectiveProfileId: string
  onSwitchProfile: (profileId: string | null) => void
  onNewProfile: () => void
  /** Set while a switch is in flight; the host refuses a second one meanwhile. */
  switching?: boolean
}

/** Which profile the page's browsing session uses. Cookie import has its own top-level row. */
export function BrowserToolbarProfileSub({
  browserPageId,
  allProfiles,
  effectiveProfileId,
  onSwitchProfile,
  onNewProfile,
  switching = false
}: BrowserToolbarProfileSubProps): React.JSX.Element {
  const currentProfile = allProfiles.find((profile) => profile.id === effectiveProfileId)
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={switching}>
        <UserRound className="mr-2 size-3.5" />
        {translate('browser.toolbar.profile', 'Profile')}
        <span className="ml-auto truncate pl-2 text-xs text-muted-foreground">
          {currentProfile?.label ??
            translate('auto.components.browser.pane.BrowserToolbarMenu.ed8f54509d', 'Default')}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent className="w-56" data-browser-page-menu-id={browserPageId}>
          {allProfiles.map((profile) => {
            const isSelectedProfile = profile.id === effectiveProfileId
            return (
              <DropdownMenuItem
                key={profile.id}
                onSelect={() => onSwitchProfile(profile.id === 'default' ? null : profile.id)}
              >
                <Check
                  className={`mr-2 size-3.5 shrink-0 ${isSelectedProfile ? 'opacity-100' : 'opacity-0'}`}
                />
                <span className="truncate">{profile.label}</span>
                {profile.source?.browserFamily && (
                  <span className="ml-auto pl-2 text-2xs text-muted-foreground">
                    {BROWSER_FAMILY_LABELS[profile.source.browserFamily] ??
                      profile.source.browserFamily}
                  </span>
                )}
              </DropdownMenuItem>
            )
          })}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onNewProfile}>
            <Plus className="mr-2 size-3.5" />
            {translate(
              'auto.components.browser.pane.BrowserToolbarMenu.cf7cdc67ef',
              'New Profile…'
            )}
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  )
}
