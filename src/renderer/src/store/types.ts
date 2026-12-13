import type { RepoSlice } from './repos/repo-state'
import type { SparsePresetsSlice } from './slices/sparse-presets'
import type { WorktreeSlice } from './slices/worktrees'
import type { TerminalSlice } from './terminals/terminal-state'
import type { TabsSlice } from './slices/tabs'
import type { UISlice } from './slices/ui'
import type { SettingsSlice } from './slices/settings'
import type { KeybindingsSlice } from './slices/keybindings'
import type { GitHubSlice } from './slices/github'
import type { HostedReviewSlice } from './slices/hosted-review'
import type { LinearSlice } from './slices/linear'
import type { PreflightSlice } from './slices/preflight'
import type { JiraSlice } from './slices/jira'
import type { EditorSlice } from './slices/editor'
import type { StatsSlice } from './slices/stats'
import type { MemorySlice } from './slices/memory'
import type { WorkspaceSpaceSlice } from './slices/workspace-space'
import type {
  ClaudeUsageSlice,
  CodexUsageSlice,
  MuseUsageSlice,
  OpenCodeUsageSlice
} from './slices/usage-provider-slices'
import type { BrowserSlice } from './slices/browser'
import type { RateLimitSlice } from './slices/rate-limits'
import type { SshSlice } from './slices/ssh'
import type { RuntimeEnvironmentSshSlice } from './slices/runtime-environment-ssh'
import type { WslHostsSlice } from './slices/wsl-hosts'
import type { AgentStatusSlice } from './slices/agent-status'
import type { PaneForegroundAgentSlice } from './slices/pane-foreground-agent'
import type { DiffCommentsSlice } from './slices/diffComments'
import type { DetectedAgentsSlice } from './slices/detected-agents'
import type { RuntimeDetectedAgentsSlice } from './slices/runtime-detected-agents'
import type { WorktreeNavHistorySlice } from './slices/worktree-nav-history'
import type { DictationSlice } from './slices/dictation'
import type { WorkspaceCleanupSlice } from './slices/workspace-cleanup'
import type { WorkspaceCleanupBrowseSlice } from './slices/workspace-cleanup-browse'
import type { RuntimeStatusSlice } from './slices/runtime-status'
import type { PullRequestGenerationSlice } from './slices/pull-request-generation'
import type { CommitMessageGenerationSlice } from './slices/commit-message-generation'
import type { PinnedTabCloseConfirmSlice } from './slices/pinned-tab-close-confirm'
import type { RecentlyClosedTabsSlice } from './slices/recently-closed-tabs'
import type { QuirkyProfilesSlice } from './slices/quirky-profiles'
import type { NewIssueDraftSlice } from './slices/new-issue-draft'
import type { TaskCreationDraftsSlice } from './slices/task-creation-drafts'
import type { RemoteServerUpdatesSlice } from './slices/remote-server-updates'
import type { TerminalQuickCommandHostsSlice } from './slices/terminal-quick-command-hosts'
import type { StructuredSessionLaunchDirectorySlice } from './slices/structured-session-launch-directories'
import type { StructuredChatSleptAtSlice } from './slices/structured-chat-slept-at'
import type { WorkspaceAttentionSlice } from './slices/workspace-attention/workspace-attention-contract'
import type { AsksSlice } from './slices/fork-ask-question-tool/asks'
import type { NeedsYouSlice } from './slices/needs-you/needs-you-slice'
import type { IssuesSlice } from './slices/issues'
import type { IssueWorkflowsSlice } from './slices/issue-workflows'
import type { LoopsSlice } from '../fork-loops/loops-slice'
import type { WorkstreamsSlice } from '../fork-workstreams/workstreams-slice'
import type { HeimdallFleetSlice } from './slices/fork-heimdall/fleet'

export type AppState = RepoSlice &
  SparsePresetsSlice &
  WorktreeSlice &
  TerminalSlice &
  TabsSlice &
  UISlice &
  SettingsSlice &
  KeybindingsSlice &
  GitHubSlice &
  HostedReviewSlice &
  LinearSlice &
  PreflightSlice &
  JiraSlice &
  EditorSlice &
  StatsSlice &
  MemorySlice &
  WorkspaceSpaceSlice &
  ClaudeUsageSlice &
  CodexUsageSlice &
  OpenCodeUsageSlice &
  MuseUsageSlice &
  BrowserSlice &
  RateLimitSlice &
  SshSlice &
  RuntimeEnvironmentSshSlice &
  WslHostsSlice &
  AgentStatusSlice &
  PaneForegroundAgentSlice &
  DiffCommentsSlice &
  DetectedAgentsSlice &
  RuntimeDetectedAgentsSlice &
  WorktreeNavHistorySlice &
  DictationSlice &
  WorkspaceCleanupSlice &
  WorkspaceCleanupBrowseSlice &
  RuntimeStatusSlice &
  PullRequestGenerationSlice &
  CommitMessageGenerationSlice &
  PinnedTabCloseConfirmSlice &
  RecentlyClosedTabsSlice &
  QuirkyProfilesSlice &
  NewIssueDraftSlice &
  TaskCreationDraftsSlice &
  RemoteServerUpdatesSlice &
  TerminalQuickCommandHostsSlice &
  StructuredSessionLaunchDirectorySlice &
  StructuredChatSleptAtSlice &
  WorkspaceAttentionSlice &
  IssuesSlice &
  IssueWorkflowsSlice &
  AsksSlice &
  NeedsYouSlice &
  LoopsSlice &
  WorkstreamsSlice &
  HeimdallFleetSlice
