import { translate } from '@/i18n/i18n'
import { catalogEntry } from './settings-search-catalog'
import { switchRow } from './settings-row-schema'

export const ConfirmClosePinnedTabRow = switchRow({
  copy: () =>
    catalogEntry('auto.components.settings.GeneralPane.', {
      title: ['5cb5475664', 'Confirm before closing pinned tabs'],
      description: ['36b2a5dc6d', 'Show a confirmation dialog before a pinned tab is closed.'],
      extraKeywords: ['pinned', 'tab', 'confirm', 'close']
    }),
  read: (settings) => settings.confirmClosePinnedTab ?? true,
  write: (confirmClosePinnedTab) => ({ confirmClosePinnedTab })
})

export const SkipCloseTerminalWithRunningProcessConfirmRow = switchRow({
  copy: () =>
    catalogEntry('auto.components.settings.GeneralPane.', {
      title: ['confirm_running_terminal_close', 'Confirm before closing running terminals'],
      description: [
        'confirm_running_terminal_close_description',
        'Ask before stopping a running agent or command when closing a terminal.'
      ],
      extraKeywords: ['terminal', 'agent', 'command', 'confirm', 'close', 'OMP']
    }),
  read: (settings) => !settings.skipCloseTerminalWithRunningProcessConfirm,
  write: (ask) => ({ skipCloseTerminalWithRunningProcessConfirm: !ask })
})

export const SkipDeleteWorktreeConfirmRow = switchRow({
  copy: () =>
    catalogEntry('auto.components.settings.GeneralWorkspaceSettingsSection.', {
      title: ['9f380934cf', 'Ask Before Deleting Workspaces'],
      description: ['5734db82af', 'Show a confirmation dialog before deleting a workspace.'],
      extraKeywords: ['delete', 'worktree', 'confirm', 'dialog', 'skip', 'prompt']
    }),
  rowDescription: () =>
    translate(
      'auto.components.settings.GeneralWorkspaceSettingsSection.28bc3d085e',
      'Show a confirmation before deleting a workspace from the context menu. Failed deletes still surface a Force Delete fallback.'
    ),
  read: (settings) => !settings.skipDeleteWorktreeConfirm,
  write: (ask) => ({ skipDeleteWorktreeConfirm: !ask }),
  id: 'general-skip-delete-worktree-confirm'
})

export const SkipDeleteAutomationConfirmRow = switchRow({
  copy: () =>
    catalogEntry('auto.components.settings.GeneralWorkspaceSettingsSection.', {
      title: ['ea98373cd8', 'Ask Before Deleting Automations'],
      description: [
        'd2dd2ca2e3',
        'Show a confirmation dialog before deleting an automation and its run history.'
      ],
      extraKeywords: ['delete', 'automation', 'confirm', 'dialog', 'skip', 'prompt']
    }),
  rowDescription: () =>
    translate(
      'auto.components.settings.GeneralWorkspaceSettingsSection.824b98a0d9',
      'Show a confirmation before deleting automations and their run history.'
    ),
  read: (settings) => !settings.skipDeleteAutomationConfirm,
  write: (ask) => ({ skipDeleteAutomationConfirm: !ask }),
  id: 'general-skip-delete-automation-confirm'
})

export const EditorPreviewTabsEnabledRow = switchRow({
  copy: () =>
    catalogEntry('auto.components.settings.GeneralPane.', {
      title: ['editor_preview_tabs', 'Reuse a preview tab when browsing files'],
      description: [
        'editor_preview_tabs_description',
        'Single-clicking a file in the Explorer, or following a link in Markdown source, reuses one italic preview tab per group instead of opening a new one. Editing, double-clicking, or pinning keeps that tab open. Turn this off to give every file its own tab.'
      ],
      extraKeywords: ['preview', 'tab', 'editor', 'explorer', 'reuse', 'replace', 'italic']
    }),
  read: (settings) => settings.editorPreviewTabsEnabled ?? true,
  write: (editorPreviewTabsEnabled) => ({ editorPreviewTabsEnabled })
})
