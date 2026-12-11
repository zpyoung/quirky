import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { Pressable, Text, View } from 'react-native'
import { X } from 'lucide-react-native'
import { formatScreenContextEnvelope } from '../../../src/shared/avatar/avatar-envelopes'
import type { InboxItem, ScreenContext } from '../../../src/shared/avatar/avatar-types'
import type { AvatarThreadResult } from '../../../src/shared/rpc-contract/avatar-params'
import { triggerError, triggerSelection } from '../platform/haptics'
import type { MobileNativeChatTab } from '../session/mobile-native-chat-eligibility'
import { mobileNativeChatScopeKey } from '../session/mobile-native-chat-scope-key'
import { structuredAgentSessionHostSupport } from '../session/mobile-structured-agent-session-host-support'
import { MobileNativeChatOverlay } from '../session/MobileNativeChatOverlay'
import {
  MobileNativeChatClaimContext,
  type MobileNativeChatClaimRenders
} from '../session/mobile-native-chat-claim-context'
import { useMobileNativeChatController } from '../session/use-mobile-native-chat-controller'
import { useMobileNativeChatFileAttachments } from '../session/use-mobile-native-chat-file-attachments'
import { useMobileNativeChatImageAttachments } from '../session/use-mobile-native-chat-image-attachments'
import { useMobileNativeChatSendError } from '../session/use-mobile-native-chat-send-error'
import { useMobileNativeChatStructuredComposer } from '../session/use-mobile-native-chat-structured-composer'
import { useMobileSendCompletionGeneration } from '../session/use-mobile-send-completion-generation'
import { colors, radii, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { RpcClient } from '../transport/rpc-client'
import type { ConnectionState } from '../transport/types'
import { avatarClaimTurnIds, sameAvatarClaimTurnIds } from './avatar-claim-turns'
import { AvatarClaimSourceContext, avatarClaimRender, type AvatarClaimSource } from './AvatarClaim'
import { useAvatarTimeline } from './AvatarTimeline'

const ignoreToast = (): void => {}
const ignoreBlur = (): void => {}
const ignoreFileOpen = (): void => {}
const noConnectionId = async (): Promise<string | null> => null

/** What you're looking at, sent with your next message; clearing it skips one send. */
function ContextChip({ context, onClear }: { context: ScreenContext; onClear: () => void }) {
  useMobileColorScheme()
  return (
    <View style={styles.contextRow}>
      <Text style={styles.contextLabel}>Seeing</Text>
      <View style={styles.contextChip}>
        <Text style={styles.contextChipLabel} numberOfLines={1}>
          {context.label}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Don't send screen context"
          hitSlop={spacing.sm}
          onPress={onClear}
        >
          <X size={12} color={colors.textMuted} />
        </Pressable>
      </View>
    </View>
  )
}

/**
 * The avatar's chat on the session's own data hooks, with a structured chat's composer. Every
 * send carries the screen context while its chip is shown.
 */
export function AvatarChat({
  client,
  connState,
  hostId,
  hostCapabilities,
  thread,
  agent,
  locked,
  screenContext,
  items,
  transcriptHidden,
  keyboardInset,
  onOpenRules,
  onReopened
}: {
  client: RpcClient | null
  connState: ConnectionState
  hostId: string
  hostCapabilities: readonly string[]
  thread: AvatarThreadResult
  agent: string
  locked: boolean
  screenContext: ScreenContext | null
  /** The inbox items the avatar last reported, which its relayed claims cite. */
  items: readonly InboxItem[]
  /** A card stands alone above the composer, as the thread hides under it. */
  transcriptHidden: boolean
  keyboardInset: number
  onOpenRules: () => void
  onReopened: () => void
}) {
  useMobileColorScheme()
  const { sessionId, tabId, worktreeId } = thread
  const scopeKey = mobileNativeChatScopeKey(hostId, worktreeId, tabId)
  const tab = useMemo<MobileNativeChatTab>(
    () => ({ type: 'agent-session', sessionId, agent }),
    [sessionId, agent]
  )
  const agentSessionHostSupport = useMemo(
    // the avatar never leads a consult, so `@@` and `/debate` reach it as text, as on the desktop
    () => ({ ...structuredAgentSessionHostSupport(hostCapabilities), consult: false }),
    [hostCapabilities]
  )
  // the context you cleared; a new screen gives a new context, which shows again
  const [skippedContext, setSkippedContext] = useState<ScreenContext | null>(null)
  const contextSkipped = screenContext !== null && skippedContext === screenContext
  const contextRef = useRef<ScreenContext | null>(null)
  contextRef.current = contextSkipped ? null : screenContext
  const activeHandleRef = useRef<string | null>(null)
  const deviceTokenRef = useRef<string | null>(null)
  const sendError = useMobileNativeChatSendError({ scopeKey, showToast: ignoreToast })
  const controller = useMobileNativeChatController({
    client,
    hostId,
    worktreeId,
    activeSessionTab: tab,
    activeSessionTabId: tabId,
    activeHandleRef,
    deviceTokenRef,
    nativeChatTranscriptIsLocalReadable: false,
    nativeChatInputLeaseReady: false,
    connState,
    agentSessionHostSupport,
    preserveContextHistory: true,
    allowOfflineSend: false,
    onSendError: sendError.show,
    onSendResolved: sendError.clear
  })
  sendError.bannerMountedRef.current = true
  sendError.keepWhile(controller.nativeChatCommandRefusalCauses)
  const baseSend = controller.handleNativeChatSendWithOutcome
  const sendWithContext = useCallback<typeof baseSend>(
    (text, ...rest) => {
      const context = contextRef.current
      setSkippedContext(null)
      return baseSend(
        context === null ? text : `${formatScreenContextEnvelope(context)}\n${text}`,
        ...rest
      )
    },
    [baseSend]
  )
  const connected = connState === 'connected'
  const decorateTranscript = useAvatarTimeline({ client, connected, onOpenRules, onReopened })
  const files = useMobileNativeChatFileAttachments({
    client,
    sessionId,
    scopeKey,
    enabled: connected,
    showToast: ignoreToast
  })
  const images = useMobileNativeChatImageAttachments({
    client,
    agent: controller.nativeChatAgent,
    activeHandleRef,
    deviceTokenRef,
    getActiveWorktreeConnectionId: noConnectionId,
    connState,
    scopeKey,
    enabled: connected,
    structuredNativeChat: true,
    files: files.files,
    onFilesSent: files.removeFiles,
    showToast: ignoreToast,
    onSendError: sendError.show,
    baseSend: sendWithContext,
    readSeededLaunchDraft: controller.readSeededLaunchDraft,
    onAttachSuccess: triggerSelection,
    onError: triggerError
  })
  const structuredComposer = useMobileNativeChatStructuredComposer({
    client,
    hostId,
    sessionId,
    structured: true,
    connected,
    acceptsFiles: agentSessionHostSupport.phoneAttachments,
    conversationCommands: controller.nativeChatSessionOptions?.controller.conversationCommands,
    sharedSkills: agentSessionHostSupport.sharedSkills === true,
    skillCatalogRef: controller.nativeChatSkillCatalogRef,
    files
  })
  const getSendCompletionGeneration = useMobileSendCompletionGeneration({
    onBlur: ignoreBlur,
    surfaceKey: scopeKey ?? ''
  })
  const messages = controller.nativeChatSession.messages
  const turnJournal = controller.nativeChatTurnJournal
  const turnIds = useMemo(() => avatarClaimTurnIds(messages, turnJournal), [messages, turnJournal])
  // rows read claims through context, so a streamed frame that moves no turn must not redraw them
  const [heldTurnIds, setHeldTurnIds] = useState(turnIds)
  const turnsMoved = !sameAvatarClaimTurnIds(heldTurnIds, turnIds)
  if (turnsMoved) {
    setHeldTurnIds(turnIds)
  }
  const shownTurnIds = turnsMoved ? turnIds : heldTurnIds
  const claimRenders = useMemo<MobileNativeChatClaimRenders>(
    () => (messageId) => avatarClaimRender(shownTurnIds.get(messageId) ?? null),
    [shownTurnIds]
  )
  const claimSource = useMemo<AvatarClaimSource>(() => ({ client, items }), [client, items])
  const chip: ReactNode =
    screenContext !== null && !contextSkipped && !locked ? (
      <ContextChip context={screenContext} onClear={() => setSkippedContext(screenContext)} />
    ) : null
  return (
    <AvatarClaimSourceContext.Provider value={claimSource}>
      <MobileNativeChatClaimContext.Provider value={claimRenders}>
        <MobileNativeChatOverlay
          controller={controller}
          onOpenFile={ignoreFileOpen}
          images={images}
          structuredComposer={structuredComposer}
          onMicPress={undefined}
          micActive={false}
          dictationMode={undefined}
          onMicPressIn={ignoreBlur}
          onMicPressOut={ignoreBlur}
          inputLockReason={locked || !connected ? 'unavailable' : null}
          sendErrorMessage={sendError.message}
          onClearSendError={sendError.clear}
          sendSurfaceId={scopeKey ?? ''}
          sessionId={sessionId}
          getSendCompletionGeneration={getSendCompletionGeneration}
          keyboardInset={keyboardInset}
          composerAccessory={chip}
          transcriptHidden={transcriptHidden}
          decorateTranscript={decorateTranscript}
          sessionOptionsHidden
        />
      </MobileNativeChatClaimContext.Provider>
    </AvatarClaimSourceContext.Provider>
  )
}

const styles = themedStyleSheet(() => ({
  contextRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.xs
  },
  contextLabel: { fontSize: typography.metaSize, color: colors.textMuted },
  contextChip: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radii.composer,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgRaised
  },
  contextChipLabel: { flexShrink: 1, fontSize: typography.metaSize, color: colors.textSecondary }
}))
