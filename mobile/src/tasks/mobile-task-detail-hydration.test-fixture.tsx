import { useState } from 'react'
import { act } from 'react-test-renderer'
import { mountHookAsync } from '../test-support/mounted-react'
import { createFakeRpcClient, type SentRequest } from '../mobile-web-shell/bridge-host-test-fakes'
import type { RpcClient } from '../transport/rpc-client'
import type { RpcResponse } from '../transport/types'
import type { ActionableTaskItem, TaskItem } from './mobile-tasks-project-workspace-types'
import type { DetailPayload, GitLabWorkItem } from './mobile-tasks-provider-detail-types'
import { useMobileTasksItemDetailLoading } from './use-mobile-tasks-item-detail-loading'

export const GITLAB_DETAILS = {
  body: 'Merge request body',
  comments: [],
  item: { labels: ['performance'], mergeable: 'MERGEABLE' },
  assignees: ['reviewer'],
  headSha: 'a'.repeat(40),
  pipelineJobs: [{ id: 1, name: 'test', stage: 'test', status: 'success' }],
  reviewers: [{ username: 'reviewer' }],
  approvalState: { approvalsRequired: 1, approvalsLeft: 0 }
}

export const SUCCESS_CHECKS = {
  state: 'success',
  total: 1,
  passed: 1,
  failed: 0,
  pending: 0,
  neutral: 0
} as const

export function gitlabItem(
  source: Partial<GitLabWorkItem> = {}
): Extract<TaskItem, { provider: 'gitlab' }> {
  return {
    key: 'gitlab:repo:mr:12',
    provider: 'gitlab',
    title: 'A merge request',
    subtitle: 'Repository !12',
    status: 'Open',
    updatedAt: '2026-10-07T00:00:00Z',
    source: {
      id: 'mr:12',
      type: 'mr',
      number: 12,
      title: 'A merge request',
      state: 'opened',
      url: 'https://gitlab.example/group/repo/-/merge_requests/12',
      labels: [],
      author: null,
      updatedAt: '2026-10-07T00:00:00Z',
      repoId: 'repo',
      repoName: 'Repository',
      projectRef: { host: 'gitlab.example', path: 'group/repo' },
      ...source
    }
  }
}

export function hydratedItem(source: Partial<GitLabWorkItem> = {}) {
  return gitlabItem({
    checksSummary: SUCCESS_CHECKS,
    mergeable: 'MERGEABLE',
    reviewDecision: 'approved',
    reviewerCount: 1,
    ...source
  })
}

export function success(result: unknown): RpcResponse {
  return { id: 'detail', ok: true, result }
}

export function detailClient() {
  const client = createFakeRpcClient({ getLastConnectedAt: () => 1 })
  const settled = new Set<SentRequest>()
  const pendingRequests = () => client.requests.filter((request) => !settled.has(request))
  return {
    client,
    get requests() {
      return client.requests.map((request) => ({
        method: request.method,
        params: request.args[1],
        options: request.args[2]
      }))
    },
    pending: pendingRequests,
    async answer(
      reply: RpcResponse | ((request: SentRequest) => RpcResponse) = success(
        structuredClone(GITLAB_DETAILS)
      ),
      pending = pendingRequests()
    ) {
      await act(async () => {
        for (const request of pending) {
          settled.add(request)
          request.resolve(typeof reply === 'function' ? reply(request) : reply)
        }
      })
    },
    async reject(error: Error) {
      const pending = pendingRequests()
      await act(async () => {
        for (const request of pending) {
          settled.add(request)
          request.reject(error)
        }
      })
    }
  }
}

/** Mounts the hydration hook over real screen state; unmounted by the suite's afterEach. */
export async function mountDetail(
  initial: ActionableTaskItem = gitlabItem(),
  initialItems: TaskItem[] = [initial]
) {
  const transport = detailClient()
  const hook = await mountHookAsync(() => {
    const [actionItem, setActionItem] = useState<ActionableTaskItem | null>(initial)
    const [items, setItems] = useState(initialItems)
    const [payload, setDetailPayload] = useState<DetailPayload | null>(null)
    const [loading, setDetailLoading] = useState(false)
    const [error, setDetailError] = useState('')
    const [detailRefreshSeq, setRefreshSeq] = useState(0)
    const [client, setClient] = useState<RpcClient>(transport.client)
    const [, setUnrelated] = useState(0)
    useMobileTasksItemDetailLoading({
      actionItem,
      client,
      detailRefreshSeq,
      setActionItem,
      setItems,
      setDetailPayload,
      setDetailLoading,
      setDetailError,
      tasksSupported: true
    })
    const state = { actionItem, items, payload, loading, error }
    return { state, setActionItem, setRefreshSeq, setClient, setUnrelated }
  }, undefined)
  return {
    transport,
    state: () => hook.current.state,
    async select(item: ActionableTaskItem | null) {
      await act(async () => hook.current.setActionItem(item))
    },
    async refresh() {
      await act(async () => hook.current.setRefreshSeq((value) => value + 1))
    },
    async replaceClient(client: RpcClient) {
      await act(async () => hook.current.setClient(client))
    },
    async rerender() {
      await act(async () => hook.current.setUnrelated((value) => value + 1))
    },
    dispose: () => hook.unmount()
  }
}
