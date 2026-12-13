import type { StateCreator } from 'zustand'
import type {
  WorkflowEvent,
  WorkflowHostSettings,
  WorkflowRunSummary,
  WorkflowSummary
} from '../../../../shared/issues/workflows/workflow-run-types'
import type { IssuesChangedPayload } from '../../../../shared/rpc-contract/issues-params'
import {
  issueWorkflowsList,
  issueWorkflowsRunsList,
  issueWorkflowsSupported
} from '@/runtime/runtime-issue-workflows-client'
import type { IssueTarget } from '@/runtime/runtime-issues-client'
import { translate } from '@/i18n/i18n'
import { issuesClientTarget, issuesTargetKey } from './issues'

/** Where the Automation area of the Issues page is looking; kept here so the pieces can open each other. */
export type IssueWorkflowsRoute =
  | { kind: 'list' }
  | { kind: 'editor'; workflow: string | null; initialYaml?: string }
  | { kind: 'run'; runId: string }
  | { kind: 'review'; workflow: string }
  | { kind: 'archived'; workflow: string }

export type IssueWorkflowsTargetState = {
  key: string
  environmentId: string | undefined
  target: IssueTarget
  /** Null until the first capability probe settles; false means nothing was fetched from this host. */
  supported: boolean | null
  workflows: WorkflowSummary[]
  archived: WorkflowSummary[]
  settings: WorkflowHostSettings | null
  runs: WorkflowRunSummary[]
  recent: WorkflowEvent[]
  loading: boolean
  loaded: boolean
  error: string | null
}

export type IssueWorkflowsSlice = {
  issueWorkflowsTargets: Record<string, IssueWorkflowsTargetState>
  issueWorkflowsRoutes: Record<string, IssueWorkflowsRoute>
  setIssueWorkflowsRoute: (key: string, route: IssueWorkflowsRoute) => void
  /** Keeps `target` loaded and refetched on every issues change until the returned release runs. */
  retainIssueWorkflowsTarget: (
    target: IssueTarget,
    environmentId: string | undefined
  ) => { key: string; release: () => void }
  refreshIssueWorkflowsTarget: (key: string) => Promise<void>
  /**
   * Runs after the issues slice applies a change: the engine writes through the issue store, so
   * every run and workflow change arrives as an issues change.
   */
  applyIssueWorkflowsChanged: (environmentId: string | null, payload: IssuesChangedPayload) => void
}

type RefreshCoordinator = { promise: Promise<void> | null; trailing: boolean }

const refreshCoordinators = new Map<string, RefreshCoordinator>()
const retentions = new Map<string, number>()

function createTargetState(
  key: string,
  environmentId: string | undefined,
  target: IssueTarget
): IssueWorkflowsTargetState {
  return {
    key,
    environmentId,
    target,
    supported: null,
    workflows: [],
    archived: [],
    settings: null,
    runs: [],
    recent: [],
    loading: false,
    loaded: false,
    error: null
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : translate('issues.workflows.errors.unavailable', 'Workflows unavailable')
}

function touchesTarget(target: IssueTarget, projectKeys: string[]): boolean {
  return !target.project || projectKeys.includes(target.project)
}

export const createIssueWorkflowsSlice: StateCreator<
  IssueWorkflowsSlice,
  [],
  [],
  IssueWorkflowsSlice
> = (set, get) => {
  const patchTarget = (key: string, patch: Partial<IssueWorkflowsTargetState>): void => {
    set((state) => {
      const current = state.issueWorkflowsTargets[key]
      return current
        ? {
            issueWorkflowsTargets: {
              ...state.issueWorkflowsTargets,
              [key]: { ...current, ...patch }
            }
          }
        : {}
    })
  }

  const fetchTargetOnce = async (key: string): Promise<void> => {
    const initial = get().issueWorkflowsTargets[key]
    if (!initial) {
      return
    }
    const client = issuesClientTarget(initial.environmentId)
    const { target } = initial
    patchTarget(key, { loading: !initial.loaded })
    try {
      if (!(await issueWorkflowsSupported(client))) {
        patchTarget(key, { supported: false, loading: false, loaded: true, error: null })
        return
      }
      patchTarget(key, { supported: true })
      const [active, archived, runs] = await Promise.all([
        issueWorkflowsList(client, { target }),
        issueWorkflowsList(client, { target, archived: true }),
        issueWorkflowsRunsList(client, { target })
      ])
      patchTarget(key, {
        supported: true,
        workflows: active.workflows,
        settings: active.settings,
        archived: archived.workflows,
        runs: runs.runs,
        recent: runs.recent,
        loading: false,
        loaded: true,
        error: null
      })
    } catch (error) {
      patchTarget(key, { loading: false, loaded: true, error: errorMessage(error) })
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

  return {
    issueWorkflowsTargets: {},
    issueWorkflowsRoutes: {},
    setIssueWorkflowsRoute: (key, route) =>
      set((state) => ({ issueWorkflowsRoutes: { ...state.issueWorkflowsRoutes, [key]: route } })),
    retainIssueWorkflowsTarget: (target, environmentId) => {
      const key = issuesTargetKey(environmentId, target)
      const holdersBefore = retentions.get(key) ?? 0
      retentions.set(key, holdersBefore + 1)
      if (!get().issueWorkflowsTargets[key]) {
        set((state) => ({
          issueWorkflowsTargets: {
            ...state.issueWorkflowsTargets,
            [key]: createTargetState(key, environmentId, target)
          }
        }))
      }
      if (holdersBefore === 0) {
        void refreshTarget(key)
      }
      let released = false
      return {
        key,
        release: () => {
          if (!released) {
            released = true
            retentions.set(key, Math.max(0, (retentions.get(key) ?? 0) - 1))
          }
        }
      }
    },
    refreshIssueWorkflowsTarget: refreshTarget,
    applyIssueWorkflowsChanged: (environmentId, payload) => {
      for (const [key, holders] of retentions) {
        const state = get().issueWorkflowsTargets[key]
        if (
          holders === 0 ||
          !state ||
          (state.environmentId ?? null) !== environmentId ||
          !touchesTarget(state.target, payload.projectKeys)
        ) {
          continue
        }
        void refreshTarget(key)
      }
    }
  }
}

export function resetIssueWorkflowsSliceCoordinationForTests(): void {
  refreshCoordinators.clear()
  retentions.clear()
}
