// A Mercury profile's reviewed skills: the reviews you approve or reject against Mercury's pending
// revision, your edits proposed as replacements, history and restore, and sharing an approved skill
// into another profile's owner as a new pending review there. Nothing here activates a skill you
// haven't approved in that profile, grants a tool, or carries anything but the skill's text files.

import { createHash } from 'node:crypto'
import type {
  MercurySkillFileEdit,
  MercurySkillHistory,
  MercurySkillReview,
  MercurySkillReviewSummary
} from '../../shared/mercury-learning'
import { isRecord } from '../mercury/mercury-owner-control'
import { mercuryProfileKey, type MercuryProfileRef } from '../mercury/mercury-profile-store'
import type { MercuryLearningOwner, MercuryLearningOwners } from './mercury-learning-owners'
import { asLearningRefusal, MercuryLearningRefusal, unsupported } from './mercury-learning-refusal'
import { buildSkillPayload, readSkillPayload } from './mercury-skill-bundle'
import type { MercurySkillShareJournal } from './mercury-skill-share-journal'
import {
  mercuryOffers,
  readHistory,
  readReview,
  readReviewList,
  readReviewSummary
} from './mercury-learning-wire'

type SkillFeature = 'skill-review' | 'skill-history' | 'skill-transfer'

export type MercurySkillServiceDeps = {
  owners: MercuryLearningOwners
  journal: MercurySkillShareJournal
  now?: () => number
}

export class MercurySkillService {
  constructor(private readonly deps: MercurySkillServiceDeps) {}

  list(ref: MercuryProfileRef): Promise<MercurySkillReviewSummary[]> {
    return this.skills(ref, 'skill-review', async (owner) =>
      readReviewList(await owner.request('skill.review.list', {}))
    )
  }

  async get(ref: MercuryProfileRef, proposalId: string): Promise<MercurySkillReview> {
    const review = await this.skills(ref, 'skill-review', async (owner) =>
      readReview(await owner.request('skill.review.get', { proposal_id: proposalId }))
    )
    const sharedFrom = await this.deps.journal.find(mercuryProfileKey(ref), review.id)
    return { ...review, sharedFrom }
  }

  /** Approves or rejects exactly the revision you reviewed. The owner refuses to approve a review
   *  whose skill moved since, and activates only the revision approved; turns already running keep
   *  the revision they started with. */
  decide(
    ref: MercuryProfileRef,
    proposalId: string,
    expectedRevision: string,
    approve: boolean
  ): Promise<MercurySkillReviewSummary> {
    const method = approve ? 'skill.review.approve' : 'skill.review.reject'
    return this.skills(ref, 'skill-review', async (owner) =>
      readReviewSummary(
        await owner.request(method, {
          proposal_id: proposalId,
          expected_revision: expectedRevision
        }),
        method
      )
    )
  }

  /**
   * Proposes your edit of a pending review as its replacement: the skill's current files, the
   * review's changes, then yours, fenced to the skill's current revision. The original stays
   * pending, and becomes stale once you approve the replacement.
   */
  edit(
    ref: MercuryProfileRef,
    proposalId: string,
    edits: readonly MercurySkillFileEdit[]
  ): Promise<MercurySkillReviewSummary> {
    return this.skills(ref, 'skill-transfer', async (owner) => {
      const review = readReview(
        await owner.request('skill.review.get', { proposal_id: proposalId })
      )
      const [change, ...others] = review.changes
      if (review.status !== 'pending' || change === undefined || others.length > 0) {
        throw new MercuryLearningRefusal(
          'invalid',
          'Only a pending review of one skill can be edited.'
        )
      }
      const current = change.currentRevision
      const files: Record<string, string> =
        current === null ? {} : { ...(await exportFiles(owner, change.name, current)) }
      for (const file of change.files) {
        if (file.after === null) {
          delete files[file.path]
        } else {
          files[file.path] = file.after
        }
      }
      for (const edit of edits) {
        if (edit.action === 'put') {
          files[edit.path] = edit.content
        } else {
          delete files[edit.path]
        }
      }
      const payload = buildSkillPayload(change.name, files, current ?? 0)
      const reply = await owner.request('skill.import', {
        payload,
        expected_revision: current,
        request_id: `quirky-edit-${digest([proposalId, review.revision, payload.files_digest])}`
      })
      return readReviewSummary(reply.review, 'skill.import')
    })
  }

  history(ref: MercuryProfileRef, name: string): Promise<MercurySkillHistory> {
    return this.skills(ref, 'skill-history', async (owner) =>
      readHistory(await graph(owner, name), name)
    )
  }

  /** Proposes returning `name` to an earlier revision. It lands as a pending review. */
  restore(
    ref: MercuryProfileRef,
    name: string,
    revision: number
  ): Promise<MercurySkillReviewSummary> {
    return this.skills(ref, 'skill-history', async (owner) =>
      readReviewSummary(await owner.request('skill.rollback', { name, revision }), 'skill.rollback')
    )
  }

  /**
   * Shares the approved `revision` of `name` from one profile into another. The source refuses a
   * revision that isn't its current one; Quirky checks the files against their digest and passes
   * on nothing else; the destination stages it as a pending review fenced to its own revision of
   * that skill, which you approve there. Sharing the same revision again returns the same review.
   */
  async share(
    source: MercuryProfileRef,
    destination: MercuryProfileRef,
    name: string,
    revision: number
  ): Promise<MercurySkillReviewSummary> {
    const payload = await this.skills(source, 'skill-transfer', async (owner) =>
      readSkillPayload(await owner.request('skill.export', { name, expected_revision: revision }), {
        name,
        revision
      })
    )
    const sourceProfileKey = mercuryProfileKey(source)
    const destinationProfileKey = mercuryProfileKey(destination)
    const review = await this.skills(destination, 'skill-transfer', async (owner) => {
      const reply = await owner.request('skill.import', {
        payload,
        expected_revision: await currentRevision(owner, name),
        request_id: `quirky-share-${digest([sourceProfileKey, destinationProfileKey, name, String(revision), payload.files_digest])}`
      })
      return readReviewSummary(reply.review, 'skill.import')
    })
    await this.deps.journal.record({
      at: (this.deps.now ?? Date.now)(),
      sourceProfileKey,
      destinationProfileKey,
      name,
      sourceRevision: revision,
      digest: payload.files_digest,
      reviewId: review.id
    })
    return review
  }

  private async skills<T>(
    ref: MercuryProfileRef,
    feature: SkillFeature,
    run: (owner: MercuryLearningOwner) => Promise<T>
  ): Promise<T> {
    try {
      return await this.deps.owners.use(ref, (owner) => {
        if (!mercuryOffers(owner.offers, feature)) {
          throw unsupported(feature)
        }
        return run(owner)
      })
    } catch (error) {
      throw asLearningRefusal(error)
    }
  }
}

async function exportFiles(
  owner: MercuryLearningOwner,
  name: string,
  revision: number
): Promise<Record<string, string>> {
  const reply = await owner.request('skill.export', { name, expected_revision: revision })
  return readSkillPayload(reply, { name, revision }).files
}

function graph(owner: MercuryLearningOwner, name: string): Promise<Record<string, unknown>> {
  return owner.request('skill.learning.graph', { name, limit: 1, history_limit: 100 })
}

/** The destination's current revision of `name`, or null when it has no such skill yet. */
async function currentRevision(owner: MercuryLearningOwner, name: string): Promise<number | null> {
  const reply = await graph(owner, name)
  const managed =
    Array.isArray(reply.skills) &&
    reply.skills.some((entry: unknown) => isRecord(entry) && entry.source === 'managed')
  return managed ? readHistory(reply, name).current : null
}

function digest(parts: readonly string[]): string {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32)
}
