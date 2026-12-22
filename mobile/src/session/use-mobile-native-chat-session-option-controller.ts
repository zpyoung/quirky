import type { RpcClient } from '../transport/rpc-client'
import { useMobileOmpModelDiscovery } from './use-mobile-omp-model-discovery'
import type { AgentSessionConversationCommand } from '../../../src/shared/agent-session-conversation-command'
import { useCallback, useMemo } from 'react'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../src/shared/native-chat-session-options'
import {
  mobileHarnessLabel,
  mobileHarnessSwitchOffer,
  type MobileHarnessSwitchMode,
  type MobileHarnessSwitchOutcome,
  type MobileNativeChatHarnessSwitch
} from './mobile-native-chat-harness-switch'
import { mobileNativeChatScopeKey } from './mobile-native-chat-scope-key'
import type { StructuredAgentSessionHostSupport } from './mobile-structured-agent-session-host-support'
import type { MobileNativeChatSendErrorReporter } from './use-mobile-native-chat-send-error'
import { useMobileAgentHostId, useMobilePluginAgentName } from './use-mobile-plugin-agent'
import { useMobileHarnessSwitchRoster } from './use-mobile-harness-switch-roster'
import type { MobileNativeChatSendOutcome } from './mobile-native-chat-send'
import type { MobileNativeChatSessionOptionPickersProps } from './MobileNativeChatSessionOptionPickers'
import {
  useMobileNativeChatSessionOptions,
  type MobileNativeChatSessionOptionsController
} from './use-mobile-native-chat-session-options'

export function useMobileNativeChatSessionOptionController(args: {
  client?: RpcClient | null
  activeChatStructured: boolean
  activeSessionTabId: string | null
  agent: string | null
  dispatchCommand: (text: string) => Promise<MobileNativeChatSendOutcome>
  hostId: string
  isTabChatView: (tabId: string) => boolean
  isWorking: boolean
  reportedModel: string | null
  modelSwitchCommand?: string
  structured: {
    conversationCommands?: readonly AgentSessionConversationCommand[]
    optionPickerRequest?: { id: string; sequence: number } | null
    snapshot: SessionOptionDescriptor[]
    pendingId: string | null
    setOption: (id: string, value: SessionOptionValue) => Promise<boolean>
    invokeAction: (id: string) => Promise<boolean>
  }
  /** What a structured chat needs to move to another harness; absent offers no switch. */
  harness?: {
    hostSupport: Pick<StructuredAgentSessionHostSupport, 'switchHarness' | 'queuedAgent'> | null
    messageAgent?: string | null
    pickMessageAgent?: (agent: string | null) => void
    hostName: string
    sessionId: string | null
    /** The host's roster changes so far; each one reads an opened harness list again. */
    rosterChanges?: number
    switchHarness: (
      agent: string,
      mode: MobileHarnessSwitchMode,
      hostName: string
    ) => Promise<MobileHarnessSwitchOutcome>
    /** Where a refused or failed switch is worded, as a send's failure is. */
    onNotice: MobileNativeChatSendErrorReporter
  }
  toggleTabChatView: (tabId: string) => void
  worktreeId: string
}): {
  nativeChatSessionOptions: MobileNativeChatSessionOptionPickersProps | null
  recordCommand: (command: string) => void
} {
  const {
    activeChatStructured,
    activeSessionTabId,
    agent,
    dispatchCommand,
    hostId,
    isTabChatView,
    isWorking,
    reportedModel,
    structured,
    toggleTabChatView,
    worktreeId
  } = args
  const {
    invokeAction: invokeStructuredAction,
    pendingId: structuredPendingId,
    setOption: setStructuredOption,
    snapshot: structuredSnapshot
  } = structured

  const handleAgentPicker = useCallback(() => {
    if (activeSessionTabId && isTabChatView(activeSessionTabId)) {
      toggleTabChatView(activeSessionTabId)
    }
  }, [activeSessionTabId, isTabChatView, toggleTabChatView])

  const discoveredModels = useMobileOmpModelDiscovery({
    client: args.client ?? null,
    hostId,
    worktreeId,
    enabled: !activeChatStructured && agent === 'omp' && activeSessionTabId !== null
  })
  const sessionOptions = useMobileNativeChatSessionOptions({
    discoveredModels,
    modelSwitchCommand: args.modelSwitchCommand,
    agent: activeChatStructured ? null : agent,
    scopeKey: mobileNativeChatScopeKey(hostId, worktreeId, activeSessionTabId),
    reportedModel,
    dispatchCommand,
    onAgentPicker: handleAgentPicker
  })
  // Kept with nothing to pick (OMP lists no models): the "/" menu reads the chat's commands from it.
  const structuredController = useMemo<MobileNativeChatSessionOptionsController | null>(
    () =>
      activeChatStructured
        ? {
            snapshot: structuredSnapshot,
            optionPickerRequest: structured.optionPickerRequest,
            conversationCommands: structured.conversationCommands,
            pendingId: structuredPendingId,
            setOption: setStructuredOption,
            invokeAction: invokeStructuredAction,
            recordCommand: () => {}
          }
        : null,
    [
      activeChatStructured,
      invokeStructuredAction,
      setStructuredOption,
      structuredPendingId,
      structuredSnapshot,
      structured.conversationCommands,
      structured.optionPickerRequest
    ]
  )
  const { harness } = args
  const offer =
    activeChatStructured && harness ? mobileHarnessSwitchOffer(harness.hostSupport) : 'pending'
  const { roster, load: loadRoster } = useMobileHarnessSwitchRoster({
    client: args.client ?? null,
    sessionId: harness?.sessionId ?? null,
    enabled: offer === 'available',
    rosterChanges: harness?.rosterChanges
  })
  const harnessHostName = harness?.hostName ?? ''
  const harnessSwitchHarness = harness?.switchHarness
  const harnessOnNotice = harness?.onNotice
  const messageAgent = harness?.messageAgent ?? null
  const pickMessageAgent = harness?.hostSupport?.queuedAgent ? harness.pickMessageAgent : undefined
  const harnessSwitch = useMemo<MobileNativeChatHarnessSwitch | null>(() => {
    if (offer === 'older-host') {
      return { kind: 'older-host', hostName: harnessHostName }
    }
    if (offer !== 'available' || !agent || !harnessSwitchHarness || !harnessOnNotice) {
      return null
    }
    return {
      kind: 'available',
      hostName: harnessHostName,
      currentAgent: agent,
      roster,
      onOpen: loadRoster,
      messageAgent,
      pickMessageAgent,
      switchTo: async (target, mode) => {
        const outcome = await harnessSwitchHarness(target, mode, harnessHostName)
        if (outcome.status === 'refused' || outcome.status === 'failed') {
          harnessOnNotice(outcome.message)
        }
        return outcome
      }
    }
  }, [
    agent,
    harnessHostName,
    harnessOnNotice,
    harnessSwitchHarness,
    loadRoster,
    messageAgent,
    offer,
    pickMessageAgent,
    roster
  ])
  const agentHostId = useMobileAgentHostId(hostId)
  const pluginName = useMobilePluginAgentName(agent, agentHostId)
  const agentLabel =
    activeChatStructured && agent ? (pluginName ?? mobileHarnessLabel(agent, agentHostId)) : null
  const nativeChatSessionOptions = useMemo<MobileNativeChatSessionOptionPickersProps | null>(
    () =>
      activeChatStructured
        ? structuredController
          ? { controller: structuredController, isWorking, agentLabel, harnessSwitch }
          : null
        : sessionOptions.snapshot.length > 0
          ? { controller: sessionOptions, isWorking }
          : null,
    [
      activeChatStructured,
      agentLabel,
      harnessSwitch,
      isWorking,
      sessionOptions,
      structuredController
    ]
  )

  return { nativeChatSessionOptions, recordCommand: sessionOptions.recordCommand }
}
