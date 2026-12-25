import type { SourceOmission } from '../../shared/plugins/source-snapshots'
import { isCredentialFile, isCredentialFolder } from '../credential-file-path'
import { isRegenerableEntry, isRegenerablePath } from '../regenerable-local-paths'

const GENERATED_NAME =
  /^(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$|\.(?:min\.(?:js|css|mjs)|map|generated\.[a-z]+)$/

/** Why a file is withheld by its name alone, so the answer never shows whether it exists. */
export function sourcePathExclusion(relativePath: string): SourceOmission | null {
  if (isCredentialFile(relativePath)) {
    return 'secret'
  }
  const segments = relativePath.toLowerCase().split('/')
  const name = segments.pop() ?? ''
  return segments.includes('node_modules') || GENERATED_NAME.test(name) ? 'generated' : null
}

/** A folder without Git has no ignore rules, so build and dependency output is known by name. */
export function plainFolderExclusion(
  relativePath: string,
  isDirectory: boolean
): SourceOmission | null {
  if (isDirectory) {
    if (isCredentialFolder(relativePath)) {
      return 'secret'
    }
    const segments = relativePath.split('/')
    return segments.some((segment) => segment.toLowerCase() === 'node_modules') ||
      isRegenerableEntry(segments.at(-1) ?? '', true)
      ? 'generated'
      : null
  }
  return sourcePathExclusion(relativePath) ?? (isRegenerablePath(relativePath) ? 'generated' : null)
}

/** Why a file nobody listed is withheld, going by its name in that kind of workspace. */
export function exclusionByName(
  kind: 'git' | 'folder',
  relativePath: string
): SourceOmission | null {
  return kind === 'git'
    ? sourcePathExclusion(relativePath)
    : plainFolderExclusion(relativePath, false)
}
