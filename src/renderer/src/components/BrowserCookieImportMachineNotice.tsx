import { useAppStore } from '../store'
import { translate } from '@/i18n/i18n'
import type {
  BrowserPageCookieImportRoute,
  BrowserSshPageCookieImportRoute
} from '@/store/slices/browser/browser-slice-contract'

function SshPageCookieImportNotice({
  route
}: {
  route: BrowserSshPageCookieImportRoute
}): React.JSX.Element {
  return (
    <>
      <div className="px-2 py-1 text-2xs font-semibold text-muted-foreground">
        {translate('browser.cookieImport.sshPage.label', 'Browsers on this device')}
      </div>
      <p className="max-w-60 px-2 pb-1.5 text-2xs leading-4 text-muted-foreground">
        {translate(
          'browser.cookieImport.sshPage.destination',
          'Imports into the browser for {{host}}.',
          { host: route.hostLabel }
        )}
      </p>
    </>
  )
}

// Why: for a remote environment the same Import menu silently lists either this desktop's
// browsers or the remote machine's, depending on where the environment's pages are hosted.
// The menu must say which machine it is — a remote-side import even prompts on that machine's
// screen. Renders nothing while browser settings target the local host.
export function BrowserCookieImportMachineNotice({
  pageRoute = null,
  settingsSshRoute = null
}: {
  /** Set when a page imports into its own jar; Settings imports follow the Settings host. */
  pageRoute?: BrowserPageCookieImportRoute | null
  /** Settings' selected host when it is an SSH host. */
  settingsSshRoute?: BrowserSshPageCookieImportRoute | null
}): React.JSX.Element | null {
  const settingsBrowsersHost = useAppStore((s) => s.detectedBrowsersHost)
  if (pageRoute?.kind === 'ssh') {
    return <SshPageCookieImportNotice route={pageRoute} />
  }
  // Settings on an SSH host fills that host's jar, the same one its pages' import fills.
  if (!pageRoute && settingsSshRoute) {
    return <SshPageCookieImportNotice route={settingsSshRoute} />
  }
  // A page always imports this desktop's browsers; only a server's page needs saying so.
  const detectedBrowsersHost = !pageRoute
    ? settingsBrowsersHost
    : pageRoute.kind === 'client-host'
      ? { machine: 'client' as const, hostLabel: pageRoute.hostLabel }
      : null
  if (!detectedBrowsersHost) {
    return null
  }
  const clientHosted = detectedBrowsersHost.machine === 'client'
  const hostLabel = detectedBrowsersHost.hostLabel
  return (
    <>
      <div className="px-2 py-1 text-2xs font-semibold text-muted-foreground">
        {clientHosted
          ? translate(
              'auto.components.BrowserCookieImportMachineNotice.clientLabel',
              'Browsers on this device'
            )
          : translate(
              'auto.components.BrowserCookieImportMachineNotice.remoteLabel',
              'Browsers on {{value0}}',
              { value0: hostLabel }
            )}
      </div>
      <p className="max-w-60 px-2 pb-1.5 text-2xs leading-4 text-muted-foreground">
        {clientHosted
          ? translate(
              'auto.components.BrowserCookieImportMachineNotice.clientNoteLocalStorage',
              'Imports read this device’s browsers and store cookies locally. Agents on the paired server can use your sign-ins, but cookie commands are unavailable to them.'
            )
          : translate(
              'auto.components.BrowserCookieImportMachineNotice.remoteNoteRemoteStorage',
              'Imports read browsers on {{value0}}. Cookies are stored on that machine, and a permission prompt may appear on its screen.',
              { value0: hostLabel }
            )}
      </p>
    </>
  )
}
