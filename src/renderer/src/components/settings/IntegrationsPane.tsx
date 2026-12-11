import { GitHubIntegrationCard, GitLabIntegrationCard } from './source-control-integration-cards'
import { JiraIntegrationCard, LinearIntegrationCard } from './task-tracker-integration-cards'
import { useIntegrationProviderStatusRefresh } from './use-integration-provider-status-refresh'
import { translate } from '@/i18n/i18n'
import { isWebClientLocation } from '@/lib/web-client-location'
import { getRuntimeTargetHostId } from '@/runtime/runtime-client-target'
import { SettingsHostScopeUnavailableNotice } from './SettingsHostScopePicker'
import { useSettingsHostScope } from './settings-host-scope-context'
export { getIntegrationsPaneSearchEntries } from './integrations-search'

export function IntegrationsPane(): React.JSX.Element {
  const { scope } = useSettingsHostScope()
  // The web client only has its paired host and does not offer a Settings Host choice.
  const target = isWebClientLocation() ? undefined : scope.target
  const hostKey = target && getRuntimeTargetHostId(target)
  useIntegrationProviderStatusRefresh({ taskProviders: !target })

  return (
    <div className="space-y-5">
      <section className="space-y-3">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-foreground">
            {translate('auto.components.settings.IntegrationsPane.298c65ecac', 'Review providers')}
          </h3>
          <p className="text-xs text-muted-foreground">
            {translate(
              'auto.components.settings.IntegrationsPane.1683acbac4',
              'Connect the source hosts Quirky can use for pull requests, merge requests, checks, and review status.'
            )}
          </p>
        </div>
        <div className="space-y-3">
          <GitHubIntegrationCard />
          <GitLabIntegrationCard />
        </div>
      </section>

      <section className="space-y-3">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-foreground">
            {translate('auto.components.settings.IntegrationsPane.70e885705b', 'Task providers')}
          </h3>
          <p className="text-xs text-muted-foreground">
            {translate(
              'auto.components.settings.IntegrationsPane.3ba07f933b',
              'Connect issue trackers Quirky can use to browse tasks and start workspaces with linked context.'
            )}
          </p>
        </div>
        {target && !scope.available ? (
          <SettingsHostScopeUnavailableNotice />
        ) : (
          <div className="space-y-3" key={hostKey}>
            <LinearIntegrationCard target={target} />
            <JiraIntegrationCard target={target} />
          </div>
        )}
      </section>
    </div>
  )
}
