// The domains of a chat whose files only its specialists may change. A specialist works in a copy of
// its own and leaves a patch, so the files themselves show whether anything else wrote there. No tool
// hook could: a shell command or another program changes files without one.

import type { DelegatedProposal } from '../../../shared/delegation/delegated-task'
import type { VerificationItem } from '../../../shared/verification-checklist'
import { changedContents, workspaceTree } from '../delegation/delegated-copies'
import type { ChatDelegation } from '../delegation/chat-delegation'
import { isUnder, type OwnedDomain, type OwnershipReview } from './ownership-review'
import type { OwnershipState } from './ownership-state'
import { exclusiveItem } from './ownership-words'

/** What a chat's specialists left. Null where the chat can't hand work to one. */
export type Specialists = Pick<ChatDelegation, 'isolated' | 'proposals'>

type Contents = ReadonlyMap<string, string>
const AS_CLAIMED = 'as claimed'

/** The changed files under `roots` that hold something no specialist's edit left there. An edit counts
 *  only where it began with what the claim began with or with what another edit that counts left:
 *  a specialist's copy also holds whatever else was in the file, and hands it back as its own. */
async function changedOutsideDelegation(
  workspace: string,
  { startTree, roots }: { startTree: string; roots: readonly string[] },
  proposals: readonly DelegatedProposal[]
): Promise<string[]> {
  const { tree: now } = await workspaceTree(workspace)
  const changed = [...(await changedContents(workspace, startTree, now))].filter(([path]) =>
    isUnder(roots, path)
  )
  const edits: { files: readonly string[]; before: Contents; after: Contents }[] = []
  for (const { base, tree, files } of proposals) {
    if (changed.some(([path]) => files.includes(path))) {
      const before = await changedContents(workspace, startTree, base)
      edits.push({ files, before, after: await changedContents(workspace, startTree, tree) })
    }
  }
  return changed.flatMap(([path, held]) => {
    const steps = edits.filter(({ files }) => files.includes(path))
    const counts = new Set([AS_CLAIMED])
    let known = 0
    while (known < counts.size) {
      known = counts.size
      for (const { before, after } of steps) {
        if (counts.has(before.get(path) ?? AS_CLAIMED)) {
          counts.add(after.get(path) ?? AS_CLAIMED)
        }
      }
    }
    return counts.has(held) ? [] : [path]
  })
}

export class ExclusiveDomains {
  /** What else changed a domain's files; null when they couldn't be compared. */
  private outside = new Map<string, string[] | null>()

  constructor(
    private readonly state: OwnershipState,
    private readonly deps: {
      folder: () => Promise<string | null>
      delegation: () => Specialists | null
      warn: (message: string, error: unknown) => void
    }
  ) {}

  has(id: string): boolean {
    return this.state.now.exclusive.some(({ domain }) => domain === id)
  }

  /** Answers why the host couldn't keep other edits out, or null once it does. */
  async claim(
    { domain, label, roots }: OwnedDomain,
    changeId: string | null
  ): Promise<string | null> {
    const isolated = (await this.deps.delegation()?.isolated()) ?? {
      refusal: 'this chat can’t hand work to a specialist. Delegation has to be on for it.'
    }
    if ('refusal' in isolated) {
      return isolated.refusal
    }
    const claim = { domain, label, roots, startTree: isolated.tree, changeId }
    this.state.set({ exclusive: [...this.state.now.exclusive, claim] })
    return null
  }

  /** Only a person lets other edits in again, with an exception or by closing the change. */
  follow({ changeId, domains }: OwnershipReview): void {
    this.state.set({
      exclusive: this.state.now.exclusive.flatMap((claim) => {
        const isExcepted = domains.some(
          ({ domain, coverage }) =>
            domain === claim.domain && coverage.by.some(({ kind }) => kind === 'exception')
        )
        return isExcepted ? [] : [{ ...claim, changeId: claim.changeId ?? changeId }]
      })
    })
  }

  /** The agent can close its change too, so a claim outlives one that no person closed. */
  async carryOver(
    current: string,
    /** Null while nobody can say. */
    closedByPerson: (changeId: string) => Promise<boolean | null>
  ): Promise<void> {
    const earlier = new Set(this.state.now.exclusive.map(({ changeId }) => changeId ?? current))
    earlier.delete(current)
    for (const ended of earlier) {
      const isReleased = await closedByPerson(ended)
      if (isReleased !== null) {
        this.state.set({
          exclusive: this.state.now.exclusive.flatMap((claim) =>
            claim.changeId !== ended ? [claim] : isReleased ? [] : [{ ...claim, changeId: current }]
          )
        })
      }
    }
  }

  async compare(): Promise<void> {
    this.outside = new Map()
    const { exclusive } = this.state.now
    const folder = exclusive.length > 0 ? await this.deps.folder() : null
    const proposals = this.deps.delegation()?.proposals() ?? []
    const compared = await Promise.all(
      exclusive.map(async (claim) => {
        const outside =
          folder === null
            ? null
            : await changedOutsideDelegation(folder, claim, proposals).catch((error: unknown) => {
                this.deps.warn('comparing a domain with its specialists’ edits failed', error)
                return null
              })
        return [claim.domain, outside] as const
      })
    )
    this.outside = new Map(compared)
  }

  items(isRead: boolean): VerificationItem[] {
    return this.state.now.exclusive.map((claim) =>
      exclusiveItem(claim, isRead ? (this.outside.get(claim.domain) ?? null) : 'being read')
    )
  }
}
