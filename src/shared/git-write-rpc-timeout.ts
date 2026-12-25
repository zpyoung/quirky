/**
 * Reply deadline for Git calls that run the user's hooks or reach a remote. The host neither bounds
 * nor cancels them, so a short deadline reports failure for work that still lands.
 */
export const GIT_WRITE_RPC_TIMEOUT_MS = 10 * 60_000

const HOOK_OR_NETWORK_GIT_METHODS: ReadonlySet<string> = new Set([
  'git.commit',
  'git.fastForward',
  'git.fetch',
  'git.pull',
  'git.push',
  'git.rebaseFromBase',
  'git.scmMutate',
  'git.updatePausedOperation'
])

export function isHookOrNetworkGitMethod(method: string): boolean {
  return HOOK_OR_NETWORK_GIT_METHODS.has(method)
}
