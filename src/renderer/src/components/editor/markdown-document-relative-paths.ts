import type { MarkdownDocument } from '../../../../shared/filesystem-entry-types'

const relativePathsByDocuments = new WeakMap<readonly MarkdownDocument[], ReadonlySet<string>>()

export function getMarkdownDocumentRelativePaths(
  documents: readonly MarkdownDocument[]
): ReadonlySet<string> {
  let paths = relativePathsByDocuments.get(documents)
  if (!paths) {
    const index = new Set<string>()
    for (const { relativePath } of documents) {
      index.add(relativePath)
    }
    relativePathsByDocuments.set(documents, index)
    paths = index
  }
  return paths
}
