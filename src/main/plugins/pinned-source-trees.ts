import { createHash } from 'node:crypto'

const MAX_PINS = 512

/** One tree object of a workspace's repository, such as the files as a turn left them. */
export type PinnedSourceTree = {
  projectKey: string
  workspaceId: string
  tree: string
  /** The folder of the repository that holds the tree, when it lies inside the workspace. */
  repository?: string
}

/**
 * Trees this host resolved itself and lets plugins read through a source snapshot. A plugin only
 * ever holds the pin, so it can neither name a tree of its own nor learn which one it reads.
 */
export class PinnedSourceTrees {
  private readonly pins = new Map<string, PinnedSourceTree>()

  /** The same tree always gets the same pin, so an index of it is found again. */
  pin(pinned: PinnedSourceTree): string {
    const { projectKey, workspaceId, tree, repository } = pinned
    const pin = createHash('sha256')
      .update(`quirky.pinned-tree.1\0${projectKey}\0${workspaceId}\0${tree}`)
      .update(repository ? `\0${repository}` : '')
      .digest('hex')
    this.pins.delete(pin)
    this.pins.set(pin, pinned)
    for (const [oldest] of this.pins) {
      if (this.pins.size <= MAX_PINS) {
        break
      }
      this.pins.delete(oldest)
    }
    return pin
  }

  /** Null for a pin of another project or workspace, exactly as for one that never existed. */
  treeFor(
    pin: string,
    { projectKey, workspaceId }: Pick<PinnedSourceTree, 'projectKey' | 'workspaceId'>
  ): PinnedSourceTree | null {
    const pinned = this.pins.get(pin)
    return pinned?.projectKey === projectKey && pinned.workspaceId === workspaceId ? pinned : null
  }
}
