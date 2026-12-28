import { useState } from 'react'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { translate } from '@/i18n/i18n'
import { structuredAgentLabel } from '@/lib/structured-agent-session-launch-label'
import { useAppStore } from '@/store'
import { setAvatarEnabled, useAvatarState } from '../avatar/use-avatar-state'
import { SettingsGroup } from './SettingsGroup'
import { SettingsSection } from './SettingsSection'
import { getAvatarSettingsSearchEntries } from './avatar-settings-nav-section'
import { MercuryMigrationSetting } from './MercuryMigrationSetting'
import { MercuryRuntimeSetting } from './MercuryRuntimeSetting'
import { MercuryChangesSetting } from './MercuryChangesSetting'
import { MercuryProfileControls } from './MercuryProfileControls'
import { MercurySpendControls } from './MercurySpendControls'
import { useSettingsHostScope } from './settings-host-scope-context'
import { useMercuryProfiles } from '@/runtime/use-mercury-profiles'

/** Claude is the only engine that runs the avatar with its one in-process tool. */
const AVATAR_ENGINES = ['claude'] as const

/** Turns the avatar on or off and shows its engine. Desktop only; there is no fallback engine to pick. */
export function AvatarSettingsSection(): React.JSX.Element {
  const enabled = useAppStore((s) => s.settings?.avatar?.enabled === true)
  const engine = useAppStore((s) => s.settings?.avatar?.engine.agent ?? 'claude')
  const { available } = useAvatarState()
  const { scope } = useSettingsHostScope()
  const profiles = useMercuryProfiles(scope.target, scope.available)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const toggle = (next: boolean): void => {
    setPending(true)
    setError(null)
    void setAvatarEnabled(next)
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : String(caught))
      )
      .finally(() => setPending(false))
  }
  return (
    <SettingsSection
      id="avatar"
      title={translate('components.avatar.settings.title', 'Avatar')}
      description={translate(
        'components.avatar.settings.description',
        'One always-on agent chat into everything running in Quirky.'
      )}
      searchEntries={getAvatarSettingsSearchEntries()}
    >
      <SettingsGroup bodyClassName="py-4">
        <div className="flex flex-col gap-4" data-testid="avatar-settings">
          <div className="flex items-center justify-between gap-4">
            <div className="flex flex-col gap-0.5">
              <Label htmlFor="avatar-enabled">
                {translate('components.avatar.settings.enabled', 'Run the avatar')}
              </Label>
              <span className="text-xs text-muted-foreground">
                {available
                  ? translate(
                      'components.avatar.settings.workspaceEnabledHint',
                      'Pins Avatar in the workspace. Turning it off leaves workspace tools available; loops and agents reach you directly.'
                    )
                  : translate(
                      'components.avatar.settings.unavailable',
                      "This host doesn't run the avatar."
                    )}
              </span>
            </div>
            <Switch
              id="avatar-enabled"
              checked={enabled}
              disabled={!available || pending}
              onCheckedChange={toggle}
            />
          </div>
          {profiles.supported === true ? (
            <MercuryProfileControls
              target={{ role: 'avatar' }}
              host={scope.target}
              profiles={profiles}
              subject={translate('components.avatar.settings.subject', 'the avatar')}
            />
          ) : (
            <div className="flex items-center justify-between gap-4">
              <div className="flex flex-col gap-0.5">
                <Label htmlFor="avatar-engine">
                  {translate('components.avatar.settings.engine', 'Engine')}
                </Label>
                <span className="text-xs text-muted-foreground">
                  {translate(
                    'components.avatar.settings.engineHint',
                    'Claude is the only engine that can run the avatar.'
                  )}
                </span>
              </div>
              <Select value={engine} disabled>
                <SelectTrigger id="avatar-engine" size="sm" className="w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {AVATAR_ENGINES.map((id) => (
                    <SelectItem key={id} value={id}>
                      {structuredAgentLabel(id)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <MercuryRuntimeSetting stage={profiles.migration?.stage ?? 'preview'} />
          {profiles.supported === true ? (
            <>
              <MercuryMigrationSetting host={scope.target} profiles={profiles} />
              <MercurySpendControls host={scope.target} target={null} profileKey={null} />
            </>
          ) : null}
          <MercuryChangesSetting />
          {error ? (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          ) : null}
        </div>
      </SettingsGroup>
    </SettingsSection>
  )
}
