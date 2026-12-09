import { DropdownMenuLabel } from './ui/dropdown-menu'
import { useAppStore } from '../store'
import { translate } from '@/i18n/i18n'
import type { BrowserPageCookieImportRoute } from '@/store/slices/browser/browser-slice-contract'

// Why: for a remote environment the same Import menu silently lists either this desktop's
// browsers or the remote machine's, depending on where the environment's pages are hosted.
// The menu must say which machine it is — a remote-side import even prompts on that machine's
// screen. Renders nothing while browser settings target the local host.
export function BrowserCookieImportMachineNotice({
  pageRoute = null
}: {
  /** Set when a page imports into its own jar; Settings imports follow the Settings host. */
  pageRoute?: BrowserPageCookieImportRoute | null
}): React.JSX.Element | null {
  const settingsBrowsersHost = useAppStore((s) => s.detectedBrowsersHost)
  if (pageRoute?.kind === 'ssh') {
    return (
      <>
        <DropdownMenuLabel>
          {translate('browser.cookieImport.sshPage.label', 'Browsers on this device')}
        </DropdownMenuLabel>
        <p className="max-w-60 px-2 pb-1.5 text-[11px] leading-4 text-muted-foreground">
          {translate(
            'browser.cookieImport.sshPage.destination',
            'Imports into the browser for {{host}}.',
            { host: pageRoute.hostLabel }
          )}
        </p>
      </>
    )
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
      <DropdownMenuLabel>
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
      </DropdownMenuLabel>
      <p className="max-w-60 px-2 pb-1.5 text-[11px] leading-4 text-muted-foreground">
        {clientHosted
          ? translate(
              'auto.components.BrowserCookieImportMachineNotice.clientNoteLocalStorage',
              'Imports read this device’s browsers. Cookies are stored locally.'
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
