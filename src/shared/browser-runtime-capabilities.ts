export const BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY = 'browser.google-cookie-clear.v1' as const
// Older hosts clear only Default's cookies (browser.profileClearDefaultCookies), so Settings can't clear another profile's there.
export const BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY = 'browser.profile-cookie-clear.v1' as const
// Why: signals a host owns browser pages with no renderer (headless serve via the
// offscreen backend). Advertised only when that backend is actually available, so
// clients never fall back to a local desktop browser tab for a remote-owned page.
export const BROWSER_HEADLESS_RUNTIME_CAPABILITY = 'browser.headless.v1' as const
export const BROWSER_IDENTITY_RUNTIME_CAPABILITY = 'browser.identity.v1' as const
export const BROWSER_SCREENCAST_RUNTIME_CAPABILITY = 'browser.screencast.v1' as const
export const BROWSER_STOP_HARD_RELOAD_RUNTIME_CAPABILITY = 'browser.stop-hard-reload.v1'
export const BROWSER_TAB_HISTORY_STATE_RUNTIME_CAPABILITY = 'browser.tab-history-state.v1'
export const BROWSER_MOBILE_STOP_RUNTIME_CAPABILITY = 'browser.mobile-stop.v1'
export const BROWSER_PAGE_ZOOM_RUNTIME_CAPABILITY = 'browser.page-zoom.v1'
export const BROWSER_SITE_DISPLAY_RUNTIME_CAPABILITY = 'browser.site-display.v1'
export const BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY = 'browser.find-in-page.v1'
export const BROWSER_AUDIO_MUTE_RUNTIME_CAPABILITY = 'browser.audio-mute.v1'
export const BROWSER_CERTIFICATE_TRUST_RUNTIME_CAPABILITY = 'browser.certificate-trust.v1' as const
// The element picker for streamed pages; only hosts that render pages can run it.
export const BROWSER_GRAB_RUNTIME_CAPABILITY = 'browser.grab.v1' as const
export const BROWSER_VIEWER_FILES_RUNTIME_CAPABILITY = 'browser.viewer-files.v1'
export const BROWSER_STREAMED_PAGE_PROMPTS_RUNTIME_CAPABILITY = 'browser.page-prompts.v1'
export const BROWSER_VIEWER_FILES_CLIENT_CAPABILITY = 'browser.viewer-files-client.v1'
export const BROWSER_GRAB_V2_RUNTIME_CAPABILITY = 'browser.grab.v2' as const
// Why: older hosts discard browser.tabCreate's page field, so clients may only
// treat a preallocated page ID as canonical when this is advertised.
export const BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY =
  'browser.tab-create-known-id.v1' as const
export const BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY = 'browser.clientHost.v1' as const
export const BROWSER_CLIENT_HOST_ROWS_CLIENT_CAPABILITY = 'browser.clientHost.rows.v1'
export const BROWSER_CLIENT_PAGE_METADATA_RUNTIME_CAPABILITY =
  'browser.clientHost.pageMetadata.v1' as const
export const BROWSER_CLIENT_AUTOMATION_RUNTIME_CAPABILITY =
  'browser.clientHost.automation.v1' as const
// Why: without it a client-placed browser.upload would resolve remote paths on the desktop filesystem, so uploads fail closed instead.
export const BROWSER_CLIENT_FILE_CHANNEL_RUNTIME_CAPABILITY =
  'browser.clientHost.fileChannel.v1' as const
// Older hosts' browser.tabSetProfile can't switch a client-hosted page, so desktops hide its Profile submenu without this.
export const BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY =
  'browser.clientHost.profileSwitch.v1' as const
export const BROWSER_NETWORK_TUNNEL_RUNTIME_CAPABILITY = 'network.browserTunnel.v1' as const
export const BROWSER_NETWORK_EXECUTION_HOSTS_RUNTIME_CAPABILITY =
  'network.browserTunnel.executionHosts.v1' as const
// Larger stream windows bounded by connection-level credit; the host echoes it on ready to opt in.
export const BROWSER_NETWORK_TUNNEL_WINDOW_V2_CAPABILITY =
  'network.browserTunnel.window.v2' as const
// Older hosts drop expectUrl and would act unguarded, so the CLI refuses the flag without this.
export const BROWSER_EXPECT_URL_RUNTIME_CAPABILITY = 'browser.expect-url.v1' as const
export const BROWSER_ATOMIC_POINTER_RUNTIME_CAPABILITY = 'browser.atomic-pointer.v1' as const

export function requiresAtomicBrowserPointer(
  method: string,
  params: Record<string, unknown>
): boolean {
  switch (method) {
    case 'browser.mouseClick':
    case 'browserMouseClick':
      return params.atomic === true || params.expectUrl !== undefined
    case 'browser.mouseDown':
    case 'browser.mouseUp':
    case 'browser.mouseWheel':
    case 'browserMouseDown':
    case 'browserMouseUp':
    case 'browserMouseWheel':
      return params.x !== undefined || params.y !== undefined
    default:
      return false
  }
}

// Capabilities that depend on this host's browser backend are added by getStatus.
export const BROWSER_RUNTIME_CAPABILITIES = [
  BROWSER_EXPECT_URL_RUNTIME_CAPABILITY,
  BROWSER_ATOMIC_POINTER_RUNTIME_CAPABILITY,
  BROWSER_GOOGLE_COOKIE_CLEAR_CAPABILITY,
  BROWSER_PROFILE_COOKIE_CLEAR_CAPABILITY,
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_STOP_HARD_RELOAD_RUNTIME_CAPABILITY,
  BROWSER_TAB_HISTORY_STATE_RUNTIME_CAPABILITY,
  BROWSER_MOBILE_STOP_RUNTIME_CAPABILITY,
  BROWSER_PAGE_ZOOM_RUNTIME_CAPABILITY,
  BROWSER_SITE_DISPLAY_RUNTIME_CAPABILITY,
  BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY,
  BROWSER_AUDIO_MUTE_RUNTIME_CAPABILITY,
  BROWSER_TAB_CREATE_KNOWN_ID_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_PAGE_METADATA_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_AUTOMATION_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_FILE_CHANNEL_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_PROFILE_SWITCH_RUNTIME_CAPABILITY,
  BROWSER_NETWORK_TUNNEL_RUNTIME_CAPABILITY,
  BROWSER_NETWORK_EXECUTION_HOSTS_RUNTIME_CAPABILITY
] as const
