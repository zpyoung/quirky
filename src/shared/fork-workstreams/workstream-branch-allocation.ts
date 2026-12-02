import type { Member } from './workstream-types'

const SCP_REMOTE = /^[^@/\s]+@([^:/\s]+):(.+)$/

function trimRemotePath(path: string): string {
  return path
    .toLowerCase()
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '')
    .replace(/^\/+/, '')
}

/**
 * Stable identity for a repo across hosts: the remote URL reduced to lowercase `host/path` so ssh and
 * https forms agree. Without a remote the identity is host-local, so `-N` suffixes are not shared.
 */
export function normalizeRepoIdentity(input: {
  remoteUrl: string | null
  repoId: string
  hostId: string
}): string {
  const fallback = `repo:${input.repoId}@${input.hostId}`
  const remote = input.remoteUrl?.trim()
  if (!remote) {
    return fallback
  }
  const scp = SCP_REMOTE.exec(remote)
  if (scp && !remote.includes('://')) {
    return `${scp[1].toLowerCase()}/${trimRemotePath(scp[2])}`
  }
  try {
    const url = new URL(remote)
    const path = trimRemotePath(url.pathname)
    return path ? `${url.hostname.toLowerCase()}/${path}` : fallback
  } catch {
    return fallback
  }
}

/**
 * Branch for the next owned worktree in a repo: the shared base for the first, then `-2`, `-3`…
 * in allocation order. Attached members and members of other repos never count.
 */
export function allocateWorkstreamBranch(input: {
  branchBase: string
  members: readonly Member[]
  repoIdentity: string
}): string {
  const taken = input.members.filter(
    (member) =>
      member.ownership === 'owned' &&
      member.repoIdentity === input.repoIdentity &&
      member.branch !== null
  ).length
  return taken === 0 ? input.branchBase : `${input.branchBase}-${taken + 1}`
}
