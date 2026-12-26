import { Animated, View, Text, Pressable, ActivityIndicator } from 'react-native'
import { saveTerminalTextScale } from '../storage/preferences'
import { MobileBrowserPane } from '../browser/MobileBrowserPane'
import { MobileBrowserClientHostNotice } from '../browser/MobileBrowserClientHostNotice'
import { TerminalPaneView } from './TerminalPaneView'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { MobileNativeChatOverlay } from './MobileNativeChatOverlay'
import { MobileChatHostMcp } from './MobileChatHostMcp'
import { MobileChatFreshStart } from './fresh-start/MobileChatFreshStart'
import { mobilePluginAgentDriver } from './mobile-host-agent-directory'
import { AGENT_SESSION_FRESH_START_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session-runtime-capabilities'
import { mobileChatAgentHasMcp } from './mobile-chat-host-mcp-offer'
import { useMobileAgentHostId, useMobileHostAgentsVersion } from './use-mobile-plugin-agent'
import { CHAT_HOST_MCP_RUNTIME_CAPABILITY } from '../../../src/shared/mcp-servers/mcp-servers-capability'
import { openMobilePeerSessionTab } from './mobile-native-chat-peer-session-tab'
import { resolveMobileNativeChatSessionId } from './mobile-native-chat-eligibility'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { styles } from './mobile-session-styles'
import type { MobileSessionController } from './use-mobile-session-controller'
import { useReportAgentFocus } from './use-report-agent-focus'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { FileReader } from './MobileSessionFileReader'
import { MarkdownReader } from './MobileSessionMarkdownReader'
import { useTerminalFontStyle } from '../terminal/use-terminal-font-style'
import { useMobileChatFork } from './use-mobile-chat-fork'
import { useMountedTerminalHandles } from './use-mounted-terminal-handles'
import { MobileChatUsageLimitActions } from './MobileChatUsageLimitActions'
import { PHONE_PROVIDER_ACCOUNT_SWITCH_RUNTIME_CAPABILITY } from '../../../src/shared/account-runtime-capabilities'
import { useOpenMobileAccounts } from '../accounts/use-open-mobile-accounts'

export function MobileSessionActiveContent({
  controller
}: {
  controller: MobileSessionController
}) {
  useMobileColorScheme()
  const executionHost = useWorkspaceExecutionHost()
  const {
    hostId,
    worktreeId,
    insets,
    connState,
    client,
    terminals,
    terminalTextScale,
    setTerminalTextScale,
    activeHandle,
    markdownDocs,
    fileDocs,
    diffComments,
    diffCommentBusy,
    createError,
    setCreateError,
    setShowCreateTabDrawer,
    dictationMode,
    dictationEnabled,
    toastMessage,
    handleTerminalTap,
    browserScreencastSupported,
    browserLoadControlsSupported,
    showToast,
    nativeChatSendError,
    nativeChatOverlayInputLockReason,
    nativeChatController,
    dictation,
    handleDictationToggle,
    handleDictationPressIn,
    handleDictationPressOut,
    readMarkdownTab,
    addDiffCommentForFile,
    deleteDiffCommentForFile,
    copyDiffCommentsToClipboard,
    sendDiffCommentsToAgent,
    sendingDiffCommentIds,
    updateMarkdownLocalContent,
    copyMarkdownLocalContent,
    discardMarkdownLocalContent,
    saveMarkdownTab,
    setTerminalWebViewRef,
    handleTerminalWebReady,
    notifyTerminalFrame,
    notifyTerminalCellBoxChange,
    handleFileTap,
    handleNativeChatFileTap,
    handleTerminalOpenUrl,
    handleTerminalInput,
    handleTerminalQueryReply,
    handleSelectionMode,
    handleSelectionCopy,
    handleSelectionEvicted,
    handleClipboardWrite,
    handleModesChanged,
    handleKeyboardAvoidanceMetrics,
    handleHaptic,
    nativeChatImages,
    nativeChatClipboard,
    readChatClipboardImage,
    nativeChatStructuredComposer,
    activeMarkdownTab,
    activeFileTab,
    activeBrowserTab,
    activePendingTerminalTab,
    isPendingTerminalRecoveryParked,
    retryPendingTerminalRecovery,
    showLoadingState,
    showEmptyState,
    keyboardLift,
    activeTerminalKeyboardLift,
    toastAnimatedStyle,
    createTabBusy
  } = controller
  const { sessionTabsRef, fetchSessionTabs, switchSessionTab } = controller
  const activeTab = controller.activeSessionTab
  const chatSessionId = resolveMobileNativeChatSessionId(activeTab)
  const usageLimitContinuation = nativeChatController.nativeChatUsageLimitContinuation
  const openAccounts = useOpenMobileAccounts()
  const [mcpRequest, setMcpRequest] = useState<{ sessionId: string } | null>(null)
  const agentHostId = useMobileAgentHostId(hostId)
  // The driver that decides this can be read after the chat is drawn.
  useMobileHostAgentsVersion()
  const canOpenMcp =
    connState === 'connected' &&
    activeTab?.type === 'agent-session' &&
    mobileChatAgentHasMcp(activeTab.agent, agentHostId) &&
    !nativeChatController.nativeChatConsult?.peerSession &&
    controller.hostCapabilities.includes(CHAT_HOST_MCP_RUNTIME_CAPABILITY)
  const chatMcp =
    client && canOpenMcp ? (
      <MobileChatHostMcp
        key={chatSessionId}
        client={client}
        agent={activeTab.agent}
        worktreeId={worktreeId}
        {...(mcpRequest && mcpRequest.sessionId === chatSessionId
          ? { openRequest: mcpRequest }
          : {})}
      />
    ) : null
  const freshStart =
    client &&
    chatSessionId &&
    activeTab?.type === 'agent-session' &&
    mobilePluginAgentDriver(activeTab.agent, agentHostId) === 'pi-rpc' &&
    !nativeChatController.nativeChatConsult?.peerSession &&
    controller.hostCapabilities.includes(AGENT_SESSION_FRESH_START_RUNTIME_CAPABILITY) ? (
      <MobileChatFreshStart
        key={`fresh-start:${chatSessionId}`}
        client={client}
        sessionId={chatSessionId}
        connected={connState === 'connected'}
        getGeneration={controller.getSendCompletionGeneration}
        fetchTabs={fetchSessionTabs}
        getTabs={() => sessionTabsRef.current}
        switchTab={switchSessionTab}
        reportError={nativeChatSendError.show}
      />
    ) : null
  // This route opens the paired host's Accounts, not the server behind a relayed workspace.
  const canOpenChatAccounts =
    (!executionHost || executionHost === 'local') &&
    (nativeChatController.nativeChatAgent !== 'antigravity' ||
      controller.hostCapabilities.includes(PHONE_PROVIDER_ACCOUNT_SWITCH_RUNTIME_CAPABILITY))
  const peerSession = nativeChatController.nativeChatConsult?.peerSession
  const hostCommands = useMemo(
    () =>
      chatSessionId && !peerSession
        ? {
            usage: canOpenChatAccounts ? () => openAccounts(hostId) : null,
            mcp: canOpenMcp ? () => setMcpRequest({ sessionId: chatSessionId }) : null
          }
        : undefined,
    [canOpenChatAccounts, canOpenMcp, chatSessionId, hostId, openAccounts, peerSession]
  )
  const chatFork = useMobileChatFork({
    client,
    sessionId: chatSessionId,
    hostCapabilities: controller.hostCapabilities,
    connected: connState === 'connected',
    working: nativeChatController.nativeChatAgentWorking,
    items: nativeChatController.nativeChatTurnJournal?.items,
    getGeneration: controller.getSendCompletionGeneration,
    fetchTabs: fetchSessionTabs,
    getTabs: () => sessionTabsRef.current,
    switchTab: switchSessionTab,
    reportError: nativeChatSendError.show
  })
  const { terminalHostSettings } = controller
  const { style: terminalFontStyle } = useTerminalFontStyle()
  const terminalFrameShown =
    !showLoadingState &&
    !showEmptyState &&
    !activeMarkdownTab &&
    !activeFileTab &&
    !activeBrowserTab &&
    !activePendingTerminalTab
  const mountedTerminals = useMountedTerminalHandles(terminals, activeHandle, terminalFrameShown)
  useReportAgentFocus({
    client: client ?? null,
    sessionId: activeTab?.type === 'agent-session' ? (activeTab.sessionId ?? null) : null,
    connected: connState === 'connected'
  })
  useEffect(() => {
    void client?.setClientHostedBrowserRows?.(true)
  }, [client])
  const openPeerSession = useCallback(
    (peerSessionId: string, peerName: string) => {
      if (!client) {
        return
      }
      void openMobilePeerSessionTab({
        client,
        peerSessionId,
        fetchSessionTabs,
        getTabs: () => sessionTabsRef.current,
        switchSessionTab
      }).then((opened) => {
        if (!opened) {
          nativeChatSendError.show(`Couldn't open ${peerName}'s session.`)
        }
      })
    },
    [client, fetchSessionTabs, nativeChatSendError, sessionTabsRef, switchSessionTab]
  )
  const content = showLoadingState ? (
    <View style={styles.emptyState}>
      <ActivityIndicator size="small" color={colors.textSecondary} />
    </View>
  ) : showEmptyState ? (
    <View style={styles.emptyState}>
      <Text style={styles.emptyText}>No tabs in this session</Text>
      {createError ? <Text style={styles.createError}>{createError}</Text> : null}
      <View style={styles.emptyActions}>
        <Pressable
          style={[
            styles.createButton,
            (createTabBusy || connState !== 'connected') && styles.createButtonDisabled
          ]}
          disabled={createTabBusy || connState !== 'connected'}
          onPress={() => {
            setCreateError('')
            setShowCreateTabDrawer(true)
          }}
        >
          <Text style={styles.createButtonText}>
            {createTabBusy ? 'Creating...' : 'Create Tab'}
          </Text>
        </Pressable>
      </View>
    </View>
  ) : activeMarkdownTab ? (
    <View style={styles.markdownFrame}>
      <MarkdownReader
        documentId={`${worktreeId}\0${activeMarkdownTab.id}`}
        hostId={hostId}
        doc={markdownDocs.get(activeMarkdownTab.id)}
        onRefresh={() => void readMarkdownTab(activeMarkdownTab)}
        onChange={(content) => updateMarkdownLocalContent(activeMarkdownTab.id, content)}
        onSave={() => void saveMarkdownTab(activeMarkdownTab)}
        onCopy={() => void copyMarkdownLocalContent(activeMarkdownTab.id)}
        onCopyPath={() => void copyMarkdownLocalContent(activeMarkdownTab.id, 'path')}
        onDiscard={() => discardMarkdownLocalContent(activeMarkdownTab)}
        keyboardLift={keyboardLift}
      />
      {toastMessage && (
        <Animated.View pointerEvents="none" style={[styles.toast, toastAnimatedStyle]}>
          <Text style={styles.toastText}>{toastMessage}</Text>
        </Animated.View>
      )}
    </View>
  ) : activeFileTab ? (
    <View style={styles.markdownFrame}>
      <FileReader
        documentId={JSON.stringify([hostId, executionHost, worktreeId, activeFileTab.id])}
        client={client}
        doc={fileDocs.get(activeFileTab.id)}
        title={activeFileTab.title || 'File'}
        relativePath={activeFileTab.relativePath}
        language={activeFileTab.language}
        diffCommentActions={
          activeFileTab.diffSource === 'staged' || activeFileTab.diffSource === 'unstaged'
            ? {
                comments: diffComments,
                sendingCommentIds: sendingDiffCommentIds,
                busy: diffCommentBusy,
                onAdd: addDiffCommentForFile,
                onDelete: deleteDiffCommentForFile,
                onCopyAll: copyDiffCommentsToClipboard,
                onSendAll: sendDiffCommentsToAgent
              }
            : undefined
        }
      />
      {toastMessage && (
        <Animated.View pointerEvents="none" style={[styles.toast, toastAnimatedStyle]}>
          <Text style={styles.toastText}>{toastMessage}</Text>
        </Animated.View>
      )}
    </View>
  ) : activeBrowserTab ? (
    <View style={styles.browserFrame}>
      {/* Why: pane owns imperative frame refs; don't render a stale frame while the old stream effect cleans up. */}
      {activeBrowserTab.clientHost ? (
        <MobileBrowserClientHostNotice
          clientHost={activeBrowserTab.clientHost}
          url={activeBrowserTab.url}
        />
      ) : (
        <MobileBrowserPane
          key={activeBrowserTab.browserPageId ?? activeBrowserTab.id}
          client={client}
          worktreeId={worktreeId}
          tab={activeBrowserTab}
          screencastSupported={browserScreencastSupported}
          loadControlsSupported={browserLoadControlsSupported}
          keyboardLift={keyboardLift}
          bottomInset={insets.bottom}
          onToast={showToast}
        />
      )}
      {toastMessage && (
        <Animated.View pointerEvents="none" style={[styles.toast, toastAnimatedStyle]}>
          <Text style={styles.toastText}>{toastMessage}</Text>
        </Animated.View>
      )}
    </View>
  ) : activePendingTerminalTab ? (
    <View style={styles.emptyState}>
      {!isPendingTerminalRecoveryParked && (
        <ActivityIndicator size="small" color={colors.textSecondary} />
      )}
      <Text style={styles.emptyText}>
        {isPendingTerminalRecoveryParked
          ? 'Terminal is taking longer than expected'
          : activePendingTerminalTab.title || 'Loading terminal'}
      </Text>
      {isPendingTerminalRecoveryParked && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Retry loading terminal"
          style={({ pressed }) => [styles.createButton, pressed && styles.newTerminalButtonPressed]}
          onPress={() => void retryPendingTerminalRecovery()}
        >
          <Text style={styles.createButtonText}>Retry</Text>
        </Pressable>
      )}
    </View>
  ) : (
    <View style={styles.terminalFrame}>
      {terminals
        .filter((terminal) => mountedTerminals.includes(terminal.handle))
        .map((terminal) => (
          <TerminalPaneView
            key={terminal.handle}
            handle={terminal.handle}
            active={terminal.handle === activeHandle}
            keyboardLift={terminal.handle === activeHandle ? activeTerminalKeyboardLift : 0}
            terminalTheme={terminal.terminalTheme}
            terminalHostSettings={terminalHostSettings}
            terminalFontStyle={terminalFontStyle}
            textScale={terminalTextScale}
            onTextScaleChange={(scale) => {
              // Why: pinch-to-zoom reports a new preset; persist it so the size sticks across panes and launches.
              setTerminalTextScale(scale)
              void saveTerminalTextScale(scale)
            }}
            onRef={setTerminalWebViewRef}
            onWebReady={handleTerminalWebReady}
            onCellBoxChange={notifyTerminalCellBoxChange}
            onSelectionMode={handleSelectionMode}
            onSelectionCopy={handleSelectionCopy}
            onSelectionEvicted={handleSelectionEvicted}
            onClipboardWrite={handleClipboardWrite}
            onModesChanged={handleModesChanged}
            onKeyboardAvoidanceMetrics={handleKeyboardAvoidanceMetrics}
            onHaptic={handleHaptic}
            onTerminalInput={handleTerminalInput}
            onTerminalQueryReply={handleTerminalQueryReply}
            onTerminalTap={handleTerminalTap}
            onFileTap={handleFileTap}
            onOpenUrl={handleTerminalOpenUrl}
          />
        ))}
      <MobileNativeChatOverlay
        controller={nativeChatController}
        onOpenFile={handleNativeChatFileTap}
        images={nativeChatImages}
        clipboard={nativeChatClipboard}
        onPasteImage={() =>
          void nativeChatImages.attachImage({ readBase64: readChatClipboardImage })
        }
        structuredComposer={nativeChatStructuredComposer}
        onMicPress={dictationEnabled ? handleDictationToggle : undefined}
        micActive={dictation.isStarting || dictation.isRecording}
        micStarting={dictation.isStarting}
        micProcessing={dictation.isProcessing}
        dictationMode={dictationMode}
        onMicPressIn={handleDictationPressIn}
        onMicPressOut={handleDictationPressOut}
        inputLockReason={nativeChatOverlayInputLockReason}
        sendErrorMessage={nativeChatSendError.message}
        onClearSendError={nativeChatSendError.clear}
        sendSurfaceId={controller.nativeChatScopeKey ?? ''}
        sessionId={chatSessionId}
        {...(activeTab?.type === 'agent-session' && chatSessionId ? { fork: chatFork } : {})}
        {...(hostCommands ? { hostCommands } : {})}
        composerAccessory={
          freshStart || chatMcp || usageLimitContinuation ? (
            <>
              {freshStart}
              {chatMcp}
              {usageLimitContinuation ? (
                <MobileChatUsageLimitActions
                  action={usageLimitContinuation}
                  accountsHostId={canOpenChatAccounts ? hostId : null}
                  locked={nativeChatOverlayInputLockReason !== null}
                />
              ) : null}
            </>
          ) : undefined
        }
        getSendCompletionGeneration={controller.getSendCompletionGeneration}
        keyboardInset={keyboardLift}
        onConsultError={nativeChatSendError.show}
        onOpenPeerSession={openPeerSession}
      />
      {toastMessage && (
        <Animated.View pointerEvents="none" style={[styles.toast, toastAnimatedStyle]}>
          <Text style={styles.toastText}>{toastMessage}</Text>
        </Animated.View>
      )}
    </View>
  )
  return (
    <View
      // Why: one frame under every branch; react-native-web observes onLayout only on a View that mounts with it.
      style={styles.contentFrame}
      onLayout={(e) => {
        const { width, height } = e.nativeEvent.layout
        notifyTerminalFrame({ width, height })
      }}
    >
      {content}
    </View>
  )
}
