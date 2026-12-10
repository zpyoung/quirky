import { translate } from '@/i18n/i18n'
import { SEARCH_ENGINE_LABELS } from '../../../shared/browser-url'
import type { WorkspaceBrowserTabIntent } from './workspace-browser-tab-open'
import { toast } from 'sonner'
import type { RuntimeBrowserOpenFailure } from '../runtime/web-runtime-browser-create-failure-code'
import { recordRendererCrashBreadcrumb } from './crash-breadcrumb-recorder'

// Why: concurrent URL tabs are indistinguishable under a shared "Open URL"
// label until the page title loads; the query string stays out so a typed URL
// does not park credentials or tokens in persisted tab state.
function urlTabTitle(url: string): string | null {
  try {
    // host, not hostname: localhost:3000 and localhost:5173 are different tabs.
    const parsed = new URL(url)
    return `${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`
  } catch {
    return null
  }
}

export function intentPresentation(
  intent: WorkspaceBrowserTabIntent,
  url: string
): {
  error: string
  title: string
} {
  if (intent.kind === 'url') {
    return {
      error: translate('auto.lib.workspace.browser.tab.open.urlFailed', 'Unable to open URL.'),
      title:
        urlTabTitle(url) ??
        translate('auto.components.tab.bar.TabBarCreateEntry.7cdf8ee0c8', 'Open URL')
    }
  }
  const engine = SEARCH_ENGINE_LABELS[intent.engine]
  return {
    error: translate(
      'auto.lib.workspace.browser.tab.open.searchFailed',
      'Unable to search with {{value0}}.',
      { value0: engine }
    ),
    title: translate(
      'auto.components.tab.bar.TabBarCreateEntry.searchProvider',
      'Search {{value0}}',
      { value0: engine }
    )
  }
}

export type BrowserOpenFailureDetails =
  | { kind: 'not-web-link' | 'computer-not-found' | 'blocked' | 'unknown' }
  | ({
      kind: 'stage'
    } & (
      | RuntimeBrowserOpenFailure
      | { stage: 'route'; code: 'browser_unavailable' }
      | { stage: 'create'; code: 'client_create_rejected' }
    ))

export class BrowserOpenFailure extends Error {
  constructor(
    message: string,
    readonly details: BrowserOpenFailureDetails
  ) {
    super(message)
  }
}

export function openFailure(
  message: string,
  details: BrowserOpenFailureDetails
): BrowserOpenFailure {
  console.warn('[workspace-browser-tab-open] Unable to open link:', details)
  recordRendererCrashBreadcrumb('workspace_browser_open_failed', details)
  return new BrowserOpenFailure(message, details)
}

function browserOpenFailureDescription(details: BrowserOpenFailureDetails): string | undefined {
  switch (details.kind) {
    case 'not-web-link':
      return translate('browser.openFailure.notWebLink', 'Not a web link.')
    case 'computer-not-found':
      return translate('browser.openFailure.computerNotFound', 'Workspace’s computer wasn’t found.')
    case 'blocked':
      return translate('browser.openFailure.blocked', 'Link open was blocked.')
    case 'stage':
      return translate('browser.openFailure.stageCode', 'Error · {{stage}} · {{code}}', {
        stage: details.stage,
        code: details.code
      })
    case 'unknown':
      return undefined
  }
}

export function showBrowserOpenFailure(error: unknown): void {
  const message =
    error instanceof BrowserOpenFailure
      ? error.message
      : translate('auto.lib.workspace.browser.tab.open.urlFailed', 'Unable to open URL.')
  const description =
    error instanceof BrowserOpenFailure ? browserOpenFailureDescription(error.details) : undefined
  if (description) {
    toast.error(message, { description })
  } else {
    toast.error(message)
  }
}

export function showBrowserOpenInGroupRefusedToast(): void {
  toast.error(translate('browser.openFailure.groupRefused', "Couldn't open the link in this group"))
}

export function validateTarget(url: string): boolean {
  try {
    const parsed = new URL(url)
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && !!parsed.hostname
  } catch {
    return false
  }
}
