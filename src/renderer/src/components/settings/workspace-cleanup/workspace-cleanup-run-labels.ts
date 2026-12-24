import { translate } from '@/i18n/i18n'
import type {
  WorkspaceCleanupKeepCause,
  WorkspaceCleanupRuleReason
} from '../../../../../shared/workspace-cleanup-evaluation'
import type { WorkspaceCleanupRunTrigger } from '../../../../../shared/workspace-cleanup-run'
import {
  formatWorkspaceCleanupKeepCause,
  formatWorkspaceCleanupRuleReason
} from '../../../../../shared/workspace-cleanup-verdict-labels'

export function formatCleanupRuleReasonBadge(reason: WorkspaceCleanupRuleReason): string {
  switch (reason) {
    case 'merged':
      return translate('components.settings.workspaceCleanup.reason.merged', 'Merged')
    case 'unchanged':
      return translate('components.settings.workspaceCleanup.reason.unchanged', 'Unchanged')
    case 'inactive':
      return translate('components.settings.workspaceCleanup.reason.inactive', 'Inactive')
    case 'automation-run':
      return translate(
        'components.settings.workspaceCleanup.reason.automationRun',
        'Automation run'
      )
    case 'orchestration-worker':
      return translate(
        'components.settings.workspaceCleanup.reason.orchestrationWorker',
        'Orchestration worker'
      )
  }
  return formatWorkspaceCleanupRuleReason(reason)
}

export function formatCleanupKeepCause(cause: WorkspaceCleanupKeepCause): string {
  switch (cause) {
    case 'pinned':
      return translate('components.settings.workspaceCleanup.keep.pinned', 'Pinned')
    case 'no-rule-matched':
      return translate('components.settings.workspaceCleanup.keep.noRuleMatched', 'No rule matched')
    case 'recently-active':
      return translate(
        'components.settings.workspaceCleanup.keep.recentlyActive',
        'Used in the last hour'
      )
    case 'active-workspace':
      return translate(
        'components.settings.workspaceCleanup.keep.activeWorkspace',
        'Open right now'
      )
    case 'agent-running':
      return translate('components.settings.workspaceCleanup.keep.agentRunning', 'Agent running')
    case 'workstream-member':
      return translate(
        'components.settings.workspaceCleanup.keep.workstreamMember',
        'In an open workstream'
      )
    case 'avatar-held':
      return translate('components.settings.workspaceCleanup.keep.avatarHeld', 'Held by the avatar')
    case 'open-pr':
      return translate(
        'components.settings.workspaceCleanup.keep.openPr',
        'Pull request still open'
      )
    case 'pr-state-unknown':
      return translate(
        'components.workspace.cleanup.prStateUnknown',
        "Pull request state couldn't be checked"
      )
    case 'terminal-running':
      return translate(
        'components.settings.workspaceCleanup.keep.terminalRunning',
        'Terminal running a process'
      )
    case 'terminal-unknown':
      return translate(
        'components.settings.workspaceCleanup.keep.terminalUnknown',
        'Terminal state unknown'
      )
    case 'unsaved-editor-changes':
      return translate(
        'components.settings.workspaceCleanup.keep.unsavedEditorChanges',
        'Unsaved editor changes'
      )
    case 'uncommitted-changes':
      return translate(
        'components.settings.workspaceCleanup.keep.uncommittedChanges',
        'Uncommitted changes'
      )
    case 'unpushed-commits':
      return translate(
        'components.settings.workspaceCleanup.keep.unpushedCommits',
        'Unpushed commits'
      )
    case 'ignored-files':
      return translate('components.settings.workspaceCleanup.keep.ignoredFiles', 'Ignored files')
    case 'git-unknown':
      return translate(
        'components.settings.workspaceCleanup.keep.gitUnknown',
        "Couldn't read Git status"
      )
    case 'archive-unavailable':
      return translate(
        'components.settings.workspaceCleanup.keep.archiveUnavailable',
        'Archive not available'
      )
    case 'archive-script':
      return translate(
        'components.settings.workspaceCleanup.keep.archiveScript',
        'Has an archive script'
      )
    case 'removing':
      return translate(
        'components.settings.workspaceCleanup.keep.removing',
        'Already being removed'
      )
    case 'folder-workspace-sibling':
      return translate(
        'components.settings.workspaceCleanup.keep.folderWorkspaceSibling',
        'Another repository in this workspace is still in use'
      )
    case 'waiting':
      return translate('components.settings.workspaceCleanup.keep.waiting', 'Waiting')
    case 'not-removable':
      return translate(
        'components.settings.workspaceCleanup.keep.notRemovable',
        'Main workspace or folder project'
      )
    case 'project-off':
      return translate(
        'components.settings.workspaceCleanup.keep.projectOff',
        'Cleanup off for this project'
      )
    case 'rules-off':
      return translate('components.settings.workspaceCleanup.keep.rulesOff', 'No rule on')
  }
  return formatWorkspaceCleanupKeepCause(cause)
}

export function formatCleanupRunTrigger(trigger: WorkspaceCleanupRunTrigger): string {
  switch (trigger) {
    case 'startup':
      return translate('components.settings.workspaceCleanup.trigger.startup', 'On startup')
    case 'hourly':
      return translate('components.settings.workspaceCleanup.trigger.hourly', 'Hourly')
    case 'settings':
      return translate(
        'components.settings.workspaceCleanup.trigger.settings',
        'After a rule change'
      )
    case 'run-now':
      return translate('components.settings.workspaceCleanup.trigger.runNow', 'Run rules now')
    case 'cli':
      return translate('components.settings.workspaceCleanup.trigger.cli', 'From the CLI')
  }
  return String(trigger)
}
