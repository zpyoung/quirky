// The domains of a chat whose files only its specialists may change. A specialist works in a copy of
// its own and leaves a patch, so the files themselves show whether anything else wrote there. No tool
// hook could: a shell command or another program changes files without one.

import type { DelegatedProposal } from '../../../shared/delegation/delegated-task'
import type { VerificationItem } from '../../../shared/verification-checklist'
import { changedPaths, workspaceTree } from '../delegation/delegated-copies'
import type { ChatDelegation } from '../delegation/chat-delegation'
import { isUnder, type OwnedDomain, type OwnershipReview } from './ownership-review'
import type { OwnershipState } from './ownership-state'
import { exclusiveItem, unreadableItem } from './ownership-words'

/** What a chat's specialists left. Null where the chat can't hand work to one. */
export type Specialists = Pick<ChatDelegation, 'isolated' | 'proposals'>

/** The changed files under `roots` that hold something no specialist's edit left there. */
async function changedOutsideDelegation(
  workspace: string,
  { startTree, roots }: { startTree: string; roots: readonly string[] },
  proposals: readonly DelegatedProposal[]
): Promise<string[]> {
  const { tree: now } = await workspaceTree(workspace)
  const changed = (await changedPaths(workspace, startTree, now)).filter((path) =>
    isUnder(roots, path)
  )
  let unexplained = new Set(changed)
  for (const { tree, files } of proposals) {
    if (![...unexplained].some((path) => files.includes(path))) {
      continue
    }
    const differs = new Set(await changedPaths(workspace, tree, now))
    unexplained = new Set(
      [...unexplained].filter((path) => !files.includes(path) || differs.has(path))
    )
  }
  return [...unexplained]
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

  /** Only a person's exception, or the end of the change, lets other edits in again. */
  follow({ changeId: current, domains }: OwnershipReview): void {
    this.state.set({
      exclusive: this.state.now.exclusive.flatMap((claim) => {
        const changeId = claim.changeId ?? current
        const isExcepted = domains.some(
          ({ domain, coverage }) =>
            domain === claim.domain && coverage.by.some(({ kind }) => kind === 'exception')
        )
        return isExcepted || changeId !== current ? [] : [{ ...claim, changeId }]
      })
    })
  }

  async compare(): Promise<void> {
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
      isRead
        ? exclusiveItem(claim, this.outside.get(claim.domain) ?? null)
        : unreadableItem(claim, true)
    )
  }
}
