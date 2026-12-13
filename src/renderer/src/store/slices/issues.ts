import type { StateCreator } from 'zustand'
import type {
  IssueDetail,
  IssueLabel,
  IssueRecord,
  IssueSavedView,
  IssueSavedViewFilter,
  IssueSummary
} from '../../../../shared/issues/issue-types'
import type {
  IssueUpdateInput,
  IssuesChangedPayload
} from '../../../../shared/rpc-contract/issues-params'
import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import {
  issuesComment,
  issuesConflictCurrent,
  issuesGet,
  issuesLabelsList,
  issuesList,
  issuesSummary,
  issuesUpdate,
  issuesViewsDelete,
  issuesViewsList,
  issuesViewsSave,
  probeIssuesHostMode,
  type IssueTarget
} from '@/runtime/runtime-issues-client'
import { translate } from '@/i18n/i18n'

export type IssuesMainView = 'issues' | 'triage' | 'decisions' | 'automation'
export type IssuesViewMode = 'list' | 'board'
export type IssueFieldPatch = Pick<
  IssueUpdateInput,
  'title' | 'description' | 'kind' | 'priority' | 'labels' | 'location' | 'status' | 'cancelReason'
>
export type IssuesConflict = { issueId: string; patch: IssueFieldPatch; theirs: IssueRecord }
export type IssueUpdateOutcome =
  | { kind: 'saved'; issue: IssueRecord }
  | { kind: 'conflict' }
  | { kind: 'error'; message: string }

export type IssuesTargetState = {
  key: string
  environmentId: string | undefined
  target: IssueTarget
  issues: IssueRecord[]
  revision: number
  projectKeys: string[]
  summary: IssueSummary | null
  labels: IssueLabel[]
  savedViews: IssueSavedView[]
  loading: boolean
  loaded: boolean
  error: string | null
  readOnly: boolean
  selectedIssueId: string | null
  detail: IssueDetail | null
  conflict: IssuesConflict | null
  filters: IssueSavedViewFilter
  viewId: string
  mainView: IssuesMainView
  viewMode: IssuesViewMode
}

export type IssuesViewPreferences = Partial<
  Pick<IssuesTargetState, 'filters' | 'viewId' | 'mainView' | 'viewMode'>
>

export type IssuesRequest = { targetKey: string | null }
/** `location` is a `path` or `path:line` the new issue starts with, when opened from a file. */
export type IssueQuickCreateRequest = IssuesRequest & { location?: string }

export type IssuesSlice = {
  issuesTargets: Record<string, IssuesTargetState>
  /** The target whose triage count the nav and right-sidebar badges show. */
  issuesBadgeTargetKey: string | null
  setIssuesBadgeTargetKey: (key: string | null) => void
  issueQuickCreateRequest: IssueQuickCreateRequest | null
  issueStartWorkRequest: (IssuesRequest & { issueId: string }) | null
  requestIssueQuickCreate: (targetKey?: string, location?: string) => void
  dismissIssueQuickCreate: () => void
  requestIssueStartWork: (issueId: string, targetKey?: string) => void
  dismissIssueStartWork: () => void
  /** Keeps `target` loaded and live-refreshed until the returned release runs. */
  retainIssuesTarget: (
    target: IssueTarget,
    environmentId: string | undefined,
    scope: 'summary' | 'full'
  ) => { key: string; release: () => void }
  refreshIssuesTarget: (key: string) => Promise<void>
  applyIssuesChanged: (environmentId: string | null, payload: IssuesChangedPayload) => void
  selectIssue: (key: string, issueId: string | null) => void
  setIssuesViewPreferences: (key: string, preferences: IssuesViewPreferences) => void
  updateIssueFields: (
    key: string,
    issue: IssueRecord,
    patch: IssueFieldPatch,
    options?: { ifRevision?: number }
  ) => Promise<IssueUpdateOutcome>
  keepYourIssueEdit: (key: string) => Promise<IssueUpdateOutcome>
  takeTheirIssueEdit: (key: string) => void
  commentOnIssue: (key: string, issueId: string, body: string) => Promise<void>
  saveIssuesView: (key: string, name: string, filter: IssueSavedViewFilter) => Promise<void>
  deleteIssuesView: (key: string, viewId: string) => Promise<void>
}

type RefreshCoordinator = { promise: Promise<void> | null; trailing: boolean }
type Retention = { summary: number; full: number }

const refreshCoordinators = new Map<string, RefreshCoordinator>()
const retentions = new Map<string, Retention>()
let stopLocalEvents: (() => void) | null = null

export function issuesTargetKey(environmentId: string | undefined, target: IssueTarget): string {
  return JSON.stringify([
    environmentId ?? null,
    target.workspace ?? null,
    target.project ?? null,
    target.group ?? null
  ])
}

export function issuesClientTarget(environmentId: string | undefined): RuntimeClientTarget {
  return environmentId ? { kind: 'environment', environmentId } : { kind: 'local' }
}

/** Triage plus stale issues across the target's projects, for the nav and panel badges. */
export function issuesTriageCount(state: IssuesTargetState | undefined): number {
  return state?.summary?.perProject.reduce((total, project) => total + project.triageCount, 0) ?? 0
}

/** Open workflow approvals and proposed revisions; zero for a host that predates workflows. */
export function issuesWorkflowPendingCount(state: IssuesTargetState | undefined): number {
  return (
    state?.summary?.perProject.reduce(
      (total, project) => total + (project.workflowPendingCount ?? 0),
      0
    ) ?? 0
  )
}

function compactTarget(target: IssueTarget): IssueTarget {
  return {
    ...(target.workspace ? { workspace: target.workspace } : {}),
    ...(target.project ? { project: target.project } : {}),
    ...(target.group ? { group: target.group } : {})
  }
}

function createTargetState(
  key: string,
  environmentId: string | undefined,
  target: IssueTarget
): IssuesTargetState {
  return {
    key,
    environmentId,
    target,
    issues: [],
    revision: 0,
    projectKeys: [],
    summary: null,
    labels: [],
    savedViews: [],
    loading: false,
    loaded: false,
    error: null,
    readOnly: false,
    selectedIssueId: null,
    detail: null,
    conflict: null,
    filters: {},
    viewId: 'active',
    mainView: 'issues',
    viewMode: 'list'
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : translate('issues.errors.unavailable', 'Issues unavailable')
}

function replaceIssue(issues: IssueRecord[], next: IssueRecord): IssueRecord[] {
  return issues.map((issue) => (issue.uid === next.uid ? next : issue))
}

function stateTouchesKeys(state: IssuesTargetState, projectKeys: string[]): boolean {
  const known = new Set([
    ...state.projectKeys,
    ...(state.summary?.perProject.map((project) => project.projectKey) ?? [])
  ])
  return known.size === 0 || projectKeys.some((projectKey) => known.has(projectKey))
}

export const createIssuesSlice: StateCreator<IssuesSlice, [], [], IssuesSlice> = (set, get) => {
  const patchTarget = (key: string, patch: Partial<IssuesTargetState>): void => {
    set((state) => {
      const current = state.issuesTargets[key]
      return current
        ? { issuesTargets: { ...state.issuesTargets, [key]: { ...current, ...patch } } }
        : {}
    })
  }

  const fetchTargetOnce = async (key: string): Promise<void> => {
    const initial = get().issuesTargets[key]
    if (!initial) {
      return
    }
    const retention = retentions.get(key)
    const full = !retention || retention.full > 0
    const client = issuesClientTarget(initial.environmentId)
    const { target } = initial
    patchTarget(key, { loading: !initial.loaded })
    try {
      const mode = await probeIssuesHostMode(client)
      const summaryPromise = issuesSummary(client, { target })
      const [summary, list, labels, savedViews] = full
        ? await Promise.all([
            summaryPromise,
            issuesList(client, { target, limit: 2000 }),
            issuesLabelsList(client, { target }),
            issuesViewsList(client, { target })
          ])
        : [await summaryPromise, null, null, null]
      const selectedId = get().issuesTargets[key]?.selectedIssueId ?? null
      let detail: IssueDetail | null = null
      if (full && selectedId) {
        detail = await issuesGet(client, { id: selectedId, target }).catch(() => null)
      }
      const current = get().issuesTargets[key]
      if (!current) {
        return
      }
      patchTarget(key, {
        readOnly: mode === 'legacy-ledger',
        summary,
        loading: false,
        loaded: current.loaded || list !== null,
        error: null,
        ...(list
          ? { issues: list.issues, revision: list.revision, projectKeys: list.projectKeys }
          : {}),
        ...(labels ? { labels } : {}),
        ...(savedViews ? { savedViews } : {}),
        ...(full && current.selectedIssueId === selectedId
          ? { detail: detail && detail.issue.id === selectedId ? detail : null }
          : {})
      })
    } catch (error) {
      patchTarget(key, { loading: false, error: errorMessage(error) })
    }
  }

  const refreshTarget = (key: string): Promise<void> => {
    let coordinator = refreshCoordinators.get(key)
    if (!coordinator) {
      coordinator = { promise: null, trailing: false }
      refreshCoordinators.set(key, coordinator)
    }
    if (coordinator.promise) {
      coordinator.trailing = true
      return coordinator.promise
    }
    const active = coordinator
    active.promise = (async () => {
      try {
        do {
          active.trailing = false
          await fetchTargetOnce(key)
        } while (active.trailing)
      } finally {
        active.promise = null
      }
    })()
    return active.promise
  }

  const startLocalEvents = (): void => {
    if (!stopLocalEvents) {
      stopLocalEvents = window.api.issues.onChanged((payload) =>
        get().applyIssuesChanged(null, payload)
      )
    }
  }

  const stopLocalEventsWhenIdle = (): void => {
    const retained = [...retentions.values()].some((entry) => entry.summary + entry.full > 0)
    if (!retained) {
      stopLocalEvents?.()
      stopLocalEvents = null
    }
  }

  const applyUpdatedIssue = (key: string, issue: IssueRecord): void => {
    const current = get().issuesTargets[key]
    if (!current) {
      return
    }
    patchTarget(key, {
      issues: replaceIssue(current.issues, issue),
      detail:
        current.detail && current.detail.issue.uid === issue.uid
          ? { ...current.detail, issue }
          : current.detail
    })
  }

  const loadSelectedDetail = async (key: string, issueId: string): Promise<void> => {
    const current = get().issuesTargets[key]
    if (!current) {
      return
    }
    try {
      const detail = await issuesGet(issuesClientTarget(current.environmentId), {
        id: issueId,
        target: current.target
      })
      if (get().issuesTargets[key]?.selectedIssueId === issueId) {
        patchTarget(key, { detail })
      }
    } catch {
      // the next list refresh retries the detail
    }
  }

  const submitUpdate = async (
    key: string,
    issue: IssueRecord,
    patch: IssueFieldPatch,
    ifRevision: number | undefined
  ): Promise<IssueUpdateOutcome> => {
    const current = get().issuesTargets[key]
    if (!current) {
      return { kind: 'error', message: translate('issues.errors.viewClosed', 'Issues view closed') }
    }
    try {
      const result = await issuesUpdate(issuesClientTarget(current.environmentId), {
        id: issue.id,
        target: current.target,
        ...patch,
        ...(ifRevision === undefined ? {} : { ifRevision })
      })
      applyUpdatedIssue(key, result.issue)
      patchTarget(key, { conflict: null })
      return { kind: 'saved', issue: result.issue }
    } catch (error) {
      const theirs = issuesConflictCurrent(error)
      if (theirs) {
        patchTarget(key, { conflict: { issueId: issue.id, patch, theirs } })
        return { kind: 'conflict' }
      }
      return { kind: 'error', message: errorMessage(error) }
    }
  }

  return {
    issuesTargets: {},
    issuesBadgeTargetKey: null,
    setIssuesBadgeTargetKey: (key) => set({ issuesBadgeTargetKey: key }),
    issueQuickCreateRequest: null,
    issueStartWorkRequest: null,
    requestIssueQuickCreate: (targetKey, location) =>
      set({
        issueQuickCreateRequest: { targetKey: targetKey ?? null, ...(location ? { location } : {}) }
      }),
    dismissIssueQuickCreate: () => set({ issueQuickCreateRequest: null }),
    requestIssueStartWork: (issueId, targetKey) =>
      set({ issueStartWorkRequest: { issueId, targetKey: targetKey ?? null } }),
    dismissIssueStartWork: () => set({ issueStartWorkRequest: null }),
    retainIssuesTarget: (requestedTarget, environmentId, scope) => {
      const target = compactTarget(requestedTarget)
      const key = issuesTargetKey(environmentId, target)
      const retention = retentions.get(key) ?? { summary: 0, full: 0 }
      retention[scope] += 1
      retentions.set(key, retention)
      startLocalEvents()
      const needsLoad = !get().issuesTargets[key]
      if (needsLoad) {
        set((state) => ({
          issuesTargets: {
            ...state.issuesTargets,
            [key]: createTargetState(key, environmentId, target)
          }
        }))
      }
      const current = get().issuesTargets[key]
      if (needsLoad || scope === 'full' || !current?.loaded) {
        void refreshTarget(key)
      }
      let released = false
      return {
        key,
        release: () => {
          if (released) {
            return
          }
          released = true
          const entry = retentions.get(key)
          if (entry) {
            entry[scope] = Math.max(0, entry[scope] - 1)
          }
          stopLocalEventsWhenIdle()
        }
      }
    },
    refreshIssuesTarget: refreshTarget,
    applyIssuesChanged: (environmentId, payload) => {
      for (const [key, retention] of retentions) {
        const state = get().issuesTargets[key]
        if (
          !state ||
          retention.summary + retention.full === 0 ||
          (state.environmentId ?? null) !== environmentId ||
          !stateTouchesKeys(state, payload.projectKeys)
        ) {
          continue
        }
        void refreshTarget(key)
      }
    },
    selectIssue: (key, issueId) => {
      const current = get().issuesTargets[key]
      if (!current || current.selectedIssueId === issueId) {
        return
      }
      patchTarget(key, { selectedIssueId: issueId, detail: null, conflict: null })
      if (issueId) {
        void loadSelectedDetail(key, issueId)
      }
    },
    setIssuesViewPreferences: (key, preferences) => patchTarget(key, preferences),
    updateIssueFields: (key, issue, patch, options) =>
      submitUpdate(key, issue, patch, options?.ifRevision),
    keepYourIssueEdit: async (key) => {
      const conflict = get().issuesTargets[key]?.conflict
      const issue = conflict
        ? get().issuesTargets[key]?.issues.find((candidate) => candidate.id === conflict.issueId)
        : undefined
      if (!conflict || !issue) {
        return {
          kind: 'error',
          message: translate('issues.errors.nothingToResolve', 'Nothing to resolve')
        }
      }
      return submitUpdate(key, issue, conflict.patch, conflict.theirs.revision)
    },
    takeTheirIssueEdit: (key) => {
      const conflict = get().issuesTargets[key]?.conflict
      if (!conflict) {
        return
      }
      applyUpdatedIssue(key, conflict.theirs)
      patchTarget(key, { conflict: null })
    },
    commentOnIssue: async (key, issueId, body) => {
      const current = get().issuesTargets[key]
      if (!current) {
        return
      }
      await issuesComment(issuesClientTarget(current.environmentId), {
        id: issueId,
        target: current.target,
        body
      })
      await refreshTarget(key)
    },
    saveIssuesView: async (key, name, filter) => {
      const current = get().issuesTargets[key]
      if (!current) {
        return
      }
      await issuesViewsSave(issuesClientTarget(current.environmentId), {
        target: current.target,
        name,
        filter
      })
      await refreshTarget(key)
    },
    deleteIssuesView: async (key, viewId) => {
      const current = get().issuesTargets[key]
      if (!current) {
        return
      }
      await issuesViewsDelete(issuesClientTarget(current.environmentId), { id: viewId })
      await refreshTarget(key)
    }
  }
}

export function resetIssuesSliceCoordinationForTests(): void {
  refreshCoordinators.clear()
  retentions.clear()
  stopLocalEvents?.()
  stopLocalEvents = null
}
