import {
  isValidTagName,
  normalizeTagName,
  sortTagNames,
  type WorktreeTag,
  type WorktreeTagColor
} from '../../../shared/worktree-tags/worktree-tag-types'
import type { StoreRuntimeState } from './store-runtime-state'
import type { WriteSchedulingOperations } from './write-scheduling'
import { scheduleSave } from './write-scheduling'

type WorktreeTagRuntime = Pick<StoreRuntimeState, 'state'>

const worktreeTagPersistenceContext = Symbol('WorktreeTagPersistence')
type WorktreeTagPersistenceContext = {
  runtime: WorktreeTagRuntime
  scheduling: WriteSchedulingOperations
}

type TagAssignment = { add?: readonly string[]; remove?: readonly string[] }
type TaggedRecord = { tags?: string[] }

function catalogOf(context: WorktreeTagPersistenceContext): Record<string, WorktreeTag> {
  return (context.runtime.state.worktreeTags ??= {})
}

// tag keys are user text: '__proto__' must act as a plain key, never reach the prototype
function readTag(catalog: Record<string, WorktreeTag>, key: string): WorktreeTag | undefined {
  return Object.hasOwn(catalog, key) ? catalog[key] : undefined
}

function writeTag(catalog: Record<string, WorktreeTag>, key: string, tag: WorktreeTag): void {
  Object.defineProperty(catalog, key, {
    value: tag,
    enumerable: true,
    writable: true,
    configurable: true
  })
}

/** Every record that can carry tags on this host. Metadata rows may share one object across maps. */
function taggedRecords(context: WorktreeTagPersistenceContext): TaggedRecord[] {
  const { state } = context.runtime
  return [
    ...Object.values(state.worktreeMeta),
    ...Object.values(state.worktreeMetaByIdentity ?? {}),
    ...(state.folderWorkspaces ?? []),
    ...state.repos,
    ...(state.projectGroups ?? [])
  ]
}

/** Returns how many distinct records changed. */
function rewriteAssignments(
  context: WorktreeTagPersistenceContext,
  rewrite: (tags: string[]) => string[]
): number {
  let changed = 0
  const seen = new Set<TaggedRecord>()
  for (const record of taggedRecords(context)) {
    if (seen.has(record) || !record.tags) {
      continue
    }
    seen.add(record)
    const before = record.tags
    const unique = new Map<string, string>()
    for (const tag of rewrite(before)) {
      unique.set(normalizeTagName(tag), tag)
    }
    const after = sortTagNames([...unique.values()])
    if (after.length === before.length && after.every((tag, index) => tag === before[index])) {
      continue
    }
    changed += 1
    if (after.length === 0) {
      delete record.tags
    } else {
      record.tags = after
    }
  }
  return changed
}

export class WorktreeTagPersistence {
  readonly [worktreeTagPersistenceContext]: WorktreeTagPersistenceContext

  constructor(runtime: WorktreeTagRuntime, scheduling: WriteSchedulingOperations) {
    this[worktreeTagPersistenceContext] = { runtime, scheduling }
  }

  listWorktreeTags(): WorktreeTag[] {
    return Object.values(catalogOf(this[worktreeTagPersistenceContext]))
      .map((tag) => ({ ...tag }))
      .sort((left, right) => left.name.localeCompare(right.name))
  }

  createWorktreeTag(name: string, color?: WorktreeTagColor | null): WorktreeTag {
    const context = this[worktreeTagPersistenceContext]
    if (!isValidTagName(name)) {
      throw new Error('invalid_tag_name')
    }
    const catalog = catalogOf(context)
    const key = normalizeTagName(name)
    if (readTag(catalog, key)) {
      throw new Error('tag_exists')
    }
    const tag: WorktreeTag = { name: name.trim(), color: color ?? null, createdAt: Date.now() }
    writeTag(catalog, key, tag)
    scheduleSave(context.scheduling)
    return { ...tag }
  }

  /** Rename and recolor in one save. Renaming onto an existing name merges, and the target keeps its color. */
  updateWorktreeTag(
    name: string,
    update: { newName?: string; color?: WorktreeTagColor | null }
  ): WorktreeTag {
    const context = this[worktreeTagPersistenceContext]
    const catalog = catalogOf(context)
    const oldKey = normalizeTagName(name)
    const existing = readTag(catalog, oldKey)
    if (!existing) {
      throw new Error('tag_not_found')
    }
    if (update.newName !== undefined && !isValidTagName(update.newName)) {
      throw new Error('invalid_tag_name')
    }
    let result: WorktreeTag = existing
    if (update.newName === undefined) {
      if (update.color !== undefined) {
        existing.color = update.color
      }
    } else {
      const newKey = normalizeTagName(update.newName)
      const merged = newKey === oldKey ? undefined : readTag(catalog, newKey)
      delete catalog[oldKey]
      if (merged) {
        result = merged
      } else {
        result = {
          name: update.newName.trim(),
          color: update.color === undefined ? existing.color : update.color,
          createdAt: existing.createdAt
        }
        writeTag(catalog, newKey, result)
      }
      const displayName = result.name
      rewriteAssignments(context, (tags) =>
        tags.map((tag) => (normalizeTagName(tag) === oldKey ? displayName : tag))
      )
    }
    scheduleSave(context.scheduling)
    return { ...result }
  }

  /** Removes the tag from the catalog and from every assignment; an unknown name is a no-op. */
  deleteWorktreeTag(name: string): { removedFrom: number } {
    const context = this[worktreeTagPersistenceContext]
    const catalog = catalogOf(context)
    const key = normalizeTagName(name)
    const hadTag = Boolean(readTag(catalog, key))
    delete catalog[key]
    const removedFrom = rewriteAssignments(context, (tags) =>
      tags.filter((tag) => normalizeTagName(tag) !== key)
    )
    if (hadTag || removedFrom > 0) {
      scheduleSave(context.scheduling)
    }
    return { removedFrom }
  }

  /**
   * The tags a record holds after applying `change`. Unknown names in `add` join the catalog grey,
   * and a name in both lists is removed. Applying the same change twice gives the same result.
   */
  assignWorktreeTags(current: readonly string[] | undefined, change: TagAssignment): string[] {
    const context = this[worktreeTagPersistenceContext]
    const catalog = catalogOf(context)
    const add = change.add ?? []
    const remove = change.remove ?? []
    for (const name of [...add, ...remove]) {
      if (!isValidTagName(name)) {
        throw new Error('invalid_tag_name')
      }
    }
    const removedKeys = new Set(remove.map(normalizeTagName))
    const next = new Map<string, string>()
    for (const tag of current ?? []) {
      next.set(normalizeTagName(tag), tag)
    }
    let catalogChanged = false
    for (const name of add) {
      const key = normalizeTagName(name)
      if (removedKeys.has(key)) {
        continue
      }
      let entry = readTag(catalog, key)
      if (!entry) {
        entry = { name: name.trim(), color: null, createdAt: Date.now() }
        writeTag(catalog, key, entry)
        catalogChanged = true
      }
      next.set(key, entry.name)
    }
    for (const key of removedKeys) {
      next.delete(key)
    }
    if (catalogChanged) {
      scheduleSave(context.scheduling)
    }
    return sortTagNames([...next.values()])
  }
}
