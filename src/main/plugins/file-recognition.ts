import { join } from 'node:path'
import { FILE_REFERENCE_LIMITS, type FileReference } from '../../shared/plugins/file-references'
import { sourceRelativePath } from '../../shared/plugins/source-snapshots'
import { linesAt, locateInWorkspace } from './file-reference-location'
import { addedPaths, relocated } from './file-relocation'
import {
  hasChanged,
  isSameItem,
  sight,
  type CheckedOut,
  type FileSighting,
  type FileSightings
} from './file-sighting'
import type { Inspected, LocalWorkspaces, Project, Workspace } from './plugin-file-references'
import { gitCheckedOut } from './source-git-objects'
import { sourcePathExclusion } from './source-path-exclusion'

/** Recognizing is an extra, so a slow repository must not use up the time for the answer itself. */
const RECOGNIZE_MS = 4000

type Checkout = { checkedOut: Promise<CheckedOut | null>; added: ReturnType<typeof addedPaths> }

/** Compares what is at a place now with what an earlier inspection saw there. */
export class FileRecognition {
  private readonly checkouts = new Map<string, Checkout>()
  private readonly signal: AbortSignal

  constructor(
    private readonly sightings: FileSightings,
    private readonly project: Project,
    private readonly workspaces: LocalWorkspaces,
    signal: AbortSignal
  ) {
    this.signal = AbortSignal.any([signal, AbortSignal.timeout(RECOGNIZE_MS)])
  }

  /** Without a clear sighting, the answer is what it was before this looked. */
  recognize(reference: FileReference, inspected: Inspected): Promise<Inspected> {
    return this.compare(reference, inspected).catch(() => inspected)
  }

  private async compare(reference: FileReference, inspected: Inspected): Promise<Inspected> {
    const { result, at } = inspected
    const known = reference.known
      ? await this.sightings.resolve(this.project, reference.known)
      : null
    if (!at) {
      const { state, reason } = result
      return known && ((state === 'missing' && !reason) || reason === 'replaced')
        ? this.explainAbsence(reference, inspected, known)
        : inspected
    }
    const workspace = at.workspaceId === undefined ? null : await this.workspaces(at.workspaceId)
    const now = await sight(
      at.absolutePath,
      result.item ?? 'file',
      {
        workspaceId: at.workspaceId ?? null,
        checkedOut: isLocal(workspace) ? await this.checkout(workspace).checkedOut : null
      },
      this.signal
    )
    const sighted = {
      ...result,
      ...(await this.seen(now, at.workspaceId === undefined ? at.absolutePath : at.path))
    }
    const differs = reference.lines ? result.state === 'changed' : known && hasChanged(known, now)
    if (!known || !differs) {
      return { at, result: sighted }
    }
    const change = { ...sighted, state: 'changed' as const }
    if (known.workspaceId !== now.workspaceId || isSameItem(known, now)) {
      return { at, result: reference.lines ? sighted : { ...change, reason: 'edited' } }
    }
    const moved = await this.movedFrom(reference, known)
    if (moved) {
      return { at, result: { ...change, reason: 'replaced', moved } }
    }
    if (reference.lines) {
      return { at, result: sighted }
    }
    const reason = isOtherBranch(known, now.checkedOut) ? 'branch' : 'rewritten'
    return { at, result: { ...change, reason } }
  }

  private async explainAbsence(
    reference: FileReference,
    inspected: Inspected,
    known: FileSighting
  ): Promise<Inspected> {
    const { result } = inspected
    const moved = await this.movedFrom(reference, known)
    if (moved) {
      return { result: { ...result, moved } }
    }
    const workspace = await this.knownWorkspace(known)
    return result.state === 'missing' &&
      workspace &&
      isOtherBranch(known, await this.checkout(workspace).checkedOut)
      ? { result: { ...result, reason: 'branch' } }
      : inspected
  }

  private async movedFrom(
    reference: FileReference,
    known: FileSighting
  ): Promise<Inspected['result']['moved']> {
    const { place, lines } = reference
    // The search starts beside the saved path, so one that leads out of the workspace has no start.
    if (place.kind === 'external' || !sourceRelativePath.safeParse(place.path).success) {
      return undefined
    }
    const workspace = await this.knownWorkspace(known)
    if (!workspace) {
      return undefined
    }
    const item = lines ? 'file' : (reference.item ?? 'file')
    const path = await relocated(
      workspace,
      { path: place.path, item },
      known,
      this.checkout(workspace).added,
      this.signal
    )
    if (path === null || path.length > FILE_REFERENCE_LIMITS.pathLength) {
      return undefined
    }
    const located = await locateInWorkspace(workspace.root, path)
    if (!('found' in located) || located.found.path !== path || located.found.item !== item) {
      return undefined
    }
    const checkedOut = await this.checkout(workspace).checkedOut
    const from = { workspaceId: workspace.id, checkedOut }
    const now = await sight(join(workspace.root, path), item, from, this.signal)
    if (!isSameItem(known, now)) {
      return undefined
    }
    const seen = { workspaceId: workspace.id, path, ...(await this.seen(now, path)) }
    if (!lines) {
      return hasChanged(known, now)
        ? { ...seen, state: 'changed', reason: 'edited' }
        : { ...seen, state: 'available' }
    }
    const read = await linesAt(workspace.root, path, lines, this.signal)
    if ('refusal' in read) {
      return undefined
    }
    const same = read.lines && (!lines.digest || read.lines.digest === lines.digest)
    return {
      ...seen,
      ...(same
        ? { state: 'available' as const }
        : { state: 'changed' as const, reason: 'lines' as const }),
      ...(read.lines ? { lines: read.lines } : {})
    }
  }

  private async seen(now: FileSighting, path: string) {
    // The seal hides a digest that would let a plugin check its guesses at a short secret.
    const seen = await this.sightings.issue(this.project, now)
    return now.revision && sourcePathExclusion(path) !== 'secret'
      ? { seen, revision: now.revision }
      : { seen }
  }

  /** The grant can have changed since the sighting, so only a workspace it covers now counts. */
  private async knownWorkspace(known: FileSighting): Promise<Workspace | null> {
    if (!known.workspaceId || !this.project.workspaceIds.includes(known.workspaceId)) {
      return null
    }
    const workspace = await this.workspaces(known.workspaceId)
    return isLocal(workspace) ? workspace : null
  }

  private checkout({ id, root, kind }: Workspace): Checkout {
    const known = this.checkouts.get(id) ?? {
      checkedOut: kind === 'git' ? gitCheckedOut(root, this.signal) : Promise.resolve(null),
      added: addedPaths(root, this.signal)
    }
    this.checkouts.set(id, known)
    return known
  }
}

const isLocal = (workspace: Awaited<ReturnType<LocalWorkspaces>> | null): workspace is Workspace =>
  workspace !== null && typeof workspace !== 'string'

const isOtherBranch = ({ checkedOut: before }: FileSighting, now: CheckedOut | null) =>
  before !== null && now !== null && before.ref !== now.ref
