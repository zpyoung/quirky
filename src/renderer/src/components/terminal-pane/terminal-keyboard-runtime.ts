import type { IDisposable } from '@xterm/xterm'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import type { PtyTransport } from './pty-transport-types'
import type { PaneCwdMap } from './resolve-split-cwd'
import {
  resolveTerminalShortcutAction,
  type MacOptionAsAlt,
  type TerminalShortcutEvent
} from './terminal-shortcut-policy'
import type {
  KeybindingOverrides,
  KeybindingPlatform,
  TerminalShortcutPolicy
} from '../../../../shared/keybindings'
import type { TerminalKittyKeyboardModeTracker } from '../../../../shared/terminal-kitty-keyboard-mode-tracker'
import { getLayoutCharacterForCode } from '@/lib/keyboard-layout/layout-base-character'
import { createOptionKeyLocationTracker } from '@/lib/keyboard-layout/option-key-location-state'
import { createTerminalOptionKittyReleaseTracker } from './terminal-option-kitty-release'
import { createTerminalImeDeferredNewlineSender } from './terminal-ime-deferred-newline'
import { createTerminalImeDeferredChordSender } from './terminal-ime-deferred-chord'
import {
  sendCapturedTerminalInput,
  type TerminalCapturedInputBinding
} from './terminal-captured-input-dispatch'
import { recordTerminalUserInputForLeaf } from './terminal-input-activity'
import { useAppStore } from '@/store'
import { makePaneKey } from '../../../../shared/stable-pane-id'
import { titleHasExplicitAgentIdentity } from './title-agent-identity'
import { isTuiAgent } from '../../../../shared/tui-agent-config'
import { createTerminalNativeOnlyShortcutTracker } from './terminal-native-only-shortcut'

type RuntimeOptions = {
  tabId: string
  worktreeId: string
  isMac: boolean
  shortcutPlatform: KeybindingPlatform
  keyboardScopeRef: React.RefObject<HTMLElement | null>
  managerRef: React.RefObject<PaneManager | null>
  paneTransportsRef: React.RefObject<Map<number, PtyTransport>>
  panePtyBindingsRef: React.RefObject<Map<number, IDisposable>>
  paneCwdRef: React.RefObject<PaneCwdMap>
  fallbackCwd: string
  macOptionAsAltRef: React.RefObject<MacOptionAsAlt>
  paneKittyKeyboardModesRef?: React.RefObject<Map<number, TerminalKittyKeyboardModeTracker>>
  keybindings?: KeybindingOverrides
  terminalShortcutPolicy: TerminalShortcutPolicy
}

export function createTerminalKeyboardRuntime(options: RuntimeOptions) {
  const {
    tabId,
    isMac,
    managerRef,
    paneTransportsRef,
    panePtyBindingsRef,
    macOptionAsAltRef,
    paneKittyKeyboardModesRef,
    keybindings,
    terminalShortcutPolicy
  } = options
  const optionKeyLocations = createOptionKeyLocationTracker()
  const optionKittyReleases = createTerminalOptionKittyReleaseTracker()
  const nativeOnlyShortcutTracker = createTerminalNativeOnlyShortcutTracker()
  const deferredNewlineSender = createTerminalImeDeferredNewlineSender()
  const deferredChordSender = createTerminalImeDeferredChordSender()

  const getKittyKeyboardFlagsActivePane = (): number => {
    const manager = managerRef.current
    const pane = manager?.getActivePane() ?? manager?.getPanes()[0]
    return pane ? (paneKittyKeyboardModesRef?.current.get(pane.id)?.flags ?? 0) : 0
  }
  const getModifyOtherKeysActivePane = (): number => {
    const manager = managerRef.current
    const pane = manager?.getActivePane() ?? manager?.getPanes()[0]
    return pane ? (paneKittyKeyboardModesRef?.current.get(pane.id)?.modifyOtherKeys ?? 0) : 0
  }
  const isActivePaneNonAgentFullScreen = (): boolean => {
    const manager = managerRef.current
    const pane = manager?.getActivePane() ?? manager?.getPanes()[0]
    if (pane?.terminal.buffer.active.type !== 'alternate') {
      return false
    }
    const state = useAppStore.getState()
    const paneKey = makePaneKey(tabId, pane.leafId)
    const foreground = state.paneForegroundAgentByPaneKey[paneKey]
    if (foreground?.agent && !foreground.shellForeground) {
      return false
    }
    const hookRow = state.agentStatusByPaneKey[paneKey]
    if (hookRow && hookRow.state !== 'done') {
      return false
    }
    if (isTuiAgent(state.agentLaunchConfigByPaneKey[paneKey]?.identity?.agentType)) {
      return false
    }
    return !titleHasExplicitAgentIdentity(state.runtimePaneTitlesByTabId[tabId]?.[pane.id] ?? '')
  }
  const resolveShortcutEvent = (event: TerminalShortcutEvent) =>
    resolveTerminalShortcutAction(
      event,
      isMac,
      macOptionAsAltRef.current,
      optionKeyLocations.get(),
      keybindings,
      getKittyKeyboardFlagsActivePane,
      getLayoutCharacterForCode,
      terminalShortcutPolicy,
      getModifyOtherKeysActivePane,
      isActivePaneNonAgentFullScreen
    )
  const createCapturedInputSender = (pane: { id: number; leafId: string }, data: string) => {
    const capturedTransport = paneTransportsRef.current.get(pane.id)
    const capturedPtyId = capturedTransport?.getPtyId() ?? null
    const capturedBinding = panePtyBindingsRef.current.get(pane.id) as
      | (IDisposable & TerminalCapturedInputBinding)
      | undefined
    return (overrideData = data) => {
      const currentManager = managerRef.current
      const sent = sendCapturedTerminalInput({
        targetPaneMounted:
          currentManager
            ?.getPanes()
            .some((candidate) => candidate.id === pane.id && candidate.leafId === pane.leafId) ===
          true,
        currentTransport: paneTransportsRef.current.get(pane.id),
        capturedTransport,
        capturedPtyId,
        data: overrideData,
        onAccepted: () => {
          if (panePtyBindingsRef.current.get(pane.id) === capturedBinding) {
            capturedBinding?.markShortcutTerminalInputSent?.()
          }
        }
      })
      if (sent) {
        recordTerminalUserInputForLeaf(tabId, pane.leafId)
      }
    }
  }
  return {
    optionKeyLocations,
    optionKittyReleases,
    nativeOnlyShortcutTracker,
    deferredNewlineSender,
    deferredChordSender,
    resolveShortcutEvent,
    createCapturedInputSender
  }
}
