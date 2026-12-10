import { AlertTriangle } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { BrowserExtensionPermissions } from '../../../../shared/browser-extensions'

function RequestedAccess({
  title,
  values
}: {
  title: string
  values?: readonly string[]
}): React.JSX.Element | null {
  if (!values?.length) {
    return null
  }
  return (
    <section className="space-y-1">
      <h3 className="text-sm font-medium">{title}</h3>
      <ul className="list-disc space-y-1 break-all pl-4 font-mono text-xs text-muted-foreground">
        {values.map((value) => (
          <li key={value}>{value}</li>
        ))}
      </ul>
    </section>
  )
}

function requestsWideHostAccess(pattern: string): boolean {
  return pattern === '<all_urls>' || /^(?:\*|https?|ftp):\/\/\*\//.test(pattern)
}

export function BrowserExtensionAccessReview({
  access
}: {
  access: BrowserExtensionPermissions
}): React.JSX.Element {
  const {
    permissions,
    hostPermissions,
    optionalPermissions,
    optionalHostPermissions,
    externallyConnectable
  } = access
  const wideHostAccess =
    hostPermissions.some(requestsWideHostAccess) ||
    optionalHostPermissions?.some(requestsWideHostAccess)
  const cookieAccess = permissions.includes('cookies') || optionalPermissions?.includes('cookies')
  return (
    <div className="space-y-3">
      {wideHostAccess || cookieAccess ? (
        <section className="flex gap-2 rounded-md border border-status-warning-border bg-status-warning-background p-2 text-xs text-status-warning-foreground">
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          <div className="space-y-1">
            <h3 className="text-sm font-medium">
              {translate('settings.browser.extensions.highRisk', 'High-risk access')}
            </h3>
            {wideHostAccess ? (
              <p>
                {translate(
                  'settings.browser.extensions.broadSites',
                  'Broad site access can let this extension read or change data on many websites.'
                )}
              </p>
            ) : null}
            {cookieAccess ? (
              <p>
                {translate(
                  'settings.browser.extensions.cookieAccess',
                  'Cookie access can let this extension read or change sign-in cookies on sites it can access.'
                )}
              </p>
            ) : null}
          </div>
        </section>
      ) : null}
      <RequestedAccess
        title={translate('settings.browser.extensions.siteAccess', 'Requested site access')}
        values={hostPermissions}
      />
      <RequestedAccess
        title={translate('settings.browser.extensions.apiAccess', 'Requested browser permissions')}
        values={permissions}
      />
      {optionalPermissions?.length || optionalHostPermissions?.length ? (
        <p className="text-xs text-muted-foreground">
          {translate(
            'settings.browser.extensions.optionalHelp',
            'The extension can ask for these additional permissions after installation.'
          )}
        </p>
      ) : null}
      <RequestedAccess
        title={translate('settings.browser.extensions.optionalSites', 'Optional site access')}
        values={optionalHostPermissions}
      />
      <RequestedAccess
        title={translate(
          'settings.browser.extensions.optionalApis',
          'Optional browser permissions'
        )}
        values={optionalPermissions}
      />
      {externallyConnectable ? (
        <>
          <RequestedAccess
            title={translate(
              'settings.browser.extensions.externalSites',
              'Websites that can send messages to this extension'
            )}
            values={externallyConnectable.sites}
          />
          <RequestedAccess
            title={translate(
              'settings.browser.extensions.externalExtensions',
              'Extensions that can send messages to this extension'
            )}
            values={externallyConnectable.extensionIds}
          />
        </>
      ) : null}
    </div>
  )
}
