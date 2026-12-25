import { HOST_REQUEST_CONSUMER } from '../../shared/plugins/plugin-request-manifest'
import {
  sessionDraftLoopParams,
  sessionDraftLoopResult,
  sessionLoopStartParams,
  sessionLoopStartResult,
  sessionReceiptParams,
  sessionReceiptResult,
  type SessionDraftLoopResult,
  type SessionLoopStartResult
} from '../../shared/plugins/session-operations'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import type { ProjectGrantsSource, ProjectIdentities } from './plugin-project-scopes'
import { hasSessionGrant, projectWorkspaces } from './plugin-session-project-scope'
import type { PluginOperation, SessionsPort } from './plugin-sessions'
import { sessionWorkspace } from './plugin-session-workspaces'

/** The provider route that must answer again just before a drafted loop starts. */
export const LOOP_DRAFT_CHECK = { name: 'loops.verifyDraft', version: 1 } as const

export type ReviewedStartMethod = 'sessions.receipt' | 'sessions.draftLoop' | 'sessions.loopStart'

/** `worktreeId` is a raw worktree ID, or a `folder:` key. */
export type LoopDraft = PluginOperation & { worktreeId: string; name: string; prompt: string }

export type LoopStartsPort = {
  open(draft: LoopDraft): Promise<SessionDraftLoopResult['result']>
  read(operation: PluginOperation, withdraw: boolean): Promise<SessionLoopStartResult>
}

type ReviewedStartDeps = {
  catalog?: () => Promise<ProjectIdentities>
  sessions?: SessionsPort
  loopStarts?: LoopStartsPort
  projectGrants?: ProjectGrantsSource
}

function checksItsDrafts({ manifest }: ValidDiscoveredPlugin): boolean {
  return (manifest.contributes.provides ?? []).some(
    ({ name, version, consumers }) =>
      name === LOOP_DRAFT_CHECK.name &&
      version === LOOP_DRAFT_CHECK.version &&
      consumers.includes(HOST_REQUEST_CONSUMER)
  )
}

/** The calls of sessions.reviewedStart@1. The grant is checked again before every answer. */
export async function dispatchReviewedStart(
  plugin: ValidDiscoveredPlugin,
  method: ReviewedStartMethod,
  input: unknown,
  { catalog, sessions, loopStarts, projectGrants }: ReviewedStartDeps,
  check: () => void
): Promise<unknown> {
  if (plugin.manifest.requires?.['sessions.reviewedStart'] !== 1) {
    throw new Error('unsupported_contract')
  }
  const { pluginKey } = plugin
  const requireGrant = (projectKey: string) => {
    check()
    if (!hasSessionGrant(plugin, projectKey, projectGrants)) {
      throw new Error('scope_denied')
    }
  }
  switch (method) {
    case 'sessions.receipt': {
      const { projectKey, operationId } = sessionReceiptParams.parse(input)
      requireGrant(projectKey)
      if (!sessions?.receipts) {
        throw new Error('unsupported_contract')
      }
      const receipt = await sessions.receipts.read({ pluginKey, projectKey, operationId })
      requireGrant(projectKey)
      return sessionReceiptResult.parse(receipt)
    }
    case 'sessions.draftLoop': {
      const { workspaceId, ...draft } = sessionDraftLoopParams.parse(input)
      const { projectKey } = draft
      requireGrant(projectKey)
      if (!checksItsDrafts(plugin)) {
        throw new Error('unsupported_contract')
      }
      const scope = await projectWorkspaces(plugin, projectKey, catalog, check, projectGrants)
      const workspace = sessionWorkspace(pluginKey, workspaceId, scope)
      if (!workspace || workspace.kind === 'plugin-folder') {
        throw new Error('scope_denied')
      }
      const worktreeId = workspace.kind === 'folder' ? `folder:${workspace.id}` : workspace.id
      const result = loopStarts
        ? await loopStarts.open({ ...draft, pluginKey, worktreeId })
        : 'unavailable'
      requireGrant(projectKey)
      return sessionDraftLoopResult.parse({ result })
    }
    case 'sessions.loopStart': {
      const { withdraw, projectKey, operationId } = sessionLoopStartParams.parse(input)
      requireGrant(projectKey)
      if (!loopStarts) {
        throw new Error('unsupported_contract')
      }
      const operation = { pluginKey, projectKey, operationId }
      const state = await loopStarts.read(operation, withdraw === true)
      requireGrant(projectKey)
      return sessionLoopStartResult.parse(state)
    }
  }
}
