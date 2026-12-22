import type { OpenFile, PendingEditorReveal } from '@/store/slices/editor'

export function matchesPendingEditorReveal(
  reveal: PendingEditorReveal | null,
  file: Pick<OpenFile, 'id' | 'filePath'>,
  viewStateId: string
): reveal is PendingEditorReveal {
  if (!reveal || (reveal.viewStateId && reveal.viewStateId !== viewStateId)) {
    return false
  }
  return reveal.fileId ? reveal.fileId === file.id : reveal.filePath === file.filePath
}
