import { randomUUID } from 'node:crypto'
import type { WorktreeRemove } from '../../../../shared/rpc-contract/worktree-params'
import {
  MobileWorktreeDirtyError,
  type MobileWorktreeRemovalReview
} from '../../runtime-mobile-worktree-removal'
import { InvalidArgumentError, type RpcContext } from '../core'
import { PublicRpcError } from '../public-rpc-error'
import type { WorktreeCheckoutIdentity } from '../../../worktree-checkout-identity'

const CONFIRMATION_TTL_MS = 5 * 60_000
const MAX_REVIEW_BYTES = 16 * 1024

type PendingRemoval = {
  token: string
  scope: string
  fingerprint: string
  checkoutIdentity: WorktreeCheckoutIdentity
  archiveHookRan: boolean
  expiresAt: number
}

const pendingByRuntime = new WeakMap<RpcContext['runtime'], Map<string, PendingRemoval>>()

export function mobileWorktreeRemovalConfirmation(
  context: RpcContext,
  params: ReturnType<typeof WorktreeRemove.parse>,
  hostId: string | undefined
): { review: MobileWorktreeRemovalReview; refuse: (error: unknown) => never } {
  let pending = pendingByRuntime.get(context.runtime)
  if (!pending) {
    pending = new Map()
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
  // Older phones always sent force. Without a token, still run the ordinary clean-only preflight.
  if (params.force && params.dirtyConfirmationToken !== undefined) {
    const offer = device ? offers.get(device) : undefined
    if (
      !device ||
      !offer ||
      offer.token !== params.dirtyConfirmationToken ||
      offer.scope !== scope ||
      offer.expiresAt <= Date.now()
    ) {
      throw new InvalidArgumentError('Review the workspace’s uncommitted files before deleting it.')
    }
    offers.delete(device)
    review = {
      approvedFingerprint: offer.fingerprint,
      approvedCheckout: offer.checkoutIdentity,
      archiveHookRan: offer.archiveHookRan
    }
  } else if (device) {
    offers.delete(device)
  }
  return {
    review,
    refuse(error) {
      if (!(error instanceof MobileWorktreeDirtyError)) {
        throw error
      }
      const fullList = Buffer.byteLength(error.dirtyStatus) <= MAX_REVIEW_BYTES
      const checkoutIdentity = error.checkoutIdentity
      const confirmationToken =
        device && fullList && checkoutIdentity?.gitdir ? randomUUID() : undefined
      if (device) {
        if (confirmationToken && checkoutIdentity) {
          const now = Date.now()
          for (const [key, offer] of offers) {
            if (offer.expiresAt <= now) {
              offers.delete(key)
            }
          }
          offers.set(device, {
            token: confirmationToken,
            scope,
            fingerprint: error.fingerprint,
            checkoutIdentity,
            archiveHookRan: error.archiveHookRan,
            expiresAt: now + CONFIRMATION_TTL_MS
          })
        } else {
          offers.delete(device)
        }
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
