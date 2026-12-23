import { z } from 'zod'
import { avatarTargetKey } from '../../shared/avatar/avatar-types'
import type { AvatarRpcPort } from './avatar-rpc-port'
import { resolveAvatarTarget, type ResolvedAvatarTarget } from './avatar-target-resolution'
import type { AvatarGateServices, AvatarHoldCard, CallFrame } from './avatar-gate-services'

const REPOS = z.looseObject({
  repos: z.array(z.looseObject({ id: z.string(), displayName: z.string() }))
})
const WORKTREE = z.looseObject({
  worktree: z.looseObject({ displayName: z.string().nullish(), branch: z.string().nullish() })
})

/** Names a consent card's target without changing its authority or its custom action text. */
export async function avatarHoldSummary(
  svc: AvatarGateServices,
  frame: CallFrame,
  card: AvatarHoldCard,
  knownLabels: Map<string, string>
): Promise<string> {
  if (frame.target === null || card.summary !== svc.summarize(frame)) {
    return card.summary
  }
  const key = avatarTargetKey(frame.target)
  if (!knownLabels.has(key)) {
    const resolved = await resolveAvatarTarget(svc.deps.rpc, frame.target).catch(() => null)
    const label =
      resolved === null ? null : await avatarTargetLabel(svc.deps.rpc, resolved, knownLabels)
    if (label !== null) {
      knownLabels.set(key, label)
    }
  }
  return svc.summarize(frame)
}

/** Names a resolved target for a consent card; display lookups never grant authority. */
async function avatarTargetLabel(
  rpc: AvatarRpcPort,
  resolved: ResolvedAvatarTarget,
  knownLabels?: ReadonlyMap<string, string>
): Promise<string | null> {
  const { target, context, worktreeId } = resolved
  if (worktreeId !== null) {
    const known = knownLabels?.get(
      avatarTargetKey({ kind: 'worktree', id: worktreeId, hostId: target.hostId })
    )
    if (known !== undefined) {
      return known
    }
  }
  const repos = await rpc.call(target.hostId, 'repo.list', {}).then(
    (value) => REPOS.safeParse(value),
    () => null
  )
  const repo = repos?.success
    ? repos.data.repos.find((candidate) => candidate.id === context.repoId)?.displayName
    : undefined
  if (worktreeId === null) {
    return repo === undefined ? null : target.kind === 'repo' ? repo : `${repo} / ${target.kind}`
  }
  const worktree = await rpc.call(target.hostId, 'worktree.show', { worktree: worktreeId }).then(
    (value) => WORKTREE.safeParse(value),
    () => null
  )
  const name = worktree?.success
    ? worktree.data.worktree.displayName || worktree.data.worktree.branch
    : null
  return [repo, name].filter((part) => part).join(' / ') || null
}
