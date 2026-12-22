import { GitCapabilityCache } from '../../shared/git-capability-cache'

const localCapabilitiesByExecutionHost = new Map<string, GitCapabilityCache>()
const MAX_LOCAL_GIT_CAPABILITY_HOSTS = 128

function getLocalGitExecutionHostKey(): string {
  return 'local'
}

export function getLocalGitCapabilityCache(): GitCapabilityCache {
  const executionHost = getLocalGitExecutionHostKey()
  let cache = localCapabilitiesByExecutionHost.get(executionHost)
  if (!cache) {
    cache = new GitCapabilityCache()
  }
  localCapabilitiesByExecutionHost.delete(executionHost)
  localCapabilitiesByExecutionHost.set(executionHost, cache)
  while (localCapabilitiesByExecutionHost.size > MAX_LOCAL_GIT_CAPABILITY_HOSTS) {
    const oldest = localCapabilitiesByExecutionHost.keys().next().value
    if (oldest === undefined) {
      break
    }
    localCapabilitiesByExecutionHost.delete(oldest)
  }
  return cache
}

export function withLocalGitCapabilityCacheForExecution<T>(
  run: (capabilities: GitCapabilityCache) => Promise<T>
): Promise<T> {
  try {
    return run(getLocalGitCapabilityCache())
  } catch (error) {
    return Promise.reject(error)
  }
}

export function clearGitCapabilityStateForTests(): void {
  localCapabilitiesByExecutionHost.clear()
}
