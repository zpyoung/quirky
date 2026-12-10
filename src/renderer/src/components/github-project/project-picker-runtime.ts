import type { RuntimeClientTarget } from '../../../../shared/runtime-client-target'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import { githubProjectHost } from '../../../../shared/github/project-identity'
import type { GitHubProjectOwnerType } from '../../../../shared/github/project-types'
import type {
  ListAccessibleProjectsResult,
  ListProjectViewsResult,
  ResolveProjectRefResult
} from '../../../../shared/github/project-result-types'

/** `target` is the board's row-less source host, never the focused server. */
export function getProjectPickerRuntimeScope(
  target: RuntimeClientTarget,
  host: string | undefined
): string {
  const runtimeScope = target.kind === 'environment' ? `runtime:${target.environmentId}` : 'local'
  return `${runtimeScope}\0${host?.toLowerCase() ?? ''}`
}

/** Without a saved project, omit the host so gh uses its own default host (e.g. its only GHES login). */
export function getProjectPickerBrowseHost(
  activeProject: { host?: string } | null
): string | undefined {
  return activeProject ? githubProjectHost(activeProject.host).toLowerCase() : undefined
}

export async function listAccessibleProjectsForRuntime(
  target: RuntimeClientTarget,
  host: string | undefined
): Promise<ListAccessibleProjectsResult> {
  const args = host ? { host } : {}
  return target.kind === 'environment'
    ? callRuntimeRpc<ListAccessibleProjectsResult>(target, 'github.project.listAccessible', args, {
        timeoutMs: 60_000
      })
    : window.api.gh.listAccessibleProjects(args)
}

export async function listProjectViewsForRuntime(
  target: RuntimeClientTarget,
  args: {
    owner: string
    ownerType: GitHubProjectOwnerType
    projectNumber: number
    host?: string
  }
): Promise<ListProjectViewsResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc<ListProjectViewsResult>(target, 'github.project.listViews', args, {
        timeoutMs: 30_000
      })
    : window.api.gh.listProjectViews(args)
}

export async function resolveProjectRefForRuntime(
  target: RuntimeClientTarget,
  input: string,
  host?: string
): Promise<ResolveProjectRefResult> {
  return target.kind === 'environment'
    ? callRuntimeRpc<ResolveProjectRefResult>(
        target,
        'github.project.resolveRef',
        { input, ...(host ? { host } : {}) },
        { timeoutMs: 30_000 }
      )
    : window.api.gh.resolveProjectRef({ input, ...(host ? { host } : {}) })
}
