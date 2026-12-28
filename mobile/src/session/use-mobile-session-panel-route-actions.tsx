import { useCallback, useEffect, useRef, useState } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import { persistMirrored } from '../storage/mirrored-storage-keys'
import type { LayoutChangeEvent } from 'react-native'
import { Bot, MessageSquare } from 'lucide-react-native'
import {
  type ActivePanel,
  resolvePanelAction,
  shouldShowSessionHeaderChecksAction,
  panelRouteDescriptor
} from './session-panel-host'
import { MobileAgentIcon } from '../components/MobileAgentIcon'
import {
  useWorkspaceExecutionHost,
  workspaceRouteHref,
  workspaceRouteParams
} from '../navigation/workspace-execution-host'
import type { MobileSessionPresentationModel } from './use-mobile-session-presentation'
import type {
  MobileNewTabAgentOption,
  MobileNewTabChatOption,
  MobileNewTabPiBoltOption
} from './mobile-new-tab-agent-options'
import {
  newChatStartHint,
  newChatUnavailableMessage,
  piBoltStartHint,
  piBoltUnavailableMessage
} from './mobile-new-chat-launch'
import { narrowStructuredLaunchSeedOptions } from '../../../src/shared/native-chat-session-option-defaults'
import { getAgentSessionOptionLaunchCatalog } from '../../../src/shared/agent-session-option-launch'
import { useHostDescriptor } from '../transport/host-descriptor-store'
import { hostCanPickTerminalLaunchOptions } from './mobile-new-tab-agent-options'

const LAUNCH_SURFACE_KEY = 'quirky:new-tab-launch-surface'
type NewTabLaunchSurface = 'chat' | 'terminal'

export function useMobileSessionPanelRouteActions(scope: MobileSessionPresentationModel) {
  const executionHost = useWorkspaceExecutionHost()
  const {
    hostId,
    worktreeId,
    isFolderWorkspaceRoute,
    isFloatingWorkspaceRoute,
    router,
    worktreeName,
    activePanel,
    setActivePanel,
    setSessionContentRowWidth,
    canDockPanel,
    prRepoContextLoaded,
    prIsGithubRepo,
    pendingDiffNotesDelivery,
    setPendingDiffNotesDelivery,
    creating,
    creatingBrowser,
    creatingMarkdown,
    showCreateTabDrawer,
    setShowCreateTabDrawer,
    setNewChatComposerStart,
    setTerminalLaunchDraft,
    client,
    hostCapabilities,
    createTabAgentLoadState,
    createTabAgentOptions,
    agentSessionHistorySupported,
    clearDeliveredDiffComments,
    sendDiffNotesToNewAgent,
    showToast,
    handleCreateTerminal
  } = scope
  const hostName = useHostDescriptor(hostId)?.machineName ?? 'this host'
  const canPickTerminalOptions = hostCanPickTerminalLaunchOptions(hostCapabilities)
  const otherRuntimeAgentRow = {
    label: 'Agents on Another Server',
    hint: 'Pair that server directly',
    icon: Bot,
    disabled: true,
    onPress: () => {}
  }
  const chatOption = createTabAgentOptions.find(
    (option): option is MobileNewTabChatOption => option.kind === 'chat'
  )
  const agentOptions = createTabAgentOptions.flatMap((option): MobileNewTabAgentOption[] =>
    option.kind === 'agent' ? [option] : []
  )
  const piBoltOption = createTabAgentOptions.find(
    (option): option is MobileNewTabPiBoltOption => option.kind === 'pi-bolt'
  )
  const unavailablePiBoltReason = piBoltOption
    ? piBoltUnavailableMessage(piBoltOption, hostCapabilities)
    : null
  const unavailableChatReason = chatOption
    ? newChatUnavailableMessage(chatOption, hostCapabilities)
    : null
  const [savedLaunchSurface, setSavedLaunchSurface] = useState<NewTabLaunchSurface | null>(null)
  const launchSurfaceRevision = useRef(0)
  useEffect(() => {
    if (!showCreateTabDrawer) {
      return
    }
    let stale = false
    const revision = launchSurfaceRevision.current
    void AsyncStorage.getItem(LAUNCH_SURFACE_KEY).then(
      (value) => {
        if (!stale && revision === launchSurfaceRevision.current) {
          setSavedLaunchSurface(value === 'chat' || value === 'terminal' ? value : null)
        }
      },
      () => {}
    )
    return () => {
      stale = true
    }
  }, [showCreateTabDrawer])
  const launchSurface = savedLaunchSurface ?? (chatOption?.opensByDefault ? 'chat' : 'terminal')
  const selectLaunchSurface = (surface: NewTabLaunchSurface) => {
    launchSurfaceRevision.current++
    setSavedLaunchSurface(surface)
    void persistMirrored(LAUNCH_SURFACE_KEY, surface).catch(() => {
      showToast('Could not save the agent launch preference.')
    })
  }
  const chatActions = chatOption
    ? [
        {
          label: chatOption.label,
          hint: unavailableChatReason ?? newChatStartHint(chatOption),
          icon: MessageSquare,
          disabled: unavailableChatReason !== null,
          // Why: the composer is a second drawer, which iOS opens only after this sheet is gone.
          closeBeforePress: true,
          onPress: () => setNewChatComposerStart(chatOption)
        }
      ]
    : []
  // The direct Pi-Bolt entry: a blank structured chat on tap, whatever the Chat/CLI
  // toggle says, like every other tap-to-launch harness — and never a terminal.
  const piBoltActions = piBoltOption
    ? [
        {
          label: piBoltOption.label,
          hint: unavailablePiBoltReason ?? piBoltStartHint(piBoltOption),
          renderIcon: () => <MobileAgentIcon agentId={piBoltOption.agent} size={16} />,
          disabled: unavailablePiBoltReason !== null,
          onPress: () => {
            setShowCreateTabDrawer(false)
            void handleCreateTerminal(piBoltOption.agent, {
              chat: {
                prompt: '',
                ...(piBoltOption.sessionOptions
                  ? { sessionOptions: piBoltOption.sessionOptions }
                  : {})
              }
            })
          }
        }
      ]
    : []
  const noEnabledAgentsRow = {
    label: 'No Enabled Agents',
    icon: Bot,
    disabled: true,
    onPress: () => {}
  }
  const createTabAgentActions =
    createTabAgentLoadState === 'loading'
      ? [
          {
            label: 'Detecting Agents',
            icon: Bot,
            disabled: true,
            loading: true,
            onPress: () => {}
          }
        ]
      : createTabAgentOptions.length > 0
        ? [
            ...chatActions,
            ...piBoltActions,
            ...(agentOptions.length > 0
              ? agentOptions.map((option) => {
                  const canOpenChat =
                    launchSurface === 'chat' &&
                    unavailableChatReason === null &&
                    chatOption?.engines.includes(option.agent)
                  const supportsOptions =
                    !canOpenChat &&
                    !option.ssh &&
                    getAgentSessionOptionLaunchCatalog(option.agent) !== null
                  const opensPicker = supportsOptions && canPickTerminalOptions
                  return {
                    label: option.label,
                    renderIcon: () => <MobileAgentIcon agentId={option.agent} size={16} />,
                    ...(opensPicker
                      ? { closeBeforePress: true }
                      : supportsOptions && { hint: `Update Quirky on ${hostName} to pick models` }),
                    onPress: () => {
                      if (opensPicker) {
                        setTerminalLaunchDraft({ client, worktreeId, option })
                        return
                      }
                      setShowCreateTabDrawer(false)
                      void handleCreateTerminal(
                        option.agent,
                        canOpenChat ? { chat: { prompt: '' } } : undefined
                      )
                    }
                  }
                })
              : piBoltActions.length > 0
                ? []
                : [noEnabledAgentsRow])
          ]
        : createTabAgentLoadState === 'loaded'
          ? [noEnabledAgentsRow]
          : createTabAgentLoadState === 'other-runtime'
            ? [otherRuntimeAgentRow]
            : createTabAgentLoadState === 'error'
              ? [
                  {
                    label: 'Agent Presets Unavailable',
                    hint: 'Check the host connection',
                    icon: Bot,
                    disabled: true,
                    onPress: () => {}
                  }
                ]
              : []
  // Pi-Bolt takes the notes as a chat's first turn, or not at all: never a terminal paste.
  const piBoltDiffNotesActions =
    piBoltOption && pendingDiffNotesDelivery !== null
      ? [
          {
            label: piBoltOption.label,
            hint: unavailablePiBoltReason ?? 'New agent session',
            icon: Bot,
            disabled: unavailablePiBoltReason !== null,
            onPress: () => {
              const delivery = pendingDiffNotesDelivery
              setPendingDiffNotesDelivery(null)
              if (!delivery) {
                return
              }
              const sessionOptions =
                piBoltOption.sessionOptions ??
                narrowStructuredLaunchSeedOptions({
                  model: piBoltOption.model,
                  effort: piBoltOption.effort
                })
              void sendDiffNotesToNewAgent(delivery, async () => {
                await handleCreateTerminal(piBoltOption.agent, {
                  chat: {
                    prompt: delivery.prompt,
                    ...(sessionOptions ? { sessionOptions } : {})
                  },
                  initialPrompt: delivery.prompt,
                  onPromptSent: () => void clearDeliveredDiffComments(delivery.comments)
                })
              })
            }
          }
        ]
      : []
  const sendDiffNotesAgentActions =
    pendingDiffNotesDelivery === null
      ? []
      : createTabAgentLoadState === 'loading'
        ? [
            {
              label: 'Detecting Agents',
              icon: Bot,
              disabled: true,
              loading: true,
              onPress: () => {}
            }
          ]
        : agentOptions.length > 0 || piBoltDiffNotesActions.length > 0
          ? [
              ...piBoltDiffNotesActions,
              ...agentOptions.map((option) => ({
                label: option.label,
                hint: 'New agent session',
                icon: Bot,
                onPress: () => {
                  const delivery = pendingDiffNotesDelivery
                  setPendingDiffNotesDelivery(null)
                  if (!delivery) {
                    return
                  }
                  void sendDiffNotesToNewAgent(delivery, async () => {
                    await handleCreateTerminal(option.agent, {
                      initialPrompt: delivery.prompt,
                      onPromptSent: () => void clearDeliveredDiffComments(delivery.comments)
                    })
                  })
                }
              }))
            ]
          : createTabAgentLoadState === 'loaded'
            ? [
                {
                  label: 'No Enabled Agents',
                  icon: Bot,
                  disabled: true,
                  onPress: () => {}
                }
              ]
            : createTabAgentLoadState === 'other-runtime'
              ? [otherRuntimeAgentRow]
              : createTabAgentLoadState === 'error'
                ? [
                    {
                      label: 'Agent Presets Unavailable',
                      hint: 'Copy notes instead',
                      icon: Bot,
                      disabled: true,
                      onPress: () => {}
                    }
                  ]
                : []

  // Panel-icon taps route through the dock-vs-push decision (U1): dock-capable rows dock, constrained rows push.
  const handleSessionContentRowLayout = useCallback((event: LayoutChangeEvent) => {
    const width = Math.round(event.nativeEvent.layout.width)
    setSessionContentRowWidth((prev) => (prev === width ? prev : width))
  }, [])

  const handlePanelTap = (tapped: Exclude<ActivePanel, null>) => {
    const action = resolvePanelAction({ canDock: canDockPanel, tapped, current: activePanel })
    if (action.kind === 'dock') {
      setActivePanel(action.next)
      return
    }
    const descriptor = panelRouteDescriptor(action.panel)
    router.push({
      pathname: descriptor.pathname,
      params: {
        hostId,
        worktreeId,
        name: worktreeName || '',
        // SC + PR both land on the source-control hub with origin:'session' for post-diff-open dismissal (U2); Files opts out.
        ...(action.panel === 'sourceControl' || action.panel === 'pr' ? { origin: 'session' } : {}),
        // The PR panel routes into the hub's Pull Request segment via descriptor params.
        ...descriptor.params,
        ...workspaceRouteParams(executionHost)
      }
    })
  }

  const openAgentSessionHistory = () => {
    const params = new URLSearchParams({ name: worktreeName || '' })
    router.push(
      workspaceRouteHref(
        `/h/${hostId}/agent-history/${encodeURIComponent(worktreeId)}?${params.toString()}`,
        executionHost
      )
    )
  }
  const showAgentSessionHistoryAction =
    !isFolderWorkspaceRoute && !isFloatingWorkspaceRoute && agentSessionHistorySupported === true
  const showChecksAction = shouldShowSessionHeaderChecksAction({
    isFolderWorkspaceRoute: isFolderWorkspaceRoute || isFloatingWorkspaceRoute,
    repoContextLoaded: prRepoContextLoaded,
    hostedChecksSupported: prIsGithubRepo
  })
  const showFolderSourceControlAction = isFolderWorkspaceRoute && !isFloatingWorkspaceRoute
  const showHeaderMoreButton =
    showAgentSessionHistoryAction || showChecksAction || showFolderSourceControlAction
  const createTabBusy = creating || creatingBrowser || creatingMarkdown
  return {
    createTabAgentActions,
    launchSurface,
    selectLaunchSurface,
    sendDiffNotesAgentActions,
    handleSessionContentRowLayout,
    handlePanelTap,
    openAgentSessionHistory,
    showAgentSessionHistoryAction,
    showChecksAction,
    showFolderSourceControlAction,
    showHeaderMoreButton,
    createTabBusy
  }
}
