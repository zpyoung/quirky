import { act, createElement, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'

type LayoutEvent = { nativeEvent: { layout: { width: number; height: number } } }
type ViewProps = { children?: ReactNode; onLayout?: (event: LayoutEvent) => void }

/**
 * react-native-web's rule, not React Native's: `useElementLayout` puts a View under its
 * ResizeObserver in a mount-only effect, so a View that gains `onLayout` after it mounted is never
 * observed and never reports. The double reports once, at mount, and only if it mounted with one.
 */
const { FRAME, WebView } = await vi.hoisted(async () => {
  const react = await import('react')
  const frame = { width: 390, height: 600 }
  class View extends react.Component<ViewProps> {
    componentDidMount(): void {
      this.props.onLayout?.({ nativeEvent: { layout: frame } })
    }
    render(): ReactNode {
      return react.createElement('div', null, this.props.children)
    }
  }
  return { FRAME: frame, WebView: View }
})

vi.mock('react-native', () => ({
  Platform: { OS: 'web' },
  View: WebView,
  Text: WebView,
  Pressable: WebView,
  ActivityIndicator: WebView,
  Animated: { View: WebView },
  StyleSheet: { create: <T,>(styles: T) => styles, hairlineWidth: 1 }
}))
vi.mock('../storage/preferences', () => ({ saveTerminalTextScale: () => Promise.resolve() }))
vi.mock('../terminal/use-terminal-font-style', () => ({ useTerminalFontStyle: () => ({}) }))
vi.mock('../browser/MobileBrowserPane', () => ({ MobileBrowserPane: () => null }))
vi.mock('../browser/MobileBrowserClientHostNotice', () => ({
  MobileBrowserClientHostNotice: () => null
}))
vi.mock('./TerminalPaneView', () => ({ TerminalPaneView: () => null }))
vi.mock('./MobileNativeChatOverlay', () => ({ MobileNativeChatOverlay: () => null }))
vi.mock('./MobileChatUsageLimitActions', () => ({ MobileChatUsageLimitActions: () => null }))
vi.mock('./fresh-start/MobileChatFreshStart', () => ({ MobileChatFreshStart: () => null }))
vi.mock('../accounts/use-open-mobile-accounts', () => ({ useOpenMobileAccounts: () => () => {} }))
vi.mock('./MobileSessionFileReader', () => ({ FileReader: () => null }))
vi.mock('./MobileSessionMarkdownReader', () => ({ MarkdownReader: () => null }))
vi.mock('./mobile-session-styles', () => ({ styles: {} }))
vi.mock('./use-report-agent-focus', () => ({ useReportAgentFocus: () => {} }))

import { mountTree } from '../test-support/mounted-react'
import { MobileSessionActiveContent } from './MobileSessionActiveContent'

type Controller = Parameters<typeof MobileSessionActiveContent>[0]['controller']

type Branch = 'loading' | 'pending' | 'terminal'

function controller(
  branch: Branch | boolean,
  notifyTerminalFrame: (frame: { width: number; height: number }) => void
): Controller {
  const shown = branch === true ? 'loading' : branch === false ? 'terminal' : branch
  const scope = {
    showLoadingState: shown === 'loading',
    activePendingTerminalTab: shown === 'pending' ? { title: 'Loading terminal' } : null,
    isPendingTerminalRecoveryParked: false,
    showEmptyState: false,
    terminals: [],
    notifyTerminalFrame,
    dictation: { isRecording: false },
    nativeChatController: {
      nativeChatAgentWorking: false,
      nativeChatTurnJournal: null
    } satisfies Pick<
      Controller['nativeChatController'],
      'nativeChatAgentWorking' | 'nativeChatTurnJournal'
    >,
    nativeChatSendError: { message: null, clear: () => {}, show: () => {} },
    getSendCompletionGeneration: () => 0
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the loading and terminal-frame branches read only these members; every other branch is off.
  return scope as unknown as Controller
}

/** Mounts the first branch, then moves through the rest; returns every reported frame height. */
function heightsAcross(first: Branch | boolean, ...rest: (Branch | boolean)[]): number[] {
  const heights: number[] = []
  const notify = (frame: { height: number }): void => {
    heights.push(frame.height)
  }
  const content = (branch: Branch | boolean) =>
    createElement(MobileSessionActiveContent, { controller: controller(branch, notify) })
  const renderer = mountTree(content(first))
  for (const branch of rest) {
    act(() => renderer.update(content(branch)))
  }
  return heights
}

describe('the terminal frame on the page', () => {
  it('reports its height when the session opens from the loading state', () => {
    expect(heightsAcross(true, false)).toEqual([FRAME.height])
  })

  it('stays one mounted frame across loading, a pending terminal and the terminal', () => {
    // A frame that remounts per branch reports again on every return; one that stays reports once.
    expect(heightsAcross('loading', 'terminal', 'pending', 'terminal')).toEqual([FRAME.height])
  })
})
