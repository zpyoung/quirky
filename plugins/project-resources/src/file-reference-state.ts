import type { FileReference, FileReferenceInspection } from '@quirky/plugin-sdk'
import type { ResourceContext } from './approved-projects'
import { ReferenceRefusal } from './reference-refusal'
import { normalizeRelativePath } from './relative-path'
import type { ResourceSource } from './resource-entry'
import type { FileTarget, ResourceTarget } from './resource-target'

export type FileSource = Extract<
  ResourceSource,
  { kind: 'project-path' | 'workspace-path' | 'external-item' }
>

export const isFile = (source: ResourceSource): source is FileSource =>
  ['project-path', 'workspace-path', 'external-item'].includes(source.kind)

/** What the owning host is asked about. Null when the saved place can't be named any more. */
export function referenceTo(file: FileSource | FileTarget): FileReference | null {
  if (file.kind === 'external-item') {
    const { handle, item } = file
    return handle === undefined ? null : { place: { kind: 'external', handle }, item }
  }
  const { item, lines } = file
  const path = normalizeRelativePath(file.path)
  const saved = { ...(item ? { item } : {}), ...(lines ? { lines } : {}) }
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

/** Answers why something the user chose can't be saved now, or null when it can. */
export async function refusalToSave(
  { fileReferences }: ResourceContext,
  { projectKey, target }: { projectKey: string; target: ResourceTarget }
): Promise<ReferenceRefusal | null> {
  // A path without an item is only a path, whatever is there.
  if (!('item' in target) || target.item === undefined) {
    return null
  }
  const reference = referenceTo(target)
  if (!reference) {
    return null
  }
  const [result] = (await fileReferences.inspect({ projectKey, references: [reference] })).results
  if (result?.state === 'available' || result?.state === 'ambiguous') {
    return null
  }
  return fileRefusal(result)
}

/**
 * How the user can fix a reference that no longer works:
 * - `accept`: keep what is there now.
 * - `any_checkout`: use the same path in the project's other checkouts.
 * - `choose`: pick the file or folder again.
 * - `retry`: connect its disk and check again.
 */
export type Repair = 'accept' | 'any_checkout' | 'choose' | 'retry'

export function repairFor(
  { state, reason }: FileReferenceInspection,
  elsewhere: FileReferenceInspection | undefined
): Repair | null {
  switch (state) {
    case 'available':
    case 'ambiguous':
    case 'unsupported':
      return null
    case 'offline':
      return 'retry'
    case 'changed':
      return reason === 'lines' ? 'accept' : 'choose'
    case 'missing':
      return elsewhere?.state === 'available' || elsewhere?.state === 'ambiguous'
        ? 'any_checkout'
        : 'choose'
  }
}
