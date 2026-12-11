import { useMemo, useRef } from 'react'
import { Text, View } from 'react-native'
import { isStructuredAgentId } from '../../../src/shared/agent-session-provider-handle'
import { ORCHESTRATION_WORKER_APPROVAL_LIST_RUNTIME_CAPABILITY } from '../../../src/shared/orchestration-runtime-capabilities'
import { triggerError, triggerSelection } from '../platform/haptics'
import type { MobileNativeChatTab } from '../session/mobile-native-chat-eligibility'
import { mobileNativeChatScopeKey } from '../session/mobile-native-chat-scope-key'
import { structuredAgentSessionHostSupport } from '../session/mobile-structured-agent-session-host-support'
import { MobileNativeChatOverlay } from '../session/MobileNativeChatOverlay'
import { MobileWorkerApprovalBand } from '../session/MobileWorkerApprovalBand'
import { useMobileNativeChatController } from '../session/use-mobile-native-chat-controller'
import { useMobileNativeChatFileAttachments } from '../session/use-mobile-native-chat-file-attachments'
import { useMobileNativeChatImageAttachments } from '../session/use-mobile-native-chat-image-attachments'
import { useMobileNativeChatSendError } from '../session/use-mobile-native-chat-send-error'
import { useMobileNativeChatStructuredComposer } from '../session/use-mobile-native-chat-structured-composer'
import { useMobileSendCompletionGeneration } from '../session/use-mobile-send-completion-generation'
import type { RpcClient } from '../transport/rpc-client'
import { colors, spacing, typography } from '../theme/mobile-theme'
import { themedStyleSheet } from '../theme/themed-styles'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import type { ConnectionState } from '../transport/types'
import { worktreeIdOfWorkspaceKey, type WorkstreamEntry } from './use-workstreams'

const ignoreToast = (): void => {}
const ignoreBlur = (): void => {}
const ignoreFileOpen = (): void => {}
const noConnectionId = async (): Promise<string | null> => null

const ORCHESTRATOR_HINT = 'Message the orchestrator directly… (the liaison sees this)'

export type WorkstreamSessionRole = 'liaison' | 'orchestrator'

/**
 * The liaison's or the orchestrator's chat on the session's own data hooks, with the composer of a
 * structured chat. The workstream home's worktree scopes its drafts and file search; it has no
 * terminal, so the terminal-only inputs are inert. The role prefixes the tab id so the two
 * sessions never share drafts.
 */
export function WorkstreamSessionChat({
  client,
  connState,
  hostId,
  hostCapabilities,
  worktreeId,
  role,
  sessionId,
  agent,
  keyboardInset
}: {
  client: RpcClient | null
  connState: ConnectionState
  hostId: string
  hostCapabilities: readonly string[]
  worktreeId: string
  role: WorkstreamSessionRole
  sessionId: string
  agent: string
  keyboardInset: number
}) {
  useMobileColorScheme()
  const tabId = `${role}:${sessionId}`
  const scopeKey = mobileNativeChatScopeKey(hostId, worktreeId, tabId)
  const tab = useMemo<MobileNativeChatTab>(
    () => ({ type: 'agent-session', sessionId, agent }),
    [sessionId, agent]
  )
  const agentSessionHostSupport = useMemo(
    () => structuredAgentSessionHostSupport(hostCapabilities),
    [hostCapabilities]
  )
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
    onSendError: sendError.show,
    onSendResolved: sendError.clear
  })
  sendError.bannerMountedRef.current = true
  sendError.keepWhile(controller.nativeChatCommandRefusalCauses)
  const connected = connState === 'connected'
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
    baseSend: controller.handleNativeChatSendWithOutcome,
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
    consult: agentSessionHostSupport.consult === true,
    skillCatalogRef: controller.nativeChatSkillCatalogRef,
    files
  })
  const getSendCompletionGeneration = useMobileSendCompletionGeneration({
    onBlur: ignoreBlur,
    surfaceKey: scopeKey ?? ''
  })
  return (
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
      inputLockReason={connected ? null : 'disconnected'}
      sendErrorMessage={sendError.message}
      onClearSendError={sendError.clear}
      sendSurfaceId={scopeKey ?? ''}
      sessionId={sessionId}
      composerAccessory={
        client &&
        connected &&
        hostCapabilities.includes(ORCHESTRATION_WORKER_APPROVAL_LIST_RUNTIME_CAPABILITY) ? (
          <MobileWorkerApprovalBand
            client={client}
            sessionId={sessionId}
            isWorking={controller.nativeChatAgentWorking}
            onError={sendError.show}
          />
        ) : undefined
      }
      getSendCompletionGeneration={getSendCompletionGeneration}
      keyboardInset={keyboardInset}
      onConsultError={sendError.show}
    />
  )
}

type OrchestratorChatTarget =
  | { kind: 'notice'; text: string }
  | { kind: 'chat'; sessionId: string; agent: string }

function orchestratorChatTarget(entry: WorkstreamEntry): OrchestratorChatTarget {
  const { orchestratorSessionId: sessionId, orchestratorAgent: agent } = entry
  if (sessionId === null || agent === null) {
    return { kind: 'notice', text: 'The orchestrator is starting.' }
  }
  if (!isStructuredAgentId(agent)) {
    return { kind: 'notice', text: 'This phone cannot show the orchestrator chat.' }
  }
  return { kind: 'chat', sessionId, agent }
}

/** The orchestrator's chat under its hint; a notice while it has no session this phone can show. */
export function OrchestratorSegment({
  client,
  connState,
  hostId,
  hostCapabilities,
  entry,
  keyboardInset
}: {
  client: RpcClient | null
  connState: ConnectionState
  hostId: string
  hostCapabilities: readonly string[]
  entry: WorkstreamEntry
  keyboardInset: number
}) {
  useMobileColorScheme()
  const target = orchestratorChatTarget(entry)
  if (target.kind === 'notice') {
    return (
      <View style={styles.centered}>
        <Text style={styles.notice}>{target.text}</Text>
      </View>
    )
  }
  return (
    <View style={styles.chat}>
      <Text style={styles.orchestratorHint}>{ORCHESTRATOR_HINT}</Text>
      <WorkstreamSessionChat
        client={client}
        connState={connState}
        hostId={hostId}
        hostCapabilities={hostCapabilities}
        worktreeId={worktreeIdOfWorkspaceKey(entry.summary.home.workspaceKey)}
        role="orchestrator"
        sessionId={target.sessionId}
        agent={target.agent}
        keyboardInset={keyboardInset}
      />
    </View>
  )
}

const styles = themedStyleSheet(() => ({
  chat: { flex: 1 },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.lg
  },
  notice: {
    fontSize: typography.bodySize,
    color: colors.textSecondary,
    textAlign: 'center'
  },
  orchestratorHint: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
    fontSize: typography.metaSize,
    color: colors.textMuted
  }
}))
