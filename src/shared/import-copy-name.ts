import { insertBoundedFilenameSuffix } from './bounded-filename-suffix'

/** The nth copy's name: name copy.ext, then name copy 2.ext. Dotfiles retain their whole stem. */
export function copyNameCandidate(originalName: string, copy: number): string {
  const dotIndex = originalName.lastIndexOf('.')
  const suffix = copy <= 1 ? ' copy' : ` copy ${copy}`
  return insertBoundedFilenameSuffix(
    originalName,
    dotIndex > 0 ? dotIndex : originalName.length,
    suffix
  )
}

/**
 * First free sibling name for an import: "name.ext", "name copy.ext", "name copy 2.ext", ...
 * A dotfile keeps its whole name as the stem.
 */
export async function deconflictCopyName(
  originalName: string,
  isTaken: (name: string) => Promise<boolean>
): Promise<string> {
  if (!(await isTaken(originalName))) {
    return originalName
  }
  const firstCopy = copyNameCandidate(originalName, 1)
  if (!(await isTaken(firstCopy))) {
    return firstCopy
  }
  let counter = 2
  while (counter < 10000) {
    const candidate = copyNameCandidate(originalName, counter)
    if (!(await isTaken(candidate))) {
      return candidate
    }
    counter += 1
  }
  throw new Error(
    `Could not generate a unique name for '${originalName}' after ${counter} attempts`
  )
}
