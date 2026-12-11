import { OwnerReviewOffers } from '../owner-review-offers'
import type { WorktreeRemove } from '../../../../shared/rpc-contract/worktree-params'
import {
  MobileWorktreeDirtyError,
  type MobileWorktreeRemovalReview
} from '../../runtime-mobile-worktree-removal'
import { InvalidArgumentError, type RpcContext } from '../core'
import { PublicRpcError } from '../public-rpc-error'

const MAX_REVIEW_BYTES = 16 * 1024

type PendingRemoval = {
  scope: string
  fingerprint: string
  archiveHookRan: boolean
}

const pendingByRuntime = new WeakMap<RpcContext['runtime'], OwnerReviewOffers<PendingRemoval>>()

export function mobileWorktreeRemovalConfirmation(
  context: RpcContext,
  params: ReturnType<typeof WorktreeRemove.parse>,
  hostId: string | undefined
): { review: MobileWorktreeRemovalReview; refuse: (error: unknown) => never } {
  let pending = pendingByRuntime.get(context.runtime)
  if (!pending) {
    pending = new OwnerReviewOffers()
    pendingByRuntime.set(context.runtime, pending)
  }
  const offers = pending
  const device = context.pairedDeviceId
    ? JSON.stringify([context.pairedDeviceParentId, context.pairedDeviceId])
    : undefined
  const scope = JSON.stringify([
    hostId,
    params.worktree,
    params.runHooks === true,
    params.approvedArchiveHash,
    params.approvedFolderArchiveHash
  ])
  let review: MobileWorktreeRemovalReview = {}
  if (params.force) {
    const offer = device
      ? offers.take(device, params.dirtyConfirmationToken, (value) => value.scope === scope)
      : undefined
    if (!offer) {
      throw new InvalidArgumentError('Review the workspace’s uncommitted files before deleting it.')
    }
    review = { approvedFingerprint: offer.fingerprint, archiveHookRan: offer.archiveHookRan }
  } else if (device) {
    offers.clear(device)
  }
  return {
    review,
    refuse(error) {
      if (!(error instanceof MobileWorktreeDirtyError)) {
        throw error
      }
      const fullList = Buffer.byteLength(error.dirtyStatus) <= MAX_REVIEW_BYTES
      const confirmationToken =
        device && fullList
          ? offers.issue(device, {
              scope,
              fingerprint: error.fingerprint,
              archiveHookRan: error.archiveHookRan
            })
          : undefined
      if (device && !fullList) {
        offers.clear(device)
      }
      throw new PublicRpcError(
        'conflict',
        'worktree_removal_dirty',
        [],
        {
          dirtyStatus: fullList ? error.dirtyStatus : error.dirtyStatus.slice(0, 4096),
          ...(confirmationToken ? { confirmationToken } : {})
        },
        confirmationToken ? error.message : `${error.message} Review them on the desktop.`
      )
    }
  }
}
