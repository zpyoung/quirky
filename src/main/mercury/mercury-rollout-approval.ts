import { z } from 'zod'
import {
  MERCURY_ROLLOUT_STAGE_VALUES,
  type MercuryRolloutStage
} from '../../shared/mercury-migration'
import type { MercuryQualifiedRelease } from './mercury-runtime-release'

/** The owner's recorded approval of one signed release for Avatar and Bots: `{releaseTag, stage,
 *  decision}`, where `decision` links the owner's written decision. Null until the owner approves a
 *  qualified release; while null, nothing moves to Mercury on any host. */
const ROLLOUT_APPROVAL: unknown = {
  releaseTag: 'quirky-mercury-0.3.0-5c61908b4130',
  stage: 'default',
  decision: 'https://github.com/zpyoung/quirky/issues/1007#issuecomment-7709918917'
}

const approvalSchema = z.strictObject({
  releaseTag: z.string().min(1).max(128),
  stage: z.enum(MERCURY_ROLLOUT_STAGE_VALUES),
  decision: z
    .string()
    .url()
    .regex(/^https:\/\/github\.com\/zpyoung\/quirky\/issues\/[0-9]+#issuecomment-[0-9]+$/)
})
export type MercuryRolloutApproval = z.infer<typeof approvalSchema>

/** An approval counts only for the release this build pins; a malformed one counts for nothing. */
export function parseMercuryRolloutApproval(
  value: unknown,
  pinned: Pick<MercuryQualifiedRelease, 'tag'> | null
): MercuryRolloutApproval | null {
  const parsed = approvalSchema.safeParse(value)
  if (!parsed.success || pinned === null || parsed.data.releaseTag !== pinned.tag) {
    return null
  }
  return parsed.data
}

export function mercuryRolloutApproval(
  pinned: Pick<MercuryQualifiedRelease, 'tag'> | null
): MercuryRolloutApproval | null {
  return parseMercuryRolloutApproval(ROLLOUT_APPROVAL, pinned)
}

/** Without a default approval, the rollout stays a preview you join yourself. */
export function mercuryRolloutStage(approval: MercuryRolloutApproval | null): MercuryRolloutStage {
  return approval?.stage === 'default' ? 'default' : 'preview'
}
