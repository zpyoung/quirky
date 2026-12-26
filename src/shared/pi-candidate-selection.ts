// Which files of one preview a restore may write: the ones the person picked, all of them
// named. Files whose owner Quirky cannot prove are Pi's need the person's say-so twice: named
// here, and included by the explicit not-owned switch. Blocked files are never picked.

import type { PiCandidatePreview, PiCandidatePreviewFile } from './pi-candidate-checkpoint'

export type ShownPreview = Extract<PiCandidatePreview, { ok: true }>

/** Files as the dialog first shows them: Pi's own picked, anyone else's left for a person. */
export function initialSelection(preview: ShownPreview): Set<string> {
  return new Set(preview.files.filter((file) => file.state === 'ready').map((file) => file.path))
}

/** Whether any picked file needs the not-owned say-so before the host will write it. */
export function needsNotOwnedConsent(
  preview: ShownPreview,
  selected: ReadonlySet<string>
): boolean {
  return preview.files.some((file) => selected.has(file.path) && file.state === 'needs-consent')
}

/**
 * The restore the dialog may confirm, or null when the picks cannot be sent: nothing picked, a
 * blocked file picked, or an unowned file picked while the say-so is off. The host rechecks all
 * of this against the files as they stand, so a stale pick is refused there, never written.
 */
export function buildRestoreSelection(
  preview: ShownPreview,
  selected: ReadonlySet<string>,
  includeNotOwned: boolean
): { paths: string[]; includeNotOwned: boolean } | null {
  const files = new Map<string, PiCandidatePreviewFile>(
    preview.files.map((file) => [file.path, file])
  )
  const paths: string[] = []
  for (const path of selected) {
    const file = files.get(path)
    if (!file || file.state === 'blocked') {
      return null
    }
    if (file.state === 'needs-consent' && !includeNotOwned) {
      return null
    }
    paths.push(path)
  }
  if (paths.length === 0) {
    return null
  }
  return { paths, includeNotOwned }
}

/** The picked files in preview order, so the confirmation reads as the preview showed it. */
export function selectedFiles(
  preview: ShownPreview,
  selected: ReadonlySet<string>
): PiCandidatePreviewFile[] {
  return preview.files.filter((file) => selected.has(file.path))
}
