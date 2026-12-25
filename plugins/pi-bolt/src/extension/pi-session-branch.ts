import type { PiHookContext } from '@quirky/plugin-sdk/harness-bridge'

type SessionTree = PiHookContext['sessionManager']

const TRUNK = 'main'
const NEARBY_ENTRIES = 256

/** Names the conversation branch Pi is on: the trunk, or the entry where it left an older one. */
export class PiSessionBranch {
  private known: { leaf: string; branch: string } | null = null

  current(): string {
    return this.known?.branch ?? TRUNK
  }

  /** Pi moved to another entry, so the last one says nothing about where it is now. */
  moved(): void {
    this.known = null
  }

  follow(tree: SessionTree): void {
    const leaf = tree.getLeafId()
    if (leaf !== null && leaf !== this.known?.leaf) {
      const branch = this.continues(tree, leaf) ? this.current() : branchOf(tree, leaf)
      this.known = { leaf, branch }
    }
  }

  private continues(tree: SessionTree, leaf: string): boolean {
    let at: string | null = leaf
    for (let step = 0; this.known && at !== null && step < NEARBY_ENTRIES; step += 1) {
      if (at === this.known.leaf) {
        return true
      }
      at = tree.getEntry(at)?.parentId ?? null
    }
    return false
  }
}

function branchOf(tree: SessionTree, leaf: string): string {
  const parents = new Map<string, string | null>()
  const firstChildren = new Map<string | null, string>()
  for (const { id, parentId } of tree.getEntries()) {
    parents.set(id, parentId)
    if (!firstChildren.has(parentId)) {
      firstChildren.set(parentId, id)
    }
  }
  let at: string | null | undefined = leaf
  while (typeof at === 'string' && parents.has(at)) {
    const parent: string | null = parents.get(at) ?? null
    if (firstChildren.get(parent) !== at) {
      return at
    }
    at = parent
  }
  return TRUNK
}
