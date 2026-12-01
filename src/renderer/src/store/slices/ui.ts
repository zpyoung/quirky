import type { StateCreator } from 'zustand'
import type { AppState } from '../types'
import type { UISlice as UpstreamUISlice } from './ui/ui-slice-contract'
import { createUiAgentActions } from './ui/ui-slice-agent-actions'
import { createUiTaskActions } from './ui/ui-slice-task-actions'
import { createUiViewActions } from './ui/ui-slice-view-actions'
import { createUiSettingsActions } from './ui/ui-slice-settings-actions'
import { createUiModalActions } from './ui/ui-slice-modal-actions'
import { createUiFeatureActions } from './ui/ui-slice-feature-actions'
import { createUiTourActions } from './ui/ui-slice-tour-actions'
import { createUiTrustActions } from './ui/ui-slice-trust-actions'
import { createUiPreferenceActions } from './ui/ui-slice-preference-actions'
import { createUiSurfaceActions } from './ui/ui-slice-surface-actions'
import { createUiPersistenceActions } from './ui/ui-slice-persistence-actions'
import { createUiHydrationActions } from './ui/ui-slice-hydration-actions'
import { createUiUpdateActions } from './ui/ui-slice-update-actions'
import { createUiLedgerPageActions } from './ui/ui-slice-ledger-page-actions'
import { createUiIssuesPageActions } from './ui/ui-slice-issues-page-actions'
import type { UISliceIssuesPage } from './ui/ui-slice-contract-issues-page'
import { createIssuesSlice, type IssuesSlice } from './issues'
import {
  createWorkspaceActivityWindowSlice,
  type WorkspaceActivityWindowSlice
} from './fork-workspace-activity-window/workspace-activity-window-state'
import {
  createWorkspaceReviewFiltersSlice,
  type WorkspaceReviewFiltersSlice
} from './fork-workspace-review-filters/workspace-review-filters-state'

export type {
  AgentSendPopoverTargetMode,
  NewWorkspaceDraft,
  OpenAgentSendPopoverTargetModeArgs,
  PendingSidebarRowReveal,
  PendingSidebarWorktreeReveal,
  TaskPageData
} from './ui/ui-slice-contract'
export type UISlice = UpstreamUISlice &
  UISliceIssuesPage &
  IssuesSlice &
  WorkspaceActivityWindowSlice &
  WorkspaceReviewFiltersSlice

const createUiBaseSlice: StateCreator<AppState, [], [], UISlice> = (set, get) =>
  ({
    ...createUiAgentActions(set, get),
    ...createUiTaskActions(set, get),
    ...createUiViewActions(set, get),
    ...createUiSettingsActions(set, get),
    ...createUiModalActions(set, get),
    ...createUiFeatureActions(set, get),
    ...createUiTourActions(set, get),
    ...createUiTrustActions(set, get),
    ...createUiPreferenceActions(set, get),
    ...createUiSurfaceActions(set, get),
    ...createUiPersistenceActions(set, get),
    ...createUiHydrationActions(set, get),
    ...createUiUpdateActions(set, get),
    ...createUiLedgerPageActions(set),
    ...createWorkspaceActivityWindowSlice(set),
    ...createWorkspaceReviewFiltersSlice(set)
  }) as UISlice

// Why: the issues slice is composed here because hand-built test stores always include the UI slice.
export const createUISlice: StateCreator<AppState, [], [], UISlice> = (set, get, api) => ({
  ...createUiBaseSlice(set, get, api),
  ...createUiIssuesPageActions(set),
  ...createIssuesSlice(set, get, api)
})
