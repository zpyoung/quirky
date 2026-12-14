import { Label } from '@/components/ui/label'
import type { MercuryRolloutStage } from '../../../../shared/mercury-migration'
import { translate } from '@/i18n/i18n'
import { useMercuryRuntimeInstall } from '@/runtime/use-mercury-runtime-install'
import { ManagedRuntimeInstallRow } from '../managed-runtime/ManagedRuntimeInstallRow'
import { useSettingsHostScope } from './settings-host-scope-context'

const MERCURY_LABEL = 'Mercury'

/** The opt-in Mercury runtime on the host the Settings picker names, this computer or a paired
 *  server that runs Bots: its version, install progress, failures and the release kept from
 *  before an update. Hidden on a host that predates Mercury. */
export function MercuryRuntimeSetting({
  stage = 'preview'
}: {
  stage?: MercuryRolloutStage
}): React.JSX.Element | null {
  const { scope, hostName } = useSettingsHostScope()
  const runtime = useMercuryRuntimeInstall(scope.target, scope.available)
  if (runtime.kind !== 'active' || !scope.available) {
    return null
  }
  const state = runtime.snapshot.kind === 'known' ? runtime.snapshot.state : null
  const installed = state?.installedVersion ?? null
  const version =
    installed === null
      ? null
      : state?.installedCurrent === false && state.available
        ? translate(
            'components.mercury-runtime.versionRetained',
            'Version {{version}}, kept from before an update.',
            { version: installed }
          )
        : translate('components.mercury-runtime.version', 'Version {{version}}', {
            version: installed
          })
  return (
    <ManagedRuntimeInstallRow observation={runtime} agentLabel={MERCURY_LABEL}>
      {(line, actions) => (
        <div
          className="flex items-start justify-between gap-4"
          data-testid="mercury-runtime-setting"
        >
          <div className="flex min-w-0 flex-col gap-0.5">
            <Label>
              {stage === 'default'
                ? translate('components.mercury-runtime.titleDefault', 'Mercury runtime')
                : translate('components.mercury-runtime.title', 'Mercury runtime (preview)')}
            </Label>
            <span className="text-xs text-muted-foreground">
              {translate(
                'components.mercury-runtime.hint',
                'Quirky downloads and verifies the signed runtime only when you install it. Installing it doesn’t move the avatar or any bot to Mercury.'
              )}
            </span>
            {hostName ? (
              <span className="text-xs text-muted-foreground">
                {translate('components.mercury-runtime.host', 'On {{host}}', { host: hostName })}
              </span>
            ) : null}
            {version ? (
              <span className="text-xs text-muted-foreground tabular-nums">{version}</span>
            ) : null}
            {line}
          </div>
          <div className="flex shrink-0 items-center gap-2">{actions}</div>
        </div>
      )}
    </ManagedRuntimeInstallRow>
  )
}
