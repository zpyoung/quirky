import { loadMobileResumeMetadata } from './mobile-agent-history-resume-metadata'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, Text, TextInput, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { ChevronLeft, RefreshCw } from 'lucide-react-native'
import { colors } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'
import { useWorkspaceClient } from '../transport/use-workspace-client'
import { useWorkspaceRouteHandoff } from '../navigation/workspace-route-handoff'
import { worktreeCatalogRead } from '../worktree/worktree-catalog-operations'
import { getWorktreeLabel } from '../session/worktree-label'
import {
  buildMobileAiVaultResumeLaunch,
  createMobileAiVaultResumeMutationRegistry,
  readMobileAiVaultResumeHost,
  readMobileRuntimeTerminalWindowsShell,
  resolveMobileAiVaultResumePlatform,
  resumeAiVaultSessionInTerminal
} from '../session/ai-vault-resume-launch'
import { prepareMobileAiVaultSessionResume } from '../session/ai-vault-resume-preparation'
import { createMobileStructuredAgentSession } from '../session/mobile-structured-agent-session-launch'
import {
  structuredAgentSessionPaneKey,
  structuredAgentSessionTabId
} from '../../../src/shared/structured-agent-session-projection'
import { isAgentSessionHandleProvider } from '../../../src/shared/agent-session-provider-handle'
import {
  PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_RESUME_SUBFOLDER_CWD_RUNTIME_CAPABILITY,
  STRUCTURED_AGENT_SESSION_REVEAL_RUNTIME_CAPABILITY
} from '../../../src/shared/structured-agent-session-surface-capabilities'
import { triggerError, triggerSuccess } from '../platform/haptics'
import {
  AI_VAULT_AGENTS,
  type AiVaultAgent,
  type AiVaultScope,
  type AiVaultSession,
  type AiVaultSort
} from '../../../src/shared/ai-vault-types'
import type { Worktree } from '../worktree/workspace-list-types'
import { useMobileAgentHistoryState } from './use-mobile-agent-history-state'
import { buildMobileAgentHistorySections } from './agent-history-sections'
import { shouldShowMobileCurrentWorktreeBadge } from './agent-history-current-worktree-badge'
import { MobileAgentSessionHistoryList } from './MobileAgentSessionHistoryList'
import { resolveMobileAiVaultSessionResumeTarget } from './agent-history-resume-target'
import { buildMobileAgentHistoryResumeActionState } from './agent-history-session-card'
import { styles } from './agent-history-styles'
import { useNow } from '../hooks/use-now'
import { useMobileResumeOperationOwnership } from './use-mobile-resume-operation-ownership'
import { makePaneKey } from '../../../src/shared/stable-pane-id'
import { MobileHistoryActionSheets, HistoryHandoffRecovery } from './MobileHistoryActionSheets'
import type { MobileNewTabAgentOption } from '../session/mobile-new-tab-agent-options'
import { callAgentSession } from '../session/mobile-structured-agent-session-rpc'
import { MobileHistoryViewControls } from './MobileHistoryViewControls'
import type { RouterHref } from '../navigation/route-href'
import {
  historyActionAvailability,
  historyCliFork,
  launchHistoryHandoff,
  prepareHistoryHandoff,
  savedHistorySessionRef,
  type HistoryHandoff
} from './mobile-history-actions'

export type MobileAgentSessionHistoryPanelProps = {
  hostId: string
  worktreeId: string
  name?: string
}

const SCOPE_TABS: { scope: AiVaultScope; label: string }[] = [
  { scope: 'workspace', label: 'Workspace' },
  { scope: 'project', label: 'Project' },
  { scope: 'all', label: 'All' }
]

export function MobileAgentSessionHistoryPanel({
  hostId,
  worktreeId,
  name = ''
}: MobileAgentSessionHistoryPanelProps) {
  useMobileColorScheme()
  // Not `useRouter`: inside the shell's page this screen is one document standing in for one
  // screen, and the session it resumes into is a native route the shell has to push.
  const router = useWorkspaceRouteHandoff()
  const { client, state: connState } = useWorkspaceClient(hostId)
  const claimResumeOwnership = useMobileResumeOperationOwnership(
    hostId,
    worktreeId,
    client,
    connState
  )
  const [worktrees, setWorktrees] = useState<Worktree[]>([])
  const [worktreesLoaded, setWorktreesLoaded] = useState(false)
  const [query, setQuery] = useState('')
  const [agentFilter, setAgentFilter] = useState<readonly AiVaultAgent[] | null>(null)
  const [sort, setSort] = useState<AiVaultSort>('updated')
  const [actionSession, setActionSession] = useState<AiVaultSession | null>(null)
  const [handoff, setHandoff] = useState<HistoryHandoff | null>(null)
  const [handoffRecovery, setHandoffRecovery] = useState<{
    prompt: string
    href: RouterHref
  } | null>(null)
  const [resumingSessionId, setResumingSessionId] = useState<string | null>(null)
  const [resumeMessage, setResumeMessage] = useState<string | null>(null)
  const now = useNow(30_000)
  const resumeLaunchInFlightRef = useRef(false)
  const resumeMutationRegistryRef = useRef(
    createMobileAiVaultResumeMutationRegistry(createMobileAiVaultResumeMutationId)
  )
  const worktreeLabel = getWorktreeLabel(name, worktreeId)

  // Why: the worktree list seeds the host-local scopePaths derivation and the
  // active-worktree path for the "current worktree" badge.
  useEffect(() => {
    if (!client || connState !== 'connected') {
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const worktreeReply = await worktreeCatalogRead.request(client, { limit: 10000 })
        if (cancelled) {
          return
        }
        const catalog = worktreeCatalogRead.interpret(worktreeReply)
        if (catalog.accepted) {
          // Why `?? []`: the member is salvaged, so an envelope the host answers without rows leaves it
          // absent, and `use-mobile-agent-history-state.ts:61` calls `.find` on it unguarded.
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rows stay opaque in the reader because three screens project them differently; this panel reads only `path` off a row to seed `scopePaths`, and `matrix-aivault.history-screen-worktree.ps-1` records every partition of its own family rendering a list rather than a crash.
          setWorktrees((catalog.value.worktrees ?? []) as Worktree[])
        }
      } catch {
        // Why: worktree list is best-effort context; the session scan still runs
        // (without it, scoped tabs can't narrow and fall back to the full list).
      } finally {
        // Why: mark loaded even on failure so a scoped tab proceeds with an
        // unscoped fetch instead of holding a spinner forever.
        if (!cancelled) {
          setWorktreesLoaded(true)
        }
      }
    })()
    return () => {
      cancelled = true
    }
  }, [client, connState])

  const {
    scope,
    screenState,
    refreshing,
    hostStatusResult,
    activeWorktreePath,
    scopeFilterPaths,
    onSelectScope,
    onRefresh,
    retry
  } = useMobileAgentHistoryState({ hostId, worktreeId, worktrees, worktreesLoaded })

  const sessions = screenState.kind === 'ready' ? screenState.sessions : EMPTY_SESSIONS
  const issues = screenState.kind === 'ready' ? screenState.issues : EMPTY_ISSUES
  const sessionsById = useMemo(
    () => new Map(sessions.map((session) => [session.id, session])),
    [sessions]
  )
  const availableAgents = useMemo(() => {
    const present = new Set(sessions.map(({ agent }) => agent))
    return AI_VAULT_AGENTS.filter((agent) => present.has(agent) || agentFilter?.includes(agent))
  }, [agentFilter, sessions])
  const sections = useMemo(
    () =>
      buildMobileAgentHistorySections(sessions, {
        query,
        agents: agentFilter ?? undefined,
        sort,
        scope,
        scopeFilterPaths,
        activeWorktreePath,
        now
      }),
    [sessions, query, agentFilter, sort, scope, scopeFilterPaths, activeWorktreePath, now]
  )

  const resumeHost = useMemo(
    () => readMobileAiVaultResumeHost(hostStatusResult),
    [hostStatusResult]
  )
  const canResumeInChat =
    resumeHost.capabilities?.includes(
      STRUCTURED_AGENT_SESSION_RESUME_SUBFOLDER_CWD_RUNTIME_CAPABILITY
    ) === true
  const canContinueInChat = useCallback(
    (session: AiVaultSession) =>
      isAgentSessionHandleProvider(session.agent) ||
      (session.agent === 'pi' &&
        resumeHost.capabilities?.includes(PI_STRUCTURED_DIALOGS_RUNTIME_CAPABILITY) === true),
    [resumeHost.capabilities]
  )
  const hostTerminalWindowsShell = useMemo(
    () => readMobileRuntimeTerminalWindowsShell(hostStatusResult),
    [hostStatusResult]
  )

  const resumeActionStateBySessionId = useMemo(
    () => buildMobileAgentHistoryResumeActionState(sessions, resumingSessionId),
    [resumingSessionId, sessions]
  )
  const openWorkspace = useCallback(
    (targetId: string, paneKey?: string) => {
      router.push(historySessionHref(hostId, targetId, paneKey))
    },
    [hostId, router]
  )

  const onLaunchHandoff = async (
    selection: HistoryHandoff,
    agent: MobileNewTabAgentOption,
    prompt: string
  ) => {
    if (!client || resumeLaunchInFlightRef.current) {
      return
    }
    const { session, worktreeId: targetId } = selection
    resumeLaunchInFlightRef.current = true
    setResumingSessionId(session.id)
    setHandoffRecovery(null)
    setResumeMessage(null)
    try {
      const { paneKey, message, unsentPrompt } = await launchHistoryHandoff(
        client,
        resumeHost.capabilities,
        selection,
        agent,
        prompt
      )
      if (message) {
        setResumeMessage(message)
        setHandoffRecovery({
          prompt: unsentPrompt ?? '',
          href: historySessionHref(hostId, targetId, paneKey)
        })
        return
      }
      triggerSuccess()
      openWorkspace(targetId, paneKey)
    } catch (error) {
      triggerError()
      setResumeMessage(
        error instanceof Error ? error.message : 'Could not hand off the saved session.'
      )
    } finally {
      resumeLaunchInFlightRef.current = false
      setResumingSessionId(null)
    }
  }

  const onResumeSession = useCallback(
    async (
      session: AiVaultSession,
      surface: 'terminal' | 'chat' | 'fork' | 'handoff' = 'terminal'
    ): Promise<void> => {
      if (resumeLaunchInFlightRef.current) {
        return
      }
      if (!client || connState !== 'connected') {
        setResumeMessage('Waiting for host...')
        triggerError()
        return
      }
      if (!session.sessionId) {
        setResumeMessage('This session is missing a resume id.')
        triggerError()
        return
      }

      const assertCurrentOwner = claimResumeOwnership()
      resumeLaunchInFlightRef.current = true
      setResumingSessionId(session.id)
      setResumeMessage(null)
      setHandoffRecovery(null)
      try {
        if (session.structuredSession && surface === 'terminal') {
          if (
            session.executionHostId !== 'local' ||
            !resumeHost.capabilities?.includes(STRUCTURED_AGENT_SESSION_REVEAL_RUNTIME_CAPABILITY)
          ) {
            throw new Error('Update Quirky on the recording host to open this saved chat.')
          }
          const { sessionId, workspaceId } = session.structuredSession
          const revealed = await callAgentSession<{
            ok: boolean
            sessionId?: string
            workspaceId?: string
          }>(client, 'agentSession.reveal', { sessionId })
          assertCurrentOwner()
          if (
            revealed?.ok !== true ||
            revealed.sessionId !== sessionId ||
            revealed.workspaceId !== workspaceId
          ) {
            throw new Error('This saved chat is no longer in the recorded workspace.')
          }
          openWorkspace(
            workspaceId,
            structuredAgentSessionPaneKey(structuredAgentSessionTabId(sessionId), sessionId)
          )
          return
        }
        const exactHistoryAction = surface === 'handoff' || surface === 'fork'
        if (exactHistoryAction) {
          const available = historyActionAvailability(session, resumeHost.capabilities)
          if (
            surface === 'fork'
              ? !available.fork || !available.supported
              : !available.eligible || !available.handoffSupported
          ) {
            throw new Error('This action is unavailable on the recording host.')
          }
        }
        const {
          repos,
          folderWorkspaces,
          projectGroups,
          settings,
          worktrees: freshWorktrees
        } = await loadMobileResumeMetadata(client)
        assertCurrentOwner()
        const target = resolveMobileAiVaultSessionResumeTarget({
          session,
          activeWorktreeId: worktreeId,
          // Why: resolve against live worktrees so a workspace deleted or
          // archived since panel mount can't be picked; the mount-time list is
          // only a fallback when the fresh fetch fails.
          worktrees: freshWorktrees ?? worktrees,
          repos,
          folderWorkspaces,
          projectGroups
        })
        if (exactHistoryAction && (target.status !== 'ready' || target.targetStatus !== 'local')) {
          throw new Error('Open a workspace on the conversation’s recording host.')
        }
        if (target.status !== 'ready') {
          setResumeMessage(target.message)
          triggerError()
          return
        }
        if (surface === 'fork') {
          const response = await historyCliFork.request(
            client,
            {
              worktree: `id:${target.worktreeId}`,
              sourceChatFork: { history: savedHistorySessionRef(session) },
              clientMutationId: resumeMutationRegistryRef.current.claim(`fork:${session.id}`),
              activate: true,
              navigation: 'caller'
            },
            { timeoutMs: 90_000 }
          )
          const { tab } = historyCliFork.interpret(response)
          resumeMutationRegistryRef.current.releaseOnSuccess(`fork:${session.id}`)
          assertCurrentOwner()
          openWorkspace(target.worktreeId, makePaneKey(tab.parentTabId, tab.leafId))
          return
        }
        if (surface === 'handoff') {
          setHandoff(
            await prepareHistoryHandoff(
              client,
              resumeHost.capabilities,
              session,
              target.worktreeId,
              assertCurrentOwner
            )
          )
          return
        }
        if (surface === 'chat') {
          if (
            !canResumeInChat ||
            session.executionHostId !== 'local' ||
            target.targetStatus !== 'local' ||
            !canContinueInChat(session)
          ) {
            throw new Error(
              'Open a workspace on the conversation’s recording host to continue in Chat.'
            )
          }
          const prepared = await prepareMobileAiVaultSessionResume(client, session)
          assertCurrentOwner()
          const result = await createMobileStructuredAgentSession(
            client,
            target.worktreeId,
            session.agent,
            {
              source: { providerSessionId: prepared.sessionId },
              assertCurrent: assertCurrentOwner
            }
          )
          if (result.kind === 'unsupported') {
            throw new Error('This workspace cannot continue this conversation in Chat.')
          }
          if (result.kind !== 'created') {
            throw new Error(result.message)
          }
          assertCurrentOwner()
          const paneKey = structuredAgentSessionPaneKey(
            structuredAgentSessionTabId(result.sessionId),
            result.sessionId
          )
          triggerSuccess()
          openWorkspace(target.worktreeId, paneKey)
          return
        }

        const platform = resolveMobileAiVaultResumePlatform(
          target.targetStatus,
          resumeHost.platform,
          target.workspacePath,
          target.terminalPlatform
        )
        if (!platform) {
          setResumeMessage('Unable to determine host platform.')
          triggerError()
          return
        }

        const preparedSession = await prepareMobileAiVaultSessionResume(client, session)
        assertCurrentOwner()
        const launch = buildMobileAiVaultResumeLaunch({
          session: preparedSession,
          hostPlatform: platform,
          hostTerminalWindowsShell,
          settings
        })
        await resumeAiVaultSessionInTerminal(
          client,
          target.worktreeId,
          {
            ...launch,
            hostCapabilities: resumeHost.capabilities,
            clientMutationId: resumeMutationRegistryRef.current.claim(session.id)
          },
          assertCurrentOwner
        )
        resumeMutationRegistryRef.current.releaseOnSuccess(session.id)
        triggerSuccess()
        // The host accepted the resume; a cutover now only stops navigation.
        try {
          assertCurrentOwner()
        } catch {
          return
        }
        setResumeMessage('Agent session queued.')
        openWorkspace(target.worktreeId)
      } catch (err) {
        triggerError()
        setResumeMessage(err instanceof Error ? err.message : 'Failed to resume session.')
      } finally {
        resumeLaunchInFlightRef.current = false
        setResumingSessionId(null)
      }
    },
    [
      client,
      connState,
      canResumeInChat,
      canContinueInChat,
      resumeHost,
      hostTerminalWindowsShell,
      openWorkspace,
      worktreeId,
      worktrees,
      claimResumeOwnership
    ]
  )

  return (
    <View style={styles.container}>
      <SafeAreaView style={styles.header} edges={['top']}>
        <View style={styles.topBar}>
          <Pressable
            style={({ pressed }) => [styles.backButton, pressed && styles.backButtonPressed]}
            onPress={() => router.back()}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel="Back"
          >
            <ChevronLeft size={22} color={colors.textSecondary} strokeWidth={2.2} />
          </Pressable>
          <View style={styles.titleBlock}>
            <Text style={styles.title} numberOfLines={1}>
              Agent Session History
            </Text>
            <Text style={styles.meta} numberOfLines={1}>
              {worktreeLabel}
            </Text>
          </View>
          <Pressable
            style={({ pressed }) => [styles.refreshButton, pressed && styles.refreshButtonPressed]}
            onPress={() => void onRefresh()}
            hitSlop={8}
            accessibilityLabel="Refresh agent sessions"
          >
            <RefreshCw size={18} color={colors.textSecondary} strokeWidth={2.1} />
          </Pressable>
        </View>
      </SafeAreaView>

      {screenState.kind === 'loading' ? (
        <View style={styles.state}>
          <ActivityIndicator size="small" color={colors.textSecondary} />
        </View>
      ) : screenState.kind === 'unsupported' ? (
        <View style={styles.state}>
          <Text style={styles.stateTitle}>Agent Session History Unavailable</Text>
          <Text style={styles.stateText}>
            Update Quirky on this host to browse agent session history.
          </Text>
        </View>
      ) : screenState.kind === 'error' ? (
        <View style={styles.state}>
          <Text style={styles.stateTitle}>Unable to Load</Text>
          <Text style={styles.stateText}>{screenState.message}</Text>
          {retry ? (
            <Pressable style={styles.retryButton} onPress={retry}>
              <Text style={styles.retryText}>Retry</Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
        <>
          <View style={styles.scopeTabs}>
            {SCOPE_TABS.map((tab) => {
              const active = scope === tab.scope
              return (
                <Pressable
                  key={tab.scope}
                  style={[styles.scopeTab, active && styles.scopeTabActive]}
                  onPress={() => onSelectScope(tab.scope)}
                >
                  <Text style={[styles.scopeTabText, active && styles.scopeTabTextActive]}>
                    {tab.label}
                  </Text>
                </Pressable>
              )
            })}
          </View>
          <View style={styles.searchRow}>
            <TextInput
              style={styles.searchInput}
              value={query}
              onChangeText={setQuery}
              placeholder="Search sessions, repo:, path:"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
            />
          </View>
          {issues.length > 0 ? (
            <View style={styles.noticeBanner}>
              <Text style={styles.noticeText}>
                {issues.length} {issues.length === 1 ? 'transcript' : 'transcripts'} skipped
              </Text>
            </View>
          ) : null}
          {resumeMessage ? (
            <View style={styles.resumeBanner}>
              <Text style={styles.resumeBannerText}>{resumeMessage}</Text>
              {handoffRecovery ? (
                <HistoryHandoffRecovery
                  {...handoffRecovery}
                  open={() => router.push(handoffRecovery.href)}
                />
              ) : null}
            </View>
          ) : null}
          {sections.length === 0 ? (
            <View style={styles.state}>
              <Text style={styles.stateTitle}>No agent sessions</Text>
              <Text style={styles.stateText}>
                {query || agentFilter
                  ? 'No sessions match your filters.'
                  : 'No past agent sessions in this scope.'}
              </Text>
            </View>
          ) : (
            <MobileAgentSessionHistoryList
              sections={sections}
              sessionsById={sessionsById}
              refreshing={refreshing}
              showCurrentWorktreeBadges={shouldShowMobileCurrentWorktreeBadge(scope)}
              resumeActionStateBySessionId={resumeActionStateBySessionId}
              onResume={onResumeSession}
              onResumeInChat={canResumeInChat ? onResumeSession : undefined}
              canContinueInChat={canContinueInChat}
              onOpenActions={setActionSession}
              onRefresh={() => void onRefresh()}
            />
          )}
          <SafeAreaView style={styles.historyControls} edges={['bottom']}>
            <MobileHistoryViewControls
              availableAgents={availableAgents}
              agents={agentFilter}
              sort={sort}
              onAgents={setAgentFilter}
              onSort={setSort}
            />
          </SafeAreaView>
        </>
      )}
      <MobileHistoryActionSheets
        session={actionSession}
        capabilities={resumeHost.capabilities}
        onAction={(session, action) => void onResumeSession(session, action)}
        onCloseActions={() => setActionSession(null)}
        handoff={handoff}
        onCloseHandoff={() => setHandoff(null)}
        onLaunchHandoff={(selection, agent, prompt) =>
          void onLaunchHandoff(selection, agent, prompt)
        }
      />
    </View>
  )
}

function historySessionHref(hostId: string, worktreeId: string, paneKey?: string): RouterHref {
  return {
    pathname: '/h/[hostId]/session/[worktreeId]',
    params: { hostId, worktreeId, ...(paneKey ? { paneKey } : {}) }
  }
}

const EMPTY_SESSIONS: AiVaultSession[] = []
const EMPTY_ISSUES: { agent: AiVaultSession['agent']; path: string; message: string }[] = []

function createMobileAiVaultResumeMutationId(sessionId: string): string {
  const sessionPart = sessionId.replace(/[^a-zA-Z0-9_.:-]/g, '_').slice(0, 64) || 'session'
  const randomPart = Math.random().toString(36).slice(2, 10)
  return `ai-vault-resume:${sessionPart}:${Date.now().toString(36)}:${randomPart}`
}
