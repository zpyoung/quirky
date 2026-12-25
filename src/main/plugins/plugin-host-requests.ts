import { responseSchema, verifyRequest } from '../../shared/plugins/plugin-workflows'
import { parseWorkspaceKey } from '../../shared/workspace-scope'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { worktreeProjectKey, type ProjectIdentities } from './plugin-project-scopes'
import { verifyPluginRequest } from './plugin-requests'
import type { PluginService } from './plugin-service'
import type { PluginWorkerController } from './plugin-worker-controller'
import { operationDigest } from './plugin-workflow-store'

/** Parts of the app a provider may list as a consumer. None works while a plugin has the same key. */
const HOST_CONSUMERS = ['quirky.heimdall'] as const
export type HostConsumer = (typeof HOST_CONSUMERS)[number]

type Find = (key: string) => ValidDiscoveredPlugin | undefined
type Approved = (plugin: ValidDiscoveredPlugin) => boolean
export type HostRequest = {
  consumer: HostConsumer
  pluginKey: string
  name: string
  version: number
  projectKey: string
  input: unknown
}

type Route = Omit<HostRequest, 'input' | 'pluginKey'>

export function isHostConsumer(key: string): key is HostConsumer {
  return HOST_CONSUMERS.some((consumer) => consumer === key)
}

function hostAuthority(
  provider: ValidDiscoveredPlugin,
  { consumer, projectKey, name, version }: Route
): string {
  return operationDigest([
    'host',
    consumer,
    projectKey,
    name,
    version,
    provider.pluginKey,
    provider.consentFingerprint,
    provider.contentHash,
    provider.revision ?? null
  ])
}

function hostRoute(
  provider: ValidDiscoveredPlugin | undefined,
  { consumer, projectKey, name, version }: Route,
  find: Find,
  approved: Approved
) {
  if (
    !provider ||
    !approved(provider) ||
    !provider.projectScopes?.includes(projectKey) ||
    find(consumer)
  ) {
    return undefined
  }
  return provider.manifest.contributes.provides?.find(
    (entry) =>
      entry.name === name && entry.version === version && entry.consumers.includes(consumer)
  )
}

function verifyHostRequest(
  provider: ValidDiscoveredPlugin,
  request: unknown,
  find: Find,
  approved: Approved
): boolean {
  const { consumer, authority, ...route } = verifyRequest.parse(request)
  return (
    isHostConsumer(consumer) &&
    hostRoute(provider, { ...route, consumer }, find, approved) !== undefined &&
    hostAuthority(provider, { ...route, consumer }) === authority
  )
}

/** A provider can't tell who asked, so it checks a plugin's request and the host's the same way. */
export function verifyConsumerRequest(...args: Parameters<typeof verifyHostRequest>): boolean {
  return verifyPluginRequest(...args) || verifyHostRequest(...args)
}

/** Null when no enabled provider lists this consumer and project, which is an ordinary setup. */
export async function sendHostRequest(
  request: HostRequest,
  find: Find,
  approved: Approved,
  ensure: PluginWorkerController['ensure'] | undefined
): Promise<{ result: unknown } | null> {
  const provider = find(request.pluginKey)
  const route = hostRoute(provider, request, find, approved)
  if (!provider || !route || !ensure) {
    return null
  }
  const authority = hostAuthority(provider, request)
  const check = (): void => {
    const current = find(request.pluginKey)
    if (
      !current ||
      current.generation !== provider.generation ||
      !hostRoute(current, request, find, approved) ||
      hostAuthority(current, request) !== authority
    ) {
      throw new Error('stale_generation')
    }
  }
  const worker = await ensure(provider)
  check()
  const result = await worker.invokeCommand(route.handler, request.input, {
    authority,
    subject: request.consumer,
    kind: 'plugin',
    projectKeys: [request.projectKey]
  })
  check()
  const response = responseSchema.parse({ available: true, result })
  return 'result' in response ? { result: response.result } : null
}

type RequestHost = Pick<PluginService, 'whenReady' | 'workflows' | 'options'>
let owner: RequestHost | null = null

export function installHostRequestOwner(service: RequestHost | null): void {
  owner = service
}

/** The project and member an approved provider knows a workspace by. */
export function workspaceProviderScope(
  catalog: Pick<ProjectIdentities, 'projects' | 'folders' | 'worktrees'>,
  workspace: { worktreeId: string | null; repoId: string }
): { projectKey: string; memberKey: string } | null {
  const key = workspace.worktreeId ? parseWorkspaceKey(workspace.worktreeId) : null
  if (key?.type === 'folder') {
    const id = key.folderWorkspaceId
    return catalog.folders.some((folder) => folder.id === id)
      ? { projectKey: `folder:${id}`, memberKey: id }
      : null
  }
  const tree = catalog.worktrees.find(({ id }) => id === workspace.worktreeId)
  const projectKey = worktreeProjectKey(catalog, {
    repoId: workspace.repoId,
    projectId: tree?.projectId ?? null
  })
  return projectKey ? { projectKey, memberKey: workspace.repoId } : null
}

export async function requestForWorkspace(
  consumer: HostConsumer,
  target: Pick<HostRequest, 'pluginKey' | 'name' | 'version'>,
  workspace: { worktreeId: string | null; repoId: string },
  input: (memberKey: string) => unknown
): Promise<{ result: unknown } | null> {
  const host = owner
  if (!host?.options.isPluginSystemEnabled()) {
    return null
  }
  await host.whenReady('invocation')
  const catalog = await host.options.projectCatalog?.()
  const scope = catalog && workspaceProviderScope(catalog, workspace)
  return scope
    ? host.workflows.requestForHost({
        ...target,
        consumer,
        projectKey: scope.projectKey,
        input: input(scope.memberKey)
      })
    : null
}
