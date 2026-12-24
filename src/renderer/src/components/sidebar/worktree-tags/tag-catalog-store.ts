import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import { useAppStore } from '@/store'
import { callRuntimeRpc } from '@/runtime/runtime-rpc-client'
import type { AppState } from '@/store/types'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import { folderWorkspaceToWorktree } from '../../../../../shared/folder-workspace-worktree'
import { parseExecutionHostId } from '../../../../../shared/execution-host'
import { WORKTREE_TAGS_RUNTIME_CAPABILITY } from '../../../../../shared/worktree-runtime-capabilities'
import {
  isValidTagName,
  normalizeTagName,
  type WorktreeTag,
  type WorktreeTagColor,
  type WorktreeTagMutation
} from '../../../../../shared/worktree-tags/worktree-tag-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  PENDING_TAG_OP_MAX_AGE_MS,
  type PendingTagCatalogOp
} from '../../../../../shared/workspace-view/workspace-view-ui'
import { renameTagInViews } from '../workspace-views/rename-tag-in-views'
import { LOCAL_TAG_HOST_KEY, mergeTagCatalogs, type MergedTag } from './merge-tag-catalogs'

type TagCatalogState = {
  tagsByHost: Readonly<Record<string, readonly WorktreeTag[]>>
}

export const useTagCatalogStore = create<TagCatalogState>(() => ({ tagsByHost: {} }))

function targetFor(hostKey: string): RuntimeClientTarget {
  return hostKey === LOCAL_TAG_HOST_KEY
    ? { kind: 'local' }
    : { kind: 'environment', environmentId: hostKey }
}

/** The hosts that can hold tags: this app, and each paired server that advertises tag support. */
function tagCapableHostKeys(
  state: Pick<AppState, 'runtimeEnvironments' | 'runtimeStatusByEnvironmentId'>
): string[] {
  const keys = [LOCAL_TAG_HOST_KEY]
  for (const environment of state.runtimeEnvironments) {
    const capabilities = state.runtimeStatusByEnvironmentId.get(environment.id)?.status
      ?.capabilities
    if (capabilities?.includes(WORKTREE_TAGS_RUNTIME_CAPABILITY) === true) {
      keys.push(environment.id)
    }
  }
  return keys
}

function setHostTags(hostKey: string, tags: readonly WorktreeTag[]): void {
  useTagCatalogStore.setState((state) => ({
    tagsByHost: { ...state.tagsByHost, [hostKey]: tags }
  }))
}

async function listHostTags(hostKey: string): Promise<readonly WorktreeTag[] | null> {
  try {
    const result = await callRuntimeRpc<{ tags: WorktreeTag[] }>(
      targetFor(hostKey),
      'worktreeTag.list',
      {}
    )
    return result.tags
  } catch {
    // method_not_found and forbidden both mean this host has no tags to offer.
    return null
  }
}

function isTagNotFound(error: unknown): boolean {
  return error instanceof Error && error.message.includes('tag_not_found')
}

async function applyOpToHost(hostKey: string, op: PendingTagCatalogOp): Promise<boolean> {
  const target = targetFor(hostKey)
  try {
    if (op.op === 'delete') {
      await callRuntimeRpc(target, 'worktreeTag.delete', { name: op.name })
    } else if (op.op === 'rename') {
      await callRuntimeRpc(target, 'worktreeTag.update', { name: op.name, newName: op.newName })
    } else {
      await callRuntimeRpc(target, 'worktreeTag.update', { name: op.name, color: op.color ?? null })
    }
    return true
  } catch (error) {
    return isTagNotFound(error)
  }
}

function recordOp(op: PendingTagCatalogOp): void {
  const { pendingTagCatalogOps, setPendingTagCatalogOps } = useAppStore.getState()
  setPendingTagCatalogOps([...pendingTagCatalogOps, op])
}

function markOpApplied(op: PendingTagCatalogOp, hostKey: string): void {
  const { pendingTagCatalogOps, setPendingTagCatalogOps } = useAppStore.getState()
  setPendingTagCatalogOps(
    pendingTagCatalogOps.map((candidate) =>
      candidate === op || (candidate.at === op.at && candidate.name === op.name)
        ? {
            ...candidate,
            appliedHostIds: [...new Set([...(candidate.appliedHostIds ?? []), hostKey])]
          }
        : candidate
    )
  )
}

function isOpExpired(op: PendingTagCatalogOp, now: number): boolean {
  return now - op.at > PENDING_TAG_OP_MAX_AGE_MS
}

/**
 * Brings one host up to date with the renames, recolors and deletes made while it was away. Ops
 * run in the order they were made, each against the names the host holds after the ones before
 * it, so a recolor of a renamed tag reaches a host that still spells the old name. An op replays
 * at most once per host and never once it is past its retention. When an op fails, the later ops
 * on the same tag, and on every name a held-back rename would reach, wait for the next refresh, so a failed
 * recolor is retried before a rename can leave it pointing at a name the host no longer has.
 */
async function replayPendingOps(hostKey: string, hostTags: readonly WorktreeTag[]): Promise<void> {
  const names = new Set(hostTags.map((tag) => normalizeTagName(tag.name)))
  const now = Date.now()
  const ops = useAppStore.getState().pendingTagCatalogOps
  const stalled = new Set<string>()
  for (const op of ops) {
    if (op.appliedHostIds?.includes(hostKey) || isOpExpired(op, now)) {
      continue
    }
    const key = normalizeTagName(op.name)
    const held = stalled.has(key)
    if (!held && !names.has(key)) {
      continue
    }
    if (!held && (await applyOpToHost(hostKey, op))) {
      markOpApplied(op, hostKey)
      if (op.op === 'delete') {
        names.delete(key)
      } else if (op.op === 'rename' && op.newName !== undefined) {
        names.delete(key)
        names.add(normalizeTagName(op.newName))
        // Why only the first host: views already follow a rename any host took.
        if (!op.appliedHostIds?.length) {
          renameTagInViews(op.name, op.newName)
        }
      }
    } else {
      stalled.add(key)
      if (op.op === 'rename' && op.newName !== undefined) {
        stalled.add(normalizeTagName(op.newName))
      }
    }
  }
}

let refreshInFlight: Promise<void> | null = null

/** Re-reads every tag-capable host's catalog, replaying owed catalog ops to each. */
export function refreshTagCatalog(): Promise<void> {
  refreshInFlight ??= (async () => {
    const hostKeys = tagCapableHostKeys(useAppStore.getState())
    await Promise.all(
      hostKeys.map(async (hostKey) => {
        const tags = await listHostTags(hostKey)
        if (!tags) {
          return
        }
        setHostTags(hostKey, tags)
        const owed = useAppStore.getState().pendingTagCatalogOps.length > 0
        if (owed) {
          await replayPendingOps(hostKey, tags)
          const refreshed = await listHostTags(hostKey)
          if (refreshed) {
            setHostTags(hostKey, refreshed)
          }
        }
      })
    )
    const known = new Set(hostKeys)
    useTagCatalogStore.setState((state) => ({
      tagsByHost: Object.fromEntries(
        Object.entries(state.tagsByHost).filter(([hostKey]) => known.has(hostKey))
      )
    }))
  })().finally(() => {
    refreshInFlight = null
  })
  return refreshInFlight
}

const WAKE_REFRESH_MIN_INTERVAL_MS = 10_000
let lastWakeRefreshAt = Number.NEGATIVE_INFINITY

/**
 * Re-reads the catalogs when the window comes back to the foreground, to catch edits a paired host
 * made while no push reached this app. Returns null when the last wake refresh was under 10s ago.
 */
export function refreshTagCatalogOnWake(now: number = Date.now()): Promise<void> | null {
  if (now - lastWakeRefreshAt < WAKE_REFRESH_MIN_INTERVAL_MS) {
    return null
  }
  lastWakeRefreshAt = now
  return refreshTagCatalog()
}

export function selectMergedTags(state: TagCatalogState): MergedTag[] {
  return mergeTagCatalogs(
    Object.entries(state.tagsByHost).map(([hostKey, tags]) => ({ hostKey, tags }))
  )
}

let mergedCache: { source: TagCatalogState['tagsByHost']; merged: MergedTag[] } | null = null

/** The merged catalog, one array per catalog change so a selector subscription stays stable. */
export function getMergedTags(): MergedTag[] {
  const { tagsByHost } = useTagCatalogStore.getState()
  if (mergedCache?.source !== tagsByHost) {
    mergedCache = { source: tagsByHost, merged: selectMergedTags(useTagCatalogStore.getState()) }
  }
  return mergedCache.merged
}

/** Every tag across the connected hosts, by name. */
export function useMergedTagCatalog(): MergedTag[] {
  useTagCatalogStore((state) => state.tagsByHost)
  return getMergedTags()
}

/**
 * Whether every connected tag-capable host's catalog has answered, so a view can tell a deleted
 * tag from one a pending or failed host has not listed yet.
 */
export function isTagCatalogComplete(
  tagsByHost: TagCatalogState['tagsByHost'],
  hostKeys: readonly string[]
): boolean {
  return hostKeys.every((hostKey) => tagsByHost[hostKey] !== undefined)
}

export function useTagCatalogLoaded(): boolean {
  const tagsByHost = useTagCatalogStore((state) => state.tagsByHost)
  const runtimeEnvironments = useAppStore((state) => state.runtimeEnvironments)
  const runtimeStatusByEnvironmentId = useAppStore((state) => state.runtimeStatusByEnvironmentId)
  return useMemo(
    () =>
      isTagCatalogComplete(
        tagsByHost,
        tagCapableHostKeys({ runtimeEnvironments, runtimeStatusByEnvironmentId })
      ),
    [tagsByHost, runtimeEnvironments, runtimeStatusByEnvironmentId]
  )
}

let askedAboutUnknownKeys = new Set<string>()

/**
 * Refreshes the catalog when a worktree row carries a tag no host catalog lists yet, as happens
 * when the CLI or another client tags a workspace. Each unknown name triggers one refresh, so a
 * tag that stays unlisted cannot loop.
 */
export function refreshForUnlistedRowTags(
  rows: readonly Pick<Worktree, 'tags'>[]
): Promise<void> | null {
  const listed = new Set(
    Object.values(useTagCatalogStore.getState().tagsByHost).flatMap((tags) =>
      tags.map((tag) => normalizeTagName(tag.name))
    )
  )
  const unlisted = new Set<string>()
  for (const row of rows) {
    for (const name of row.tags ?? []) {
      const key = normalizeTagName(name)
      if (key && !listed.has(key)) {
        unlisted.add(key)
      }
    }
  }
  const unasked = [...unlisted].some((key) => !askedAboutUnknownKeys.has(key))
  askedAboutUnknownKeys = unlisted
  return unasked ? refreshTagCatalog() : null
}

/**
 * Keeps the catalog current as paired servers connect, so a reconnecting host gets its owed ops,
 * as rows arrive carrying tags another client created, when this host's catalog changes through
 * the CLI (the main process announces it as repos:changed), and when the window regains focus.
 */
export function useTagCatalogSync(): void {
  const runtimeEnvironments = useAppStore((state) => state.runtimeEnvironments)
  const runtimeStatusByEnvironmentId = useAppStore((state) => state.runtimeStatusByEnvironmentId)
  const worktreesByRepo = useAppStore((state) => state.worktreesByRepo)
  const folderWorkspaces = useAppStore((state) => state.folderWorkspaces)
  const tagsByHost = useTagCatalogStore((state) => state.tagsByHost)
  useEffect(() => {
    void refreshTagCatalog()
  }, [runtimeEnvironments, runtimeStatusByEnvironmentId])
  useEffect(() => {
    if (Object.keys(tagsByHost).length === 0) {
      return
    }
    void refreshForUnlistedRowTags([
      ...Object.values(worktreesByRepo).flat(),
      ...(folderWorkspaces ?? []).map(folderWorkspaceToWorktree)
    ])
  }, [worktreesByRepo, folderWorkspaces, tagsByHost])
  useEffect(() => {
    const offReposChanged = window.api.repos.onChanged(() => {
      void refreshTagCatalog()
    })
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') {
        void refreshTagCatalogOnWake()
      }
    }
    const onFocus = (): void => {
      void refreshTagCatalogOnWake()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onFocus)
    return () => {
      offReposChanged()
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onFocus)
    }
  }, [])
}

/** Why a tag write failed; callers pick the user-facing wording, and `message` carries the host's own. */
export type TagWriteFailureCode =
  | 'invalid_tag_name'
  | 'unsupported_host'
  | 'host_unreachable'
  | 'write_failed'

export type TagWriteResult =
  | { ok: true }
  | { ok: false; code: TagWriteFailureCode; message?: string }

function failure(error: unknown): TagWriteResult {
  return {
    ok: false,
    code: 'write_failed',
    message: error instanceof Error ? error.message : String(error)
  }
}

/** Creates a tag on this app's own host; an existing name (any casing) is left as is. */
export async function createTag(
  name: string,
  color: WorktreeTagColor | null = null
): Promise<TagWriteResult> {
  if (!isValidTagName(name)) {
    return { ok: false, code: 'invalid_tag_name' }
  }
  try {
    await callRuntimeRpc(targetFor(LOCAL_TAG_HOST_KEY), 'worktreeTag.create', { name, color })
  } catch (error) {
    if (!(error instanceof Error && error.message.includes('tag_exists'))) {
      return failure(error)
    }
  }
  await refreshTagCatalog()
  return { ok: true }
}

async function fanOutToHostsHolding(
  name: string,
  op: PendingTagCatalogOp
): Promise<TagWriteResult> {
  const key = normalizeTagName(name)
  const { tagsByHost } = useTagCatalogStore.getState()
  const applied: string[] = []
  let firstFailure: TagWriteResult | null = null
  for (const hostKey of tagCapableHostKeys(useAppStore.getState())) {
    const holds = tagsByHost[hostKey]?.some((tag) => normalizeTagName(tag.name) === key) === true
    if (!holds) {
      continue
    }
    if (await applyOpToHost(hostKey, op)) {
      applied.push(hostKey)
    } else {
      firstFailure ??= { ok: false, code: 'host_unreachable', message: hostKey }
    }
  }
  recordOp({ ...op, appliedHostIds: applied })
  if (op.newName !== undefined && applied.length > 0) {
    renameTagInViews(name, op.newName)
  }
  await refreshTagCatalog()
  return firstFailure ?? { ok: true }
}

export function renameTag(name: string, newName: string): Promise<TagWriteResult> {
  if (!isValidTagName(newName)) {
    return Promise.resolve({ ok: false, code: 'invalid_tag_name' })
  }
  return fanOutToHostsHolding(name, { op: 'rename', name, newName, at: Date.now() })
}

export function recolorTag(name: string, color: WorktreeTagColor | null): Promise<TagWriteResult> {
  return fanOutToHostsHolding(name, { op: 'recolor', name, color, at: Date.now() })
}

/** Removes the tag from every worktree on every connected host. */
export function deleteTag(name: string): Promise<TagWriteResult> {
  return fanOutToHostsHolding(name, { op: 'delete', name, at: Date.now() })
}

/** Whether the host that owns this row can tag it; a row from an older host carries no `tags`. */
export function worktreeSupportsTags(worktree: Pick<Worktree, 'tags'>): boolean {
  return worktree.tags !== undefined
}

function nextTagNames(current: readonly string[], change: WorktreeTagMutation): string[] {
  const removed = new Set((change.removeTags ?? []).map(normalizeTagName))
  const kept = new Map<string, string>()
  for (const name of [...current, ...(change.addTags ?? [])]) {
    const key = normalizeTagName(name)
    if (key && !removed.has(key) && !kept.has(key)) {
      kept.set(key, name.trim())
    }
  }
  return [...kept.values()].sort((left, right) => left.localeCompare(right))
}

/**
 * Adds and removes tags on one worktree or folder workspace, on the host that owns it. A name the
 * host does not know is created there grey; the merged color is then pushed to it so one tag
 * reads the same on every host.
 */
export async function assignWorktreeTags(
  worktree: Pick<Worktree, 'id' | 'hostId' | 'tags'>,
  change: WorktreeTagMutation
): Promise<TagWriteResult> {
  if (!worktreeSupportsTags(worktree)) {
    return { ok: false, code: 'unsupported_host' }
  }
  const updates: Parameters<AppState['updateWorktreeMeta']>[1] & WorktreeTagMutation = {
    tags: nextTagNames(worktree.tags ?? [], change),
    ...(change.addTags?.length ? { addTags: change.addTags } : {}),
    ...(change.removeTags?.length ? { removeTags: change.removeTags } : {})
  }
  const result = await useAppStore
    .getState()
    .updateWorktreeMeta(
      worktree.id,
      updates,
      worktree.hostId ? { executionHostId: worktree.hostId } : undefined
    )
  if (!result.ok) {
    return { ok: false, code: 'write_failed', message: result.error }
  }
  await publishAssignedTags(worktree.hostId, change.addTags ?? [])
  return { ok: true }
}

/** Lists names a host just learned from an assignment, then gives it their merged colors. */
export async function publishAssignedTags(
  hostId: Worktree['hostId'],
  names: readonly string[]
): Promise<void> {
  await refreshTagCatalog()
  await pushMergedColorsToHost(hostId, names)
}

async function pushMergedColorsToHost(
  hostId: Worktree['hostId'],
  addedNames: readonly string[]
): Promise<void> {
  const host = parseExecutionHostId(hostId)
  if (host?.kind !== 'runtime' || addedNames.length === 0) {
    return
  }
  const { tagsByHost } = useTagCatalogStore.getState()
  for (const name of addedNames) {
    const merged = getMergedTags().find((tag) => tag.key === normalizeTagName(name))
    const hostCopy = tagsByHost[host.environmentId]?.find(
      (tag) => normalizeTagName(tag.name) === merged?.key
    )
    if (merged && merged.color !== null && hostCopy && hostCopy.color !== merged.color) {
      await applyOpToHost(host.environmentId, {
        op: 'recolor',
        name: merged.name,
        color: merged.color,
        at: 0
      })
    }
  }
}

/** Applies one change to several worktrees at once, for the bulk bar. */
export async function assignTagsToWorktrees(
  worktrees: readonly Pick<Worktree, 'id' | 'hostId' | 'tags'>[],
  change: WorktreeTagMutation
): Promise<TagWriteResult> {
  const results = await Promise.all(
    worktrees.filter(worktreeSupportsTags).map((worktree) => assignWorktreeTags(worktree, change))
  )
  return results.find((result) => !result.ok) ?? { ok: true }
}
