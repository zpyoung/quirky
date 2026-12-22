import type { MobileBrowserTab } from './MobileBrowserPane'

export function browserPaneTab(overrides: Partial<MobileBrowserTab> = {}): MobileBrowserTab {
  return {
    type: 'browser',
    id: 'tab-1',
    title: 'Dashboard',
    browserWorkspaceId: 'bw-1',
    browserPageId: 'page-1',
    url: 'https://dashboard.example',
    loading: false,
    canGoBack: false,
    canGoForward: false,
    isActive: true,
    ...overrides
  }
}
