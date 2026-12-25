import type { MobileGitStatusResult } from './mobile-git-status'
import {
  createMobilePr,
  getMobilePrCreateBlockMessage,
  getMobilePrCreateSuccessWarning,
  shouldPushBeforeMobilePrCreate,
  type MobilePrPrefill
} from './mobile-pr-create'
import {
  prepareMobileHostedReviewCreateIntent,
  type MobileHostedReviewCreateIntentProgress
} from './mobile-hosted-review-create-intent'
import type { RpcOperationSender } from '../transport/rpc-operation-sender'
import { appendGitHubDraftImages } from '../../../src/shared/github/draft-images'

type RunInput = {
  branch: string
  title: string
  status: MobileGitStatusResult | null
  commitMessage?: string
  draftImageUrls?: readonly string[]
  onProgress?: (progress: MobileHostedReviewCreateIntentProgress) => void
}

export type MobileHostedReviewCreateIntentRunOutcome =
  | {
      ok: true
      url: string
      warning?: string
      prefill: MobilePrPrefill
      status: MobileGitStatusResult | null
      committed: boolean
    }
  | {
      ok: false
      error: string
      committed?: boolean
      status?: MobileGitStatusResult | null
      commitMessage?: string
    }

export function isMobileHostedReviewCommitFailure(
  outcome: MobileHostedReviewCreateIntentRunOutcome,
  progress: MobileHostedReviewCreateIntentProgress | null
): outcome is Extract<MobileHostedReviewCreateIntentRunOutcome, { ok: false }> & {
  committed: false
} {
  return !outcome.ok && progress === 'committing' && outcome.committed === false
}

export async function runMobileHostedReviewCreateIntent(
  client: RpcOperationSender,
  worktreeId: string,
  input: RunInput
): Promise<MobileHostedReviewCreateIntentRunOutcome> {
  const prepared = await prepareMobileHostedReviewCreateIntent(client, worktreeId, input)
  if (!prepared.ok) {
    return prepared
  }

  const blockedMessage = getMobilePrCreateBlockMessage(prepared.prefill)
  if (blockedMessage) {
    return {
      ok: false,
      error: blockedMessage,
      committed: prepared.committed,
      status: prepared.status
    }
  }
  if (input.draftImageUrls?.length && prepared.prefill.provider !== 'github') {
    return {
      ok: false,
      error: 'Clipboard attachments in this form require a GitHub repository.',
      committed: prepared.committed,
      status: prepared.status
    }
  }

  input.onProgress?.('creating_review')
  const created = await createMobilePr(client, worktreeId, {
    provider: prepared.prefill.provider,
    base: prepared.prefill.base,
    baseRef: prepared.prefill.baseRef,
    head: input.branch,
    title: prepared.prefill.title,
    body: input.draftImageUrls?.length
      ? appendGitHubDraftImages(prepared.prefill.body, input.draftImageUrls)
      : prepared.prefill.body,
    draft: false,
    pushBeforeCreate: shouldPushBeforeMobilePrCreate(prepared.prefill)
  })
  if (!created.ok) {
    return {
      ok: false,
      error: created.error,
      committed: prepared.committed,
      status: prepared.status
    }
  }

  return {
    ok: true,
    url: created.url,
    warning: getMobilePrCreateSuccessWarning(created, prepared.prefill.provider),
    prefill: prepared.prefill,
    status: prepared.status,
    committed: prepared.committed
  }
}
