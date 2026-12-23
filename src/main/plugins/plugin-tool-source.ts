import { pluginToolSource } from '../../shared/plugins/plugin-host-protocol'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { approvedCatalog, type ProjectIdentities } from './plugin-project-scopes'
import { operationDigest } from './plugin-workflow-store'

export type VerifyToolAgent = () => {
  agent: string
  worktreeId: string
  terminalHandle: string
  processIncarnation: string
  paneKey?: string
  sessionId?: string
} | null

export type ToolSourceResolver = {
  verifyAgent: VerifyToolAgent
  catalog: (() => Promise<ProjectIdentities>) | undefined
  ownedWorkspace?: (
    projectKey: string,
    caller: NonNullable<ReturnType<VerifyToolAgent>>
  ) => Promise<string | undefined>
}

export async function verifiedToolSource(
  plugin: ValidDiscoveredPlugin,
  projectKey: string,
  { verifyAgent, catalog, ownedWorkspace }: ToolSourceResolver
) {
  const granted = () =>
    plugin.projectScopes?.includes(projectKey) &&
    plugin.manifest.requires?.toolSource === 1 &&
    plugin.manifest.capabilities.some((c) => c.kind === 'toolSource:read')
  if (!granted()) {
    throw new Error('scope_denied')
  }
  const caller = verifyAgent()
  if (!caller) {
    return undefined
  }
  if (!catalog) {
    throw new Error('scope_denied')
  }
  const identities = await catalog()
  const owned = await ownedWorkspace?.(projectKey, caller)
  const confirmed = verifyAgent()
  if (
    !granted() ||
    confirmed?.processIncarnation !== caller.processIncarnation ||
    confirmed.terminalHandle !== caller.terminalHandle ||
    confirmed.agent !== caller.agent ||
    confirmed.worktreeId !== caller.worktreeId ||
    confirmed.paneKey !== caller.paneKey ||
    confirmed.sessionId !== caller.sessionId
  ) {
    throw new Error('scope_denied')
  }
  const permitted = approvedCatalog(identities, [projectKey])
  const session = operationDigest([
    plugin.pluginKey,
    projectKey,
    caller.terminalHandle,
    caller.processIncarnation
  ])
  const agent = caller.agent
  if (owned) {
    return pluginToolSource.parse({ agent, session, workspace: owned })
  }
  if (projectKey.startsWith('folder:')) {
    const folder = permitted.folders.find((f) => projectKey === `folder:${f.id}`)
    if (!folder || (caller.worktreeId !== folder.id && caller.worktreeId !== projectKey)) {
      throw new Error('scope_denied')
    }
    return pluginToolSource.parse({ agent, session, workspace: projectKey })
  }
  const rows = identities.worktrees.filter((w) => w.id === caller.worktreeId)
  const tree = rows[0]
  if (rows.length !== 1 || !tree || !permitted.worktrees.some((w) => w.id === tree.id)) {
    throw new Error('scope_denied')
  }
  return pluginToolSource.parse({
    agent,
    session,
    workspace: `worktree:${tree.id}`,
    ...(tree.branch ? { branch: tree.branch } : {}),
    ...(tree.head && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(tree.head) ? { commit: tree.head } : {})
  })
}
