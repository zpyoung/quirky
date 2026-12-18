import type React from 'react'
import {
  CalendarClock,
  GitBranch,
  GitCommitHorizontal,
  MonitorSmartphone,
  Moon,
  SquareTerminal
} from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { WorkspaceViewOptionKey } from '../../../../shared/workspace-view/workspace-view-options'
import type { WorkspaceViewFilters } from '../../../../shared/workspace-view/workspace-row-filters'
import type { WorkspaceViewEditor } from './workspace-views/use-workspace-view-editor'
import { FilterToggleRow } from './FilterToggleRow'

export type WorkspaceFilterOptionKey = Extract<
  WorkspaceViewOptionKey,
  | 'hideSleepingWorkspaces'
  | 'alwaysShowDefaultBranchWorkspace'
  | 'hideDefaultBranchWorkspace'
  | 'hideAutomationGeneratedWorkspaces'
  | 'hideCliCreatedWorkspaces'
  | 'hideWorkspacesFromOtherDevices'
  | 'hideDetachedHeadWorkspaces'
>

type FilterRow = {
  icon: React.ReactNode
  label: () => string
  ariaLabel?: () => string
  indented?: boolean
  checked: (filters: WorkspaceViewFilters) => boolean
  /** The filter change this row makes; the view editor decides where it lands. */
  patch: (next: boolean) => Partial<WorkspaceViewFilters>
}

function filterRows(): Record<WorkspaceFilterOptionKey, FilterRow> {
  return {
    hideSleepingWorkspaces: {
      icon: <Moon className="size-3.5" />,
      label: () =>
        translate(
          'auto.components.sidebar.SidebarWorkspaceFilterSection.ed1611b65b',
          'Hide sleeping'
        ),
      checked: (filters) => filters.hideSleepingWorkspaces,
      patch: (hide) => ({ hideSleepingWorkspaces: hide })
    },
    alwaysShowDefaultBranchWorkspace: {
      icon: <GitBranch className="size-3.5" />,
      label: () =>
        translate(
          'auto.components.sidebar.SidebarWorkspaceFilterSection.keepDefaultBranch',
          'Except default branch'
        ),
      ariaLabel: () =>
        translate(
          'auto.components.sidebar.SidebarWorkspaceFilterSection.keepDefaultBranchAria',
          'Keep the default branch visible while hiding sleeping workspaces'
        ),
      indented: true,
      checked: (filters) => filters.alwaysShowDefaultBranchWorkspace !== false,
      patch: (next) => ({ alwaysShowDefaultBranchWorkspace: next })
    },
    hideDefaultBranchWorkspace: {
      icon: <GitBranch className="size-3.5" />,
      label: () =>
        translate(
          'auto.components.sidebar.SidebarWorkspaceFilterSection.c3fa13dc2e',
          'Hide default branch'
        ),
      checked: (filters) => filters.hideDefaultBranchWorkspace,
      patch: (next) => ({ hideDefaultBranchWorkspace: next })
    },
    hideAutomationGeneratedWorkspaces: {
      icon: <CalendarClock className="size-3.5" />,
      label: () =>
        translate(
          'auto.components.sidebar.SidebarWorkspaceFilterSection.automationCreated',
          'Hide automation-created'
        ),
      checked: (filters) => filters.hideAutomationGeneratedWorkspaces,
      patch: (next) => ({ hideAutomationGeneratedWorkspaces: next })
    },
    hideCliCreatedWorkspaces: {
      icon: <SquareTerminal className="size-3.5" />,
      label: () =>
        translate(
          'auto.components.sidebar.SidebarWorkspaceFilterSection.cliCreated',
          'Hide CLI-created'
        ),
      checked: (filters) => filters.hideCliCreatedWorkspaces,
      patch: (next) => ({ hideCliCreatedWorkspaces: next })
    },
    hideWorkspacesFromOtherDevices: {
      icon: <MonitorSmartphone className="size-3.5" />,
      label: () =>
        translate(
          'auto.components.sidebar.SidebarWorkspaceFilterSection.otherClients',
          'Hide other-client workspaces'
        ),
      ariaLabel: () =>
        translate(
          'auto.components.sidebar.SidebarWorkspaceFilterSection.otherClientsAria',
          'Hide workspaces created from other Quirky clients on shared remote servers'
        ),
      checked: (filters) => filters.hideWorkspacesFromOtherDevices,
      patch: (next) => ({ hideWorkspacesFromOtherDevices: next })
    },
    hideDetachedHeadWorkspaces: {
      icon: <GitCommitHorizontal className="size-3.5" />,
      label: () =>
        translate(
          'auto.components.sidebar.SidebarWorkspaceFilterSection.detachedHead',
          'Hide detached HEAD'
        ),
      checked: (filters) => filters.hideDetachedHeadWorkspaces,
      patch: (next) => ({ hideDetachedHeadWorkspaces: next })
    }
  }
}

export function WorkspaceFilterOptionRow({
  optionKey,
  editor
}: {
  optionKey: WorkspaceFilterOptionKey
  editor: WorkspaceViewEditor
}): React.JSX.Element {
  const row = filterRows()[optionKey]
  return (
    <FilterToggleRow
      icon={row.icon}
      label={row.label()}
      ariaLabel={row.ariaLabel?.()}
      indented={row.indented}
      checked={row.checked(editor.filters)}
      onChange={(next) => editor.patchFilters(row.patch(next))}
    />
  )
}
