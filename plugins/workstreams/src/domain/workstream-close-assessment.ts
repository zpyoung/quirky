import type { Context } from '@quirky/plugin-sdk'
import type {
  ClosePreviewMemberAssessment,
  RequestedCheckout,
  WorkstreamMember
} from './workstream-types'

type Inspected = Awaited<ReturnType<Context['workspaces']['inspect']>>

/** What the host says about a member now; one it can't read is never safe to delete. */
export async function assessCloseMember(
  workspaces: Pick<Context['workspaces'], 'inspect'> | undefined,
  projectKey: string,
  member: WorkstreamMember
): Promise<ClosePreviewMemberAssessment> {
  const inspected = await workspaces
    ?.inspect({ projectKey, workspaceId: member.workspaceId, hostId: member.hostId })
    .catch(() => null)
  return assessMember(member, inspected ?? null)
}

function assessMember(
  member: WorkstreamMember,
  inspected: Inspected | null
): ClosePreviewMemberAssessment {
  const identity = {
    memberKey: member.memberKey,
    workspaceId: member.workspaceId,
    hostId: member.hostId,
    kind: member.kind,
    label: member.label
  }
  if (member.kind === 'attached') {
    return {
      ...identity,
      exists: inspected?.exists ?? true,
      reachable: inspected?.reachable ?? true,
      dirty: inspected?.dirty ?? null,
      unpushedCommits: inspected?.unpushedCommits ?? null,
      merged: inspected?.merged ?? null,
      activeSessions: inspected?.activeSessions ?? 0,
      headOid: inspected?.headOid ?? null,
      branch: inspected?.branch ?? null,
      canRemove: false,
      preselectedRemove: false,
      safetyReason: 'Attached workspaces can only be detached, never deleted.'
    }
  }
  if (!inspected || !inspected.reachable) {
    return {
      ...identity,
      exists: inspected?.exists ?? false,
      reachable: false,
      dirty: null,
      unpushedCommits: null,
      merged: null,
      activeSessions: 0,
      headOid: null,
      branch: null,
      canRemove: false,
      preselectedRemove: false,
      safetyReason: 'Host unreachable or state unknown; unsafe to delete.'
    }
  }
  if (member.kind === 'home') {
    return {
      ...identity,
      exists: inspected.exists,
      reachable: true,
      dirty: null,
      unpushedCommits: null,
      merged: null,
      activeSessions: inspected.activeSessions,
      headOid: null,
      branch: null,
      canRemove: false,
      preselectedRemove: false,
      safetyReason: 'Home folder is preserved for archive documents and search.'
    }
  }
  const clean = inspected.dirty === false
  const pushed = inspected.unpushedCommits === 0
  const merged = inspected.merged === true
  const quiet = inspected.activeSessions === 0
  const safePreselect = clean && pushed && merged && quiet
  const reasons: string[] = []
  if (inspected.dirty !== false) {
    reasons.push(inspected.dirty === true ? 'uncommitted changes' : 'dirty state unknown')
  }
  if (inspected.unpushedCommits !== 0) {
    reasons.push(
      inspected.unpushedCommits === null
        ? 'push state unknown'
        : `${inspected.unpushedCommits} unpushed commits`
    )
  }
  if (inspected.merged !== true) {
    reasons.push(inspected.merged === false ? 'not merged' : 'merge state unknown')
  }
  if (!quiet) {
    reasons.push(`${inspected.activeSessions} active sessions`)
  }
  return {
    ...identity,
    exists: inspected.exists,
    reachable: true,
    dirty: inspected.dirty,
    unpushedCommits: inspected.unpushedCommits,
    merged: inspected.merged,
    activeSessions: inspected.activeSessions,
    headOid: inspected.headOid,
    branch: inspected.branch ?? null,
    canRemove: inspected.exists && clean && quiet,
    preselectedRemove: safePreselect,
    safetyReason: safePreselect
      ? 'Clean, pushed, merged owned worktree.'
      : `Keep by default: ${reasons.join(', ')}.`
  }
}

/** Why an approved checkout is no longer what the owner approved, or null while it still is. */
export function approvedCheckoutProblem(
  approved: RequestedCheckout,
  now: ClosePreviewMemberAssessment | undefined
): string | null {
  const name = `"${approved.label}"`
  if (!now || !now.exists || !now.reachable || now.workspaceId !== approved.workspaceId) {
    return `${name} couldn't be found or read.`
  }
  if (now.headOid !== approved.headOid) {
    return `${name} is at another commit than when the owner was asked.`
  }
  if (now.branch !== approved.branch) {
    return `${name} is on another branch than when the owner was asked.`
  }
  if (now.dirty !== false) {
    return now.dirty
      ? `${name} has uncommitted changes.`
      : `Quirky couldn't check ${name} for uncommitted changes.`
  }
  if (
    approved.unpushedCommits !== null &&
    now.unpushedCommits !== null &&
    now.unpushedCommits > approved.unpushedCommits
  ) {
    return `${name} has more commits that aren't pushed than the owner was shown.`
  }
  return now.canRemove ? null : `${name} can't be deleted safely: ${now.safetyReason}`
}
