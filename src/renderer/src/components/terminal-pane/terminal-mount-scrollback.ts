import { resolveRootlessTerminalLayoutLeafId } from '../../../../shared/workspace-layout/terminal-pane-tree'
import type { TerminalLayoutSnapshot } from '../../../../shared/terminal-tab-types'
import { collectLeafIdsInOrder } from './terminal-layout-leaf-ids'

export type TerminalMountScrollbackSource = {
  layout: TerminalLayoutSnapshot
  localOnly: Record<string, string> | undefined
}

const pendingReads = new Map<string, Promise<string | null>>()

function readSnapshot(key: string, ref: string): Promise<string | null> {
  const pending = pendingReads.get(key)
  if (pending) {
    return pending
  }
  const read = Promise.resolve()
    .then(() => window.api.session.readTerminalScrollback({ ref }))
    .catch(() => null)
    .finally(() => pendingReads.delete(key))
  pendingReads.set(key, read)
  return read
}

/** Only the current mount may consume a read. The final check and commit share a turn. */
export function hydrateTerminalMountScrollback(
  ownerKey: string,
  getSource: () => TerminalMountScrollbackSource | null,
  commit: (
    source: TerminalMountScrollbackSource,
    snapshots?: ReadonlyMap<string, string | null>
  ) => void
): Promise<void> | undefined {
  const source = getSource()
  if (!source) {
    return
  }
  const refs = missingRefs(source)
  if (refs.length === 0) {
    commit(source)
    return
  }
  return hydrate(refs)

  async function hydrate(refs: [leafId: string, ref: string][]): Promise<void> {
    const snapshots = new Map<string, string | null>()
    while (true) {
      for (const [leafId, ref] of refs) {
        const current = getSource()
        if (!current) {
          return
        }
        if (
          !snapshots.has(ref) &&
          current.layout.scrollbackRefsByLeafId?.[leafId] === ref &&
          current.layout.buffersByLeafId?.[leafId] === undefined &&
          current.localOnly?.[leafId] === undefined
        ) {
          snapshots.set(ref, await readSnapshot(`${ownerKey}\0${ref}`, ref))
        }
      }
      const current = getSource()
      if (!current) {
        return
      }
      refs = missingRefs(current).filter(([, ref]) => !snapshots.has(ref))
      if (refs.length === 0) {
        commit(current, snapshots)
        return
      }
    }
  }
}

function missingRefs({
  layout,
  localOnly
}: TerminalMountScrollbackSource): [leafId: string, ref: string][] {
  const refs: [string, string][] = []
  for (const leafId in layout.scrollbackRefsByLeafId) {
    if (localOnly?.[leafId] === undefined && layout.buffersByLeafId?.[leafId] === undefined) {
      refs.push([leafId, layout.scrollbackRefsByLeafId[leafId]])
    }
  }
  return refs
}

export function resolveTerminalMountScrollback(
  { layout, localOnly }: TerminalMountScrollbackSource,
  retained: TerminalLayoutSnapshot,
  snapshots: ReadonlyMap<string, string | null> | undefined
): TerminalLayoutSnapshot {
  if (!retained.buffersByLeafId && !snapshots?.size) {
    return layout
  }
  const leaves = layout.root ? collectLeafIdsInOrder(layout.root) : []
  if (!layout.root) {
    const leafId = resolveRootlessTerminalLayoutLeafId(layout)
    if (leafId) {
      leaves.push(leafId)
    }
  }
  let buffers: Record<string, string> | undefined
  for (const leafId of leaves) {
    if (layout.buffersByLeafId?.[leafId] !== undefined || localOnly?.[leafId] !== undefined) {
      continue
    }
    const ref = layout.scrollbackRefsByLeafId?.[leafId]
    const retainedBuffer =
      retained.scrollbackRefsByLeafId?.[leafId] === undefined
        ? retained.buffersByLeafId?.[leafId]
        : undefined
    const buffer = ref === undefined ? retainedBuffer : snapshots?.get(ref)
    if (buffer !== undefined && buffer !== null) {
      buffers ??= { ...layout.buffersByLeafId }
      buffers[leafId] = buffer
    }
  }
  return buffers ? { ...layout, buffersByLeafId: buffers } : layout
}

export function removeRetainedTerminalScrollback(
  layout: TerminalLayoutSnapshot,
  leafId: string
): TerminalLayoutSnapshot {
  if (layout.buffersByLeafId?.[leafId] === undefined) {
    return layout
  }
  const { [leafId]: _removed, ...buffersByLeafId } = layout.buffersByLeafId
  const { buffersByLeafId: _prior, ...rest } = layout
  return Object.keys(buffersByLeafId).length > 0 ? { ...rest, buffersByLeafId } : rest
}
