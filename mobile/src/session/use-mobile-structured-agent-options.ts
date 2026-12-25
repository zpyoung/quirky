import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { AgentSessionConversationCommand } from '../../../src/shared/agent-session-conversation-command'
import { isPluginAgentId } from '../../../src/shared/plugins/plugin-agent-id'
import { isAgentSessionHandleProvider } from '../../../src/shared/agent-session-provider-handle'
import { structuredAgentSessionSeedCatalog } from '../../../src/shared/structured-agent-session-seed-catalog'
import type {
  AgentSessionOptionResult,
  AgentSessionOptionsResult
} from '../../../src/shared/agent-session-wire'
import type { SessionOptionValue } from '../../../src/shared/native-chat-session-options'
import {
  applyStructuredAgentSessionOptions,
  canSetStructuredAgentSessionOption,
  commitStructuredAgentSessionOption,
  commitStructuredAgentSessionOptionValues,
  createStructuredAgentSessionOptionState,
  structuredAgentSessionOptionPicks,
  type StructuredAgentSessionOptionState
} from '../../../src/shared/structured-agent-session-options'
import {
  structuredAgentSessionOptionView,
  structuredAgentSessionSendSelection,
  structuredAgentSessionShownSnapshot
} from '../../../src/shared/structured-agent-session-option-view'
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  agentChatPermissionModes
} from '../../../src/shared/agent-chat-permission-mode'
import { legacyHostPermissionDescriptor } from '../../../src/shared/structured-agent-session-permission-option'
import type { RpcClient } from '../transport/rpc-client'
import { mobilePluginAgentDriver } from './mobile-host-agent-directory'
import { withPermissionChoices } from './mobile-permission-choices'
import { useMobileHostAgentsVersion } from './use-mobile-plugin-agent'
import type { StructuredAgentSessionHostSupport } from './mobile-structured-agent-session-host-support'
import {
  callAgentSession,
  type StructuredAgentSessionMutate
} from './mobile-structured-agent-session-rpc'
import { persistMobileStructuredOptionPicks } from './mobile-native-chat-session-option-persistence'
import { useMobileHostModelCatalogUpgrade } from './use-mobile-host-model-catalog-upgrade'
import {
  forgetMobileCreatedStructuredSession,
  mobileCreatedStructuredSession
} from './mobile-created-structured-sessions'
import { encodeStructuredAgentSessionOptionValue } from '../../../src/shared/structured-agent-session-option-codec'
import { useMobileStructuredOptionSurface } from './use-mobile-structured-option-surface'
import { readMobilePeerSession, type MobilePeerSession } from './mobile-native-chat-peer-session'

const NO_COMMANDS: readonly AgentSessionConversationCommand[] = []

export function useMobileStructuredAgentOptions(args: {
  agent: string | null
  /** The chat's own host, whose driver for a plugin agent narrows the modes it offers. */
  agentHostId?: string | null
  client: RpcClient | null
  sessionId: string | null
  enabled: boolean
  fence: number | null
  mutate: StructuredAgentSessionMutate
  /** Moves when the host's status says a session option changed; each move re-reads them. */
  optionStamp?: string
  /** What the host advertised; null until its status probe answers. */
  hostSupport: Pick<StructuredAgentSessionHostSupport, 'permissionModes' | 'interactionMode'> | null
}) {
  const { agent, client, enabled, fence, mutate, optionStamp, sessionId, hostSupport } = args
  const agentHostId = args.agentHostId ?? null
  // The permission table is read per host, so every snapshot and check of the options names it.
  const executionHostId = agentHostId ?? undefined
  // Every agent's seed, as on the desktop: a built-in list or the provider-default pill.
  const optionCatalog = useMemo(
    () => (agent ? structuredAgentSessionSeedCatalog(agent) : null),
    [agent]
  )
  const [optionState, setOptionState] = useState(() =>
    createStructuredAgentSessionOptionState(agent ?? 'codex', optionCatalog)
  )
  const optionStateRef = useRef(optionState)
  const activeOptionRecordRef = useRef(optionState.record)
  const pendingOptionRef = useRef<string | null>(null)
  const optionMutationGeneration = useRef(0)
  const updateOptionState = useCallback(
    (update: (current: StructuredAgentSessionOptionState) => StructuredAgentSessionOptionState) => {
      const next = update(optionStateRef.current)
      optionStateRef.current = next
      setOptionState(next)
    },
    []
  )
  const [conversationSupport, setConversationSupport] = useState<{
    sessionId: string
    commands: readonly AgentSessionConversationCommand[]
  } | null>(null)
  const [peerAnswer, setPeerAnswer] = useState<{
    sessionId: string
    peer: MobilePeerSession | null
  } | null>(null)
  const [peerReads, setPeerReads] = useState(0)
  const refreshPeerSession = useCallback(() => setPeerReads((count) => count + 1), [])
  const [imageSupport, setImageSupport] = useState<{
    sessionId: string
    acceptsImages: boolean | undefined
    /** The answer named the chat's permission mode, as only a host applying modes does. */
    statesPermissionMode: boolean
  } | null>(null)

  const optionIdentityRef = useRef(`${agent}:${sessionId}`)
  useEffect(() => {
    const identity = `${agent}:${sessionId}`
    const sameSession = optionIdentityRef.current === identity
    optionIdentityRef.current = identity
    const previous = optionStateRef.current
    const seeded = createStructuredAgentSessionOptionState(agent ?? 'codex', optionCatalog)
    // A host answer is the account's, not the fence's: keep it rather than fall back to the placeholder.
    const kept =
      sameSession && (previous.catalogSource === 'host' || previous.catalogSource === 'builtin')
        ? { ...seeded, catalog: previous.catalog, catalogSource: previous.catalogSource }
        : seeded
    // The chat's own, which a restart for a new mode keeps: the pill never blanks between them.
    const next = sameSession
      ? {
          ...kept,
          permissionMode: previous.permissionMode,
          isReadOnly: previous.isReadOnly,
          interactionMode: previous.interactionMode,
          offersInteractionMode: previous.offersInteractionMode
        }
      : kept
    optionMutationGeneration.current += 1
    pendingOptionRef.current = null
    optionStateRef.current = next
    activeOptionRecordRef.current = next.record
    setOptionState(next)
  }, [agent, enabled, fence, optionCatalog, sessionId])

  // A chat this phone created runs the listed default, as a desktop chat its own view launched does.
  const createdHere = useMemo(
    () => (sessionId ? mobileCreatedStructuredSession(sessionId) : undefined),
    [sessionId]
  )
  // An options answer made before the account's listing landed listed none of it.
  const [listingsLanded, setListingsLanded] = useState(0)
  const onListingLanded = useCallback(() => setListingsLanded((count) => count + 1), [])
  useMobileHostModelCatalogUpgrade({
    agent,
    client,
    sessionId,
    enabled,
    fence,
    newLaunch: createdHere !== undefined,
    ...(createdHere ? { worktree: createdHere.worktree } : {}),
    optionCatalog,
    activeOptionRecordRef,
    updateOptionState,
    onListingLanded
  })

  useEffect(() => {
    if (!client || !sessionId || !enabled || !optionCatalog) {
      return
    }
    let stale = false
    const readGeneration = optionMutationGeneration.current
    void callAgentSession<AgentSessionOptionsResult>(client, 'agentSession.options', { sessionId })
      .then((result) => {
        // This view keeps its latch; a later one may run a model picked here.
        forgetMobileCreatedStructuredSession(sessionId)
        // Not an option value: a pick made during the read leaves it standing.
        if (!stale) {
          setPeerAnswer({ sessionId, peer: readMobilePeerSession(result.peer) })
          setImageSupport({
            sessionId,
            acceptsImages: result.acceptsImages,
            statesPermissionMode: result.current?.permissionMode !== undefined
          })
        }
        if (!stale && optionMutationGeneration.current === readGeneration) {
          setConversationSupport({ sessionId, commands: result.conversationCommands ?? [] })
          updateOptionState((current) =>
            current.record === activeOptionRecordRef.current
              ? applyStructuredAgentSessionOptions(current, optionCatalog, result, {
                  newLaunch: createdHere !== undefined
                })
              : current
          )
        }
      })
      .catch(() => undefined)
    return () => {
      stale = true
    }
  }, [
    client,
    createdHere,
    enabled,
    optionCatalog,
    optionStamp,
    listingsLanded,
    peerReads,
    sessionId,
    fence,
    updateOptionState
  ])

  // A host predating per-chat modes (1.4.224 and older) states none: say what its chats run instead.
  const legacyHostPermissions =
    agent !== null &&
    agentChatPermissionModes(agent, executionHostId) !== null &&
    hostSupport?.permissionModes === false &&
    imageSupport?.sessionId === sessionId &&
    !imageSupport.statesPermissionMode &&
    optionState.permissionMode === null
  const fullAccessRequiresDesktop = agentChatPermissionModes(
    agent ?? '',
    executionHostId
  )?.localExplicitFullAccess
  const interactionModeHost = hostSupport ? hostSupport.interactionMode === true : undefined
  // A plugin agent's row, which can arrive after the options, decides the modes it offers.
  const hostAgentsVersion = useMobileHostAgentsVersion()
  const optionSnapshot = useMemo(() => {
    const onHost = { ...optionState, interactionModeHost, executionHostId }
    const shown = structuredAgentSessionShownSnapshot(onHost)
    if (legacyHostPermissions) {
      return [...shown, legacyHostPermissionDescriptor()]
    }
    // Until the driver is known nothing else is offered, because Pi's protocol can't ask.
    if (
      agent !== null &&
      isPluginAgentId(agent) &&
      mobilePluginAgentDriver(agent, agentHostId) === null
    ) {
      return withPermissionChoices(shown, (value, current) => value === current)
    }
    return fullAccessRequiresDesktop
      ? withPermissionChoices(shown, (value) => value !== 'full-access')
      : shown
  }, [
    agent,
    agentHostId,
    executionHostId,
    fullAccessRequiresDesktop,
    hostAgentsVersion,
    interactionModeHost,
    legacyHostPermissions,
    optionState
  ])

  const setStructuredOption = useCallback(
    async (id: string, value: SessionOptionValue): Promise<boolean> => {
      const currentState = optionStateRef.current
      const encoded = encodeStructuredAgentSessionOptionValue(id, value)
      if (
        pendingOptionRef.current !== null ||
        !client ||
        !sessionId ||
        !optionCatalog ||
        encoded === null ||
        (fullAccessRequiresDesktop &&
          id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID &&
          encoded === 'full-access') ||
        !canSetStructuredAgentSessionOption(
          {
            ...structuredAgentSessionOptionView(
              { ...currentState, interactionModeHost },
              undefined,
              {}
            ),
            executionHostId
          },
          id,
          value
        )
      ) {
        return false
      }
      const targetRecord = currentState.record
      const mutationGeneration = ++optionMutationGeneration.current
      const isCurrent = (): boolean =>
        activeOptionRecordRef.current === targetRecord &&
        optionMutationGeneration.current === mutationGeneration
      // Record-only: shown at once, so the picker stays usable while the write waits behind a start.
      const shownAtOnce = id === AGENT_CHAT_PERMISSION_MODE_OPTION_ID
      if (shownAtOnce) {
        updateOptionState((current) =>
          current.record === targetRecord
            ? commitStructuredAgentSessionOption(current, id, encoded)
            : current
        )
      } else {
        pendingOptionRef.current = id
        updateOptionState((current) => ({ ...current, pendingId: id }))
      }
      // A same-fence accepted write, or a shown one that failed, reads back what the host now holds.
      let readsBack = shownAtOnce
      try {
        const result = await mutate<AgentSessionOptionResult>(
          'agentSession.setOption',
          'agentSession.setOption',
          { key: id, value: encoded }
        )
        if (!isCurrent()) {
          return result.status !== 'rejected'
        }
        if (result.status === 'accepted') {
          const committed = result.value.options ?? { [id]: encoded }
          updateOptionState((current) =>
            current.record === targetRecord && result.sameFence
              ? commitStructuredAgentSessionOptionValues(current, committed)
              : current
          )
          // Only an accepted pick: an `unknown` outcome commits optimistically to the
          // visible record, and remembering one the provider refused would seed a
          // launch the user never chose.
          if (agent) {
            void persistMobileStructuredOptionPicks({
              client,
              agent,
              picks: structuredAgentSessionOptionPicks(currentState, committed)
            })
          }
          readsBack = result.sameFence
          return true
        }
        if (result.status === 'unknown') {
          readsBack = false
          updateOptionState((current) =>
            current.record === targetRecord
              ? commitStructuredAgentSessionOption(current, id, encoded)
              : current
          )
          return true
        }
        return false
      } finally {
        if (readsBack && isCurrent()) {
          void callAgentSession<AgentSessionOptionsResult>(client, 'agentSession.options', {
            sessionId
          })
            .then((refreshed) => {
              if (isCurrent()) {
                updateOptionState((latest) =>
                  latest.record === targetRecord
                    ? applyStructuredAgentSessionOptions(latest, optionCatalog, refreshed, {
                        newLaunch: createdHere !== undefined
                      })
                    : latest
                )
              }
            })
            .catch(() => undefined)
        }
        if (isCurrent()) {
          pendingOptionRef.current = null
          updateOptionState((current) =>
            current.record === targetRecord && current.pendingId === id
              ? { ...current, pendingId: null }
              : current
          )
        }
      }
    },
    [
      agent,
      client,
      createdHere,
      executionHostId,
      fullAccessRequiresDesktop,
      interactionModeHost,
      mutate,
      optionCatalog,
      sessionId,
      updateOptionState
    ]
  )

  // Read, not rendered: what the chat holds when the send goes out.
  const sendSelection = useCallback(
    () => structuredAgentSessionSendSelection(optionStateRef.current),
    []
  )
  const { optionPickerRequest, invokeStructuredOption, optionSurface } =
    useMobileStructuredOptionSurface({
      optionSnapshot,
      setStructuredOption,
      optionStateRef,
      executionHostId
    })

  return {
    optionPickerRequest,
    conversationCommands:
      conversationSupport?.sessionId === sessionId ? conversationSupport.commands : NO_COMMANDS,
    /** The chat takes images, as its options report says; else only Claude and Codex, as before. */
    acceptsImages:
      (imageSupport?.sessionId === sessionId ? imageSupport.acceptsImages : undefined) ??
      (agent !== null && isAgentSessionHandleProvider(agent)),
    optionSnapshot,
    optionSurface,
    pendingOptionId: optionState.pendingId,
    setStructuredOption,
    invokeStructuredOption,
    sendSelection,
    /** The chat serves another as its peer; null when it doesn't, undefined until the host says. */
    peerSession: peerAnswer?.sessionId === sessionId ? peerAnswer.peer : undefined,
    /** Reads the options answer again, as a Start fresh from this peer's own tab retires it. */
    refreshPeerSession
  }
}
