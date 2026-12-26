import type { DestructiveSpec, PublicMethodSpec } from './public-method-spec'
import { publicSpecForMethod } from './public-methods'

/**
 * How an RPC method relates to the public CLI/API surface. Every method the runtime registers is
 * classified, so a new method cannot ship without deciding whether agents may reach it.
 */
export type MethodClass =
  | { kind: 'public'; spec: PublicMethodSpec }
  | { kind: 'internal'; reason: string }
  | { kind: 'legacy-cli'; family: string; destructive?: DestructiveSpec }
  | { kind: 'unstable'; destructive?: DestructiveSpec }

function legacy(family: string): MethodClass {
  return { kind: 'legacy-cli', family }
}

/** A legacy method that deletes or overwrites data; only a call that opts into the public contract is gated. */
function legacyDestructive(family: string, category: DestructiveSpec['category']): MethodClass {
  return { kind: 'legacy-cli', family, destructive: { category } }
}

function internal(reason: string): MethodClass {
  return { kind: 'internal', reason }
}

const UNSTABLE: MethodClass = { kind: 'unstable' }

function destructive(category: DestructiveSpec['category']): MethodClass {
  return { kind: 'unstable', destructive: { category } }
}

const DESKTOP_VIEW_SYNC = 'desktop and mobile view synchronization'
const CHAT_STREAM = 'desktop and mobile chat view subscription'
const TRACE_PRODUCER = 'trajectory events from a session’s own processes'
const KNOWLEDGE_REVIEW = 'a person’s review of what a project has learned'
const UI_PREFERENCE_SYNC = 'renderer UI preference sync'

/** Exact names win over namespace defaults. Public specs are never listed here. */
export const METHOD_CLASSIFICATION: Readonly<Record<string, MethodClass>> = {
  'status.get': legacy('status'),

  'ui.get': internal(UI_PREFERENCE_SYNC),
  'ui.set': internal(UI_PREFERENCE_SYNC),
  'ui.setCollapsed': internal(UI_PREFERENCE_SYNC),
  'ui.recordFeatureInteraction': internal('feature usage telemetry from the renderer'),
  'ui.getJiraQuickFilters': internal(UI_PREFERENCE_SYNC),
  'ui.setJiraQuickFilters': internal(UI_PREFERENCE_SYNC),
  'ui.getJiraSavedFilters': internal(UI_PREFERENCE_SYNC),
  'ui.mutateJiraSavedFilters': internal(UI_PREFERENCE_SYNC),

  'git.discard': destructive('file-overwrite-delete'),
  'git.bulkDiscard': destructive('file-overwrite-delete'),
  'git.folderScmMutate': destructive('file-overwrite-delete'),
  'git.graphCommitAction': destructive('file-overwrite-delete'),
  'git.push': destructive('file-overwrite-delete'),
  'git.scmMutate': destructive('file-overwrite-delete'),
  'git.switchLocalBranch': destructive('file-overwrite-delete'),
  'git.updatePausedOperation': destructive('file-overwrite-delete'),

  'agentSession.rewind': destructive('chat-discard-rewind'),
  // It ends the old chat's agent, and only a person may decide that its approach is over.
  'agentSession.freshStart': destructive('chat-discard-rewind'),
  'agentSession.turnRevert': destructive('file-overwrite-delete'),
  'agentSession.turnUndo': destructive('file-overwrite-delete'),
  'agentSession.respondToApproval': destructive('permission-answers'),
  'agentSession.respondToQuestion': destructive('permission-answers'),
  // An answer the agent acts on, a confirmed decision change, and (as a hand-off answer) the end
  // of the read-only gate: none can be taken back once the agent has them.
  'agentSession.view.reply': destructive('permission-answers'),
  'agentSession.workflow.act': destructive('permission-answers'),
  'agentSession.workflow.exit': destructive('permission-answers'),
  'agentSession.knowledge': internal(KNOWLEDGE_REVIEW),
  'agentSession.knowledgeChange': internal(KNOWLEDGE_REVIEW),
  'agentSession.subscribe': internal(CHAT_STREAM),
  'agentSession.subscribeAvailability': internal(CHAT_STREAM),
  'agentSession.subscribeStatus': internal(CHAT_STREAM),
  'agentSession.subscribeSubagentTranscript': internal(CHAT_STREAM),
  'agentSession.subscribeTurnCompletions': internal(CHAT_STREAM),
  'agentSession.unsubscribe': internal(CHAT_STREAM),

  'session.tabs.subscribe': internal(DESKTOP_VIEW_SYNC),
  'session.tabs.subscribeAll': internal(DESKTOP_VIEW_SYNC),
  'session.tabs.unsubscribe': internal(DESKTOP_VIEW_SYNC),
  'session.tabs.unsubscribeAll': internal(DESKTOP_VIEW_SYNC),

  'files.writeIfUnchanged': legacyDestructive('file', 'file-overwrite-delete'),
  'files.writeBase64': legacyDestructive('file', 'file-overwrite-delete'),
  'files.writeBase64Chunk': legacyDestructive('file', 'file-overwrite-delete'),
  'files.commitUpload': legacyDestructive('file', 'file-overwrite-delete'),
  'files.rename': legacyDestructive('file', 'file-overwrite-delete'),
  'files.copy': legacyDestructive('file', 'file-overwrite-delete'),
  'files.undoCreate': internal('guarded undo of a file explorer create'),
  'files.saveBytesBegin': internal('staging for guarded editor binary saves'),
  'files.saveBytesCommit': internal('atomic binary editor save with a disk precondition'),
  'files.uploadBegin': internal('private staging for mobile file uploads'),
  'files.uploadCommit': internal('private staging for mobile file uploads'),

  'traceObservation.erase': legacyDestructive('observe', 'file-overwrite-delete'),
  'traceObservation.open': internal(TRACE_PRODUCER),
  'traceObservation.ingest': internal(TRACE_PRODUCER),
  'workspaceCleanup.runNow': legacyDestructive('workspace', 'workspace-delete'),
  'worktree.rm': legacyDestructive('worktree', 'workspace-delete'),
  'worktree.forceDeleteBranch': legacyDestructive('worktree', 'workspace-delete'),
  'repo.rm': legacyDestructive('repo', 'workspace-delete'),

  'automation.delete': legacyDestructive('automations', 'workspace-delete'),
  'orchestration.reset': legacyDestructive('orchestration', 'workspace-delete'),
  'orchestration.approvalAnswer': legacyDestructive('orchestration', 'permission-answers'),
  'skills.delete': legacyDestructive('skills', 'file-overwrite-delete'),
  'mcpServers.remove': legacyDestructive('mcp', 'workspace-delete'),
  'projectHostSetup.delete': legacyDestructive('project', 'workspace-delete'),

  'accounts.removeClaude': legacyDestructive('account', 'workspace-delete'),
  'accounts.removeCodex': legacyDestructive('account', 'workspace-delete'),
  'accounts.removeData': legacyDestructive('account', 'workspace-delete'),
  'accounts.antigravityRemove': legacyDestructive('account', 'workspace-delete'),
  'accounts.minimaxClearApiKey': legacyDestructive('account', 'workspace-delete'),
  'accounts.minimaxClearSessionCookie': legacyDestructive('account', 'workspace-delete'),
  'accounts.zcodePlanClearApiKey': legacyDestructive('account', 'workspace-delete'),
  'speech.openAiKey.clear': legacyDestructive('speech', 'workspace-delete'),

  'browser.profileDelete': legacyDestructive('browser', 'workspace-delete'),
  'browser.profileClearCookies': legacyDestructive('browser', 'workspace-delete'),
  'browser.profileClearDefaultCookies': legacyDestructive('browser', 'workspace-delete'),
  'browser.profileClearGoogleCookies': legacyDestructive('browser', 'workspace-delete'),
  'linear.commentDelete': legacyDestructive('linear', 'workspace-delete'),

  'terminal.stop': legacyDestructive('terminal', 'workspace-delete'),
  'terminal.stopExact': legacyDestructive('terminal', 'workspace-delete'),
  'terminal.close': legacyDestructive('terminal', 'workspace-delete'),
  'terminal.closeAll': legacyDestructive('terminal', 'workspace-delete'),
  'terminal.closeTab': legacyDestructive('terminal', 'workspace-delete'),

  'folderWorkspace.list': legacy('agent'),
  'folderWorkspace.update': legacy('reference'),
  'folderWorkspace.delete': destructive('workspace-delete'),
  'projectGroup.delete': destructive('workspace-delete'),
  'github.project.deleteIssueCommentBySlug': destructive('workspace-delete'),

  'hostedReview.show': legacy('review'),
  'hostedReview.checks': legacy('review'),
  'hostedReview.failures': legacy('review'),
  'hostedReview.merge': legacy('review'),

  'ssh.getState': legacy('host'),
  'ssh.listTargetSummaries': legacy('host'),

  'plugins.list': UNSTABLE,
  'plugins.setEnabled': UNSTABLE,

  'desktop.openWindowInBackground': internal('background desktop open requested by quirky open'),
  'network.browserTunnel': internal('browser network tunnel between the host and a client'),
  'network.portForward': internal("paired desktop forwards of this host's loopback ports"),

  'notifications.registerPush': internal('mobile push registration'),
  'notifications.unregisterPush': internal('mobile push registration'),
  'notifications.testPush': internal('mobile push registration'),
  'notifications.subscribe': internal('desktop and mobile notification stream'),
  'notifications.unsubscribe': internal('desktop and mobile notification stream'),
  'notifications.getMissedSince': internal('desktop and mobile notification stream')
}

/**
 * Longest prefix wins, and each prefix ends where a method name segment ends. There is no bare
 * `ui.` entry, because new `ui.*` methods are classified by exact name or by a public spec.
 */
export const NAMESPACE_DEFAULTS: Readonly<Record<string, MethodClass>> = {
  // Namespaces a hand-written CLI family already wraps.
  'accounts.': legacy('account'),
  'agent.': legacy('agent'),
  'agentTeams.': legacy('claude-teams'),
  'aiVault.': legacy('search'),
  'ask.': legacy('ask'),
  'automation.': legacy('automations'),
  'avatarAgent.': legacy('avatar'),
  'browser.': legacy('browser'),
  'client.': legacy('client'),
  'clipboard.': legacy('clipboard'),
  'computer.': legacy('computer'),
  'diagnostics.': legacy('diagnostics'),
  'emulator.': legacy('emulator'),
  'files.': legacy('file'),
  'heimdall:': legacy('heimdall'),
  'host.': legacy('host'),
  'jira.': legacy('jira'),
  'ledger.': legacy('ledger'),
  'linear.': legacy('linear'),
  'loops:': legacy('loop'),
  'managedServer.': legacy('environment'),
  'mcpServers.': legacy('mcp'),
  'orchestration.': legacy('orchestration'),
  'project.': legacy('project'),
  'projectHostSetup.': legacy('project'),
  'reference.': legacy('reference'),
  'repo.': legacy('repo'),
  'runtime.automaticWork.': legacy('serve'),
  'skills.': legacy('skills'),
  'speech.': legacy('speech'),
  'terminal.': legacy('terminal'),
  'terminalDaemon.': legacy('terminal-daemon'),
  'traceObservation.': legacy('observe'),
  'trajectoryStore.': legacy('trajectory-store'),
  'workspaceCleanup.': legacy('workspace'),
  'workspaceView.': legacy('view'),
  'worktree.': legacy('worktree'),
  'worktreeTag.': legacy('worktree'),

  // Desktop and mobile plumbing an agent has no reason to call.
  'agentCliUpdate.': internal('desktop agent CLI maintenance'),
  'agentSessionAttachment.': internal('chat attachment upload for desktop and mobile clients'),
  'avatar.': internal('avatar state for the desktop, phone and quirky avatar commands'),
  'avatarInbox.': internal('avatar inbox mirroring between paired desktops'),
  'bots.': internal('the Bots section, bot settings and items for the desktop and phone'),
  'mercuryMigration.': internal(
    'moving Avatar and Bots to Mercury and back, for the desktop and phone'
  ),
  'mercuryProfiles.': internal('Avatar and Bot Mercury profile settings for the desktop and phone'),
  'mercurySpend.': internal('Mercury spending limits and totals for the desktop and phone'),
  'mercuryChanges.': internal('Mercury proposal and plan history for the desktop and phone'),
  'mercuryLearning.': internal(
    'Mercury profile memory and reviewed skills for the desktop and phone'
  ),
  'needsYou.': internal('the Needs you list for the desktop and phone'),
  'desktopBrowserBridge.': internal('desktop browser bridge handshake'),
  'layout.': internal('window layout stream and commands'),
  'mobileRelay.': internal('mobile relay projection'),
  'mobileWeb.': internal('phone web bundle delivery'),
  'nativeChat.': internal(CHAT_STREAM),
  'pairing.': internal('device pairing'),
  'plugins.': internal('plugin panel host'),

  'quirkyd.': internal('quirkyd migration and census'),
  'runtime.clientCapabilities.': internal('client capability negotiation'),
  'runtime.clientEvents.': internal('desktop and mobile client event stream'),
  'sidebarInputs.': internal('sidebar input feed'),
  'sidebarSession.': internal('sidebar input feed'),
  'unsavedText.': internal('unsaved editor text from open windows before a revert'),
  'updater.': internal('desktop app updater'),

  // Reachable only through `quirky rpc`.
  'agentSession.': UNSTABLE,
  'agentMention.': UNSTABLE,
  'folderWorkspace.': UNSTABLE,
  'git.': UNSTABLE,
  'github.': UNSTABLE,
  'gitlab.': UNSTABLE,
  'hostedReview.': UNSTABLE,
  'managedRuntime.': UNSTABLE,
  'markdown.': UNSTABLE,
  'preflight.': UNSTABLE,
  'projectGroup.': UNSTABLE,
  'session.tabs.': UNSTABLE,
  'settings.': UNSTABLE,
  'ssh.': UNSTABLE,
  'stats.': UNSTABLE,
  'workspacePorts.': UNSTABLE
}

const PREFIXES_LONGEST_FIRST = Object.keys(NAMESPACE_DEFAULTS).sort((a, b) => b.length - a.length)

/**
 * A public spec first, then the exact entry, then the longest namespace prefix. `undefined` means
 * the method is unclassified, which the coverage test reports as a failure.
 */
export function classifyMethod(name: string): MethodClass | undefined {
  const spec = publicSpecForMethod(name)
  if (spec) {
    return { kind: 'public', spec }
  }
  const exact = Object.hasOwn(METHOD_CLASSIFICATION, name) ? METHOD_CLASSIFICATION[name] : undefined
  if (exact) {
    return exact
  }
  const prefix = PREFIXES_LONGEST_FIRST.find((candidate) => name.startsWith(candidate))
  return prefix === undefined ? undefined : NAMESPACE_DEFAULTS[prefix]
}
