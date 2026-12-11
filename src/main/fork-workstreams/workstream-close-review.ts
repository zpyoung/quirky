import type { WorkspaceKey } from '../../shared/folder-workspace-types'
import type {
  ClosePreview,
  Member,
  Workstream
} from '../../shared/fork-workstreams/workstream-types'
import { OwnerReviewOffers } from '../runtime/rpc/owner-review-offers'
import { PublicRpcError } from '../runtime/rpc/public-rpc-error'
import { readCloseMember, type MemberEvidenceReader } from './workstream-close'
import type { WorkstreamRecordBook } from './workstream-record-book'

type ReviewRow = { binding: string; removable: boolean }
type CloseOffer = { record: Workstream; rows: ReadonlyMap<string, ReviewRow> }
export type ReviewedMemberCheck = (member: Member) => Promise<void>

function stale(): never {
  throw new PublicRpcError(
    'conflict',
    'close_review_stale',
    [],
    undefined,
    'The Workstream or its workspaces changed. Open a new close review.'
  )
}

export class WorkstreamCloseReview {
  private readonly offers = new OwnerReviewOffers<CloseOffer>()

  constructor(
    private readonly book: WorkstreamRecordBook,
    private readonly readEvidence: MemberEvidenceReader
  ) {}

  preview(id: string, runtimeId: string, callerKey: string): Promise<ClosePreview> {
    return this.book.serialize(id, async () => {
      const record = this.book.requireActive(id)
      const observed = await Promise.all(
        record.members.map((member) => readCloseMember(member, this.readEvidence, true))
      )
      const rows = new Map<string, ReviewRow>()
      const removableWorkspaceKeys: WorkspaceKey[] = []
      for (const row of observed) {
        const key = row.preview.member.workspaceKey
        if (rows.has(key)) {
          stale()
        }
        rows.set(key, {
          binding: JSON.stringify([row.preview, row.snapshot]),
          removable: row.removable
        })
        if (row.removable) {
          removableWorkspaceKeys.push(key)
        }
      }
      const token = this.offers.issue(JSON.stringify([runtimeId, callerKey, id]), { record, rows })
      return {
        members: observed.map((row) => row.preview),
        review: {
          version: 1,
          runtimeId,
          token,
          workstreamId: id,
          workstreamName: record.name,
          removableWorkspaceKeys
        }
      }
    })
  }

  async accept(
    record: Workstream,
    runtimeId: string,
    callerKey: string,
    token: string,
    removeWorkspaceKeys: readonly string[]
  ): Promise<ReviewedMemberCheck> {
    const offer = this.offers.take(JSON.stringify([runtimeId, callerKey, record.id]), token)
    if (!offer) {
      throw new PublicRpcError(
        'conflict',
        'close_review_invalid',
        [],
        undefined,
        'This close review was not issued for this Workstream and caller, or is no longer current. Open a new review.'
      )
    }
    if (offer.record !== record) {
      stale()
    }
    if (
      new Set(removeWorkspaceKeys).size !== removeWorkspaceKeys.length ||
      removeWorkspaceKeys.some((key) => !offer.rows.get(key)?.removable)
    ) {
      throw new PublicRpcError(
        'conflict',
        'close_review_invalid_actions',
        [],
        undefined,
        'The selected workspaces are not removable in this review. Open a new review.'
      )
    }
    const checkMember: ReviewedMemberCheck = async (member) => {
      const row = await readCloseMember(member, this.readEvidence, true)
      const reviewed = offer.rows.get(member.workspaceKey)
      if (
        reviewed?.binding !== JSON.stringify([row.preview, row.snapshot]) ||
        reviewed.removable !== row.removable
      ) {
        stale()
      }
    }
    await Promise.all(record.members.map(checkMember))
    return checkMember
  }
}
