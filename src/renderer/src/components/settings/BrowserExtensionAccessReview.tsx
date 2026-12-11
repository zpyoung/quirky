import { AlertTriangle } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { BrowserExtensionPermissions } from '../../../../shared/browser-extensions'
import { Badge } from '../ui/badge'

function RequestedAccess({
  title,
  values,
  added
}: {
  title: string
  values?: readonly string[]
  added?: readonly string[]
}): React.JSX.Element | null {
  if (!values?.length) {
    return null
  }
  return (
    <section className="space-y-1">
      <h3 className="text-sm font-medium">{title}</h3>
      <ul className="list-disc space-y-1 break-all pl-4 font-mono text-xs text-muted-foreground">
        {values.map((value) => (
          <li key={value}>
            {value}
            {added?.includes(value) ? (
              <Badge variant="outline" className="ml-2 font-sans">
                {translate('settings.browser.extensions.newAccess', 'New')}
              </Badge>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

function requestsWideHostAccess(pattern: string): boolean {
  return pattern === '<all_urls>' || /^(?:\*|https?|ftp):\/\/\*\//.test(pattern)
}

export function BrowserExtensionAccessReview({
  access,
  addedAccess
}: {
  access: BrowserExtensionPermissions
  addedAccess?: BrowserExtensionPermissions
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
  const hasPermission = (permission: string): boolean =>
    permissions.includes(permission) || optionalPermissions?.includes(permission) === true
  const cookieAccess = hasPermission('cookies')
  const debuggerAccess = hasPermission('debugger')
  const proxyAccess = hasPermission('proxy')
  const requestAccess = hasPermission('webRequest')
  const blockingAccess = hasPermission('webRequestBlocking')
  const authAccess = hasPermission('webRequestAuthProvider')
  const extensionSenders = externallyConnectable?.extensionIds ?? ['*']
  return (
    <div className="space-y-3">
      {wideHostAccess ||
      cookieAccess ||
      debuggerAccess ||
      proxyAccess ||
      requestAccess ||
      blockingAccess ||
      authAccess ? (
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
            {debuggerAccess ? (
              <p>
                {translate(
                  'settings.browser.extensions.debuggerAccess',
                  'Debugger access can let this extension inspect and control browser pages.'
                )}
              </p>
            ) : null}
            {proxyAccess ? (
              <p>
                {translate(
                  'settings.browser.extensions.proxyAccess',
                  'Proxy access can let this extension change how browser traffic is routed.'
                )}
              </p>
            ) : null}
            {requestAccess ? (
              <p>
                {translate(
                  'settings.browser.extensions.webRequestAccess',
                  'Web request access can let this extension observe browser traffic.'
                )}
              </p>
            ) : null}
            {blockingAccess ? (
              <p>
                {translate(
                  'settings.browser.extensions.webRequestBlockingAccess',
                  'Blocking access can let this extension block or modify browser requests.'
                )}
              </p>
            ) : null}
            {authAccess ? (
              <p>
                {translate(
                  'settings.browser.extensions.webRequestAuthAccess',
                  'Authentication access can let this extension respond to authentication challenges.'
                )}
              </p>
            ) : null}
          </div>
        </section>
      ) : null}
      <RequestedAccess
        title={translate('settings.browser.extensions.siteAccess', 'Requested site access')}
        values={hostPermissions}
        added={addedAccess?.hostPermissions}
      />
      <RequestedAccess
        title={translate('settings.browser.extensions.apiAccess', 'Requested browser permissions')}
        values={permissions}
        added={addedAccess?.permissions}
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
        added={addedAccess?.optionalHostPermissions}
      />
      <RequestedAccess
        title={translate(
          'settings.browser.extensions.optionalApis',
          'Optional browser permissions'
        )}
        values={optionalPermissions}
        added={addedAccess?.optionalPermissions}
      />
      <RequestedAccess
        title={translate(
          'settings.browser.extensions.externalSites',
          'Websites that can send messages to this extension'
        )}
        values={externallyConnectable?.sites}
        added={addedAccess?.externallyConnectable?.sites}
      />
      <RequestedAccess
        title={translate(
          'settings.browser.extensions.externalExtensions',
          'Extensions that can send messages to this extension'
        )}
        values={extensionSenders}
        added={addedAccess?.externallyConnectable?.extensionIds}
      />
      {extensionSenders.includes('*') ? (
        <p className="text-xs text-muted-foreground">
          {translate('settings.browser.extensions.anySender', '* means any extension.')}
        </p>
      ) : null}
    </div>
  )
}
