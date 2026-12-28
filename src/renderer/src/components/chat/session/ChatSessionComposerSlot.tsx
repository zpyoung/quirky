import type { RefObject } from 'react'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { NativeChatInstallSlot } from '@/components/native-chat/NativeChatInstallSlot'
import type { AvatarChatMount } from '@/components/chat-plugin/chat-view-contract'
import { ChatHostMcp } from '../panels/ChatHostMcp'
import { PeerSessionFooter } from '../consult/PeerSessionFooter'
import type { ComposerHandle } from '../composer/composer-types'
import { ChatUsageLimitActions } from './ChatUsageLimitActions'
import { PluginAgentUnavailableFooter } from './PluginAgentUnavailableFooter'
import { ChatSessionComposer, type ChatSessionComposerProps } from './ChatSessionComposer'
import type { ChatSessionWiring } from './use-chat-session-wiring'

/** What the composer takes from the view around it rather than from the session. */
type ViewSupplied = Pick<
  ChatSessionComposerProps,
  'workflow' | 'consult' | 'fork' | 'reply' | 'dismissReply' | 'revealReply' | 'placeholder'
>

/**
 * What stands where a chat's composer goes: the composer with its install, host and usage-limit
 * rows, or the footer of a chat that takes no message, or nothing for a chat that can't be read.
 */
export function ChatSessionComposerSlot({
  session,
  composerRef,
  sessionId,
  target,
  tabId,
  isVisible,
  isFocusedGroup,
  avatar,
  continuation,
  ...supplied
}: ViewSupplied & {
  session: ChatSessionWiring
  composerRef: RefObject<ComposerHandle | null>
  sessionId: string
  target: RuntimeClientTarget
  tabId: string
  isVisible: boolean
  isFocusedGroup: boolean
  avatar?: AvatarChatMount
  continuation: ChatSessionWiring['controller']['usageLimitContinuation']
}): React.JSX.Element | null {
  const {
    agent,
    agentLabel,
    agentStatus,
    ownerWorktreeId,
    paneKey,
    provisionalLaunch,
    controller,
    queue,
    stopControls,
    reportComposerError,
    notices,
    hostPermission,
    hostHeld,
    install,
    peer,
    refreshPeer,
    consult,
    readFailedFinally,
    composerReady
  } = session
  if (readFailedFinally) {
    return null
  }
  if (peer) {
    return (
      <PeerSessionFooter
        notices={notices}
        peerName={peer.name}
        retired={peer.retired}
        delegated={peer.delegated === true}
        onStartFresh={
          consult.served && !peer.retired && !peer.delegated
            ? async () => {
                if (await consult.actions.startFresh(peer.peerKey)) {
                  refreshPeer()
                }
              }
            : undefined
        }
      />
    )
  }
  if (agentStatus) {
    return (
      <PluginAgentUnavailableFooter
        status={agentStatus}
        controller={controller}
        sessionId={sessionId}
        agent={agent}
        target={target}
        isVisible={isVisible}
        worktreeId={ownerWorktreeId}
        notices={notices}
      />
    )
  }
  return (
    <>
      {composerReady ? <NativeChatInstallSlot slot={install.slot} agentLabel={agentLabel} /> : null}
      {isVisible && !avatar && ownerWorktreeId ? (
        <ChatHostMcp target={target} agent={agent} worktreeId={ownerWorktreeId} />
      ) : null}
      <ChatUsageLimitActions
        target={target}
        continuation={continuation}
        blocked={hostHeld || install.sendBlockedReason !== null}
      />
      <ChatSessionComposer
        ref={composerRef}
        controller={controller}
        sessionId={sessionId}
        agent={agent}
        target={target}
        isVisible={isVisible}
        tabId={tabId}
        paneKey={paneKey}
        worktreeId={ownerWorktreeId ?? undefined}
        queue={queue}
        sendThroughLaunch={provisionalLaunch.sendThroughLaunch}
        spokenRepliesInForeground={isVisible && isFocusedGroup}
        starting={provisionalLaunch.starting}
        transportEnabled={provisionalLaunch.transportEnabled}
        sendBlockedReason={hostPermission.sendBlockedReason ?? install.sendBlockedReason}
        unavailableHint={install.unavailableHint}
        working={stopControls.composer.isWorking}
        onStop={stopControls.composer.onStop}
        notices={notices}
        onError={reportComposerError}
        {...(avatar
          ? {
              avatar: {
                takeMessagePrefix: avatar.takeMessagePrefix,
                peekMessagePrefix: avatar.peekMessagePrefix
              }
            }
          : {})}
        {...supplied}
      />
    </>
  )
}
