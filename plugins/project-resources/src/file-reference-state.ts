import type { FileReference, FileReferenceInspection } from '@quirky/plugin-sdk'
import type { ResourceContext } from './approved-projects'
import { ReferenceRefusal } from './reference-refusal'
import { normalizeRelativePath } from './relative-path'
import type { ResourceSource } from './resource-entry'
import type { FileTarget, ResourceTarget } from './resource-target'
import type { Sighting } from './store/resource-store'

export type FileSource = Extract<
  ResourceSource,
  { kind: 'project-path' | 'workspace-path' | 'external-item' }
>

export const isFile = (source: ResourceSource): source is FileSource =>
  ['project-path', 'workspace-path', 'external-item'].includes(source.kind)

/** What the owning host is asked about. Null when the saved place can't be named any more. */
export function referenceTo(
  file: FileSource | FileTarget,
  sighting: string | null = null
): FileReference | null {
  const known = sighting === null ? {} : { known: sighting }
  if (file.kind === 'external-item') {
    const { handle, item } = file
    return handle === undefined ? null : { place: { kind: 'external', handle }, item, ...known }
  }
  const { item, lines } = file
  const path = normalizeRelativePath(file.path)
  const saved = { ...(item ? { item } : {}), ...(lines ? { lines } : {}), ...known }
  if (file.kind === 'project-path') {
    return { place: { kind: 'project', path }, ...saved }
  }
  const { workspaceKey: workspaceId } = file
  return workspaceId === undefined
    ? null
    : { place: { kind: 'workspace', workspaceId, path }, ...saved }
}

export function fileRefusal({
  reason
}: Pick<FileReferenceInspection, 'reason'> = {}): ReferenceRefusal {
  switch (reason) {
    case 'lines':
      return new ReferenceRefusal('lines_changed')
    case 'too_large':
      return new ReferenceRefusal('lines_too_large')
    case 'secret':
      return new ReferenceRefusal('lines_secret')
    default:
      return new ReferenceRefusal('file_unavailable')
  }
}

/** What the owning host says about a file the user chose. A refusal is an answer, not an error. */
export async function inspectTarget(
  { fileReferences }: ResourceContext,
  { projectKey, target }: { projectKey: string; target: ResourceTarget }
): Promise<Sighting & { refusal: ReferenceRefusal | null }> {
  const unseen = { refusal: null, sighting: null, revision: null }
  // A path without an item is only a path, whatever is there.
  if (!('item' in target) || target.item === undefined) {
    return unseen
  }
  const reference = referenceTo(target)
  if (!reference) {
    return unseen
  }
  const [result] = (await fileReferences.inspect({ projectKey, references: [reference] })).results
  return result?.state === 'available' || result?.state === 'ambiguous'
    ? { refusal: null, ...sightingIn(result) }
    : { ...unseen, refusal: fileRefusal(result) }
}

export const sightingIn = ({
  seen,
  revision,
  lines
}: Pick<FileReferenceInspection, 'seen' | 'revision' | 'lines'>): Sighting => ({
  sighting: seen ?? null,
  revision: lines?.digest ?? revision ?? null
})
