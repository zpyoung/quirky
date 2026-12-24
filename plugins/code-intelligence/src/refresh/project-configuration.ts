import { posix } from 'node:path'
import type { SourceManifestEntry } from '@quirky/plugin-sdk'
import {
  isConfigurationPath,
  readConfigurationFile,
  type ConfigurationFile
} from '../resolution/configuration-file'
import { linkedProjectPaths } from '../resolution/typescript-project'
import type { IndexContext } from './index-context'
import type { IndexRequest } from './index-request'
import { READS_AT_ONCE, WorkspaceSource } from './workspace-source'

export type ProjectConfiguration = {
  files: Map<string, ConfigurationFile>
  /** Paths and digests of the files that are not part of the index's own snapshot. */
  outside: [relativePath: string, contentDigest: string][]
}

/** How far to follow `extends` and `references` out of the captured folder. */
const MAX_ROUNDS = 4
const MAX_SELECTED = 500

/** Settings are data someone else wrote, so a path the host would refuse is left out here. */
function canSelect(relativePath: string): boolean {
  return (
    relativePath.length <= 512 &&
    !/[\\\0\r\n]/.test(relativePath) &&
    relativePath
      .split('/')
      .every((segment) => segment !== '..' && segment !== '' && segment.toLowerCase() !== '.git')
  )
}

function ancestorCandidates(within: string): string[] {
  const found: string[] = []
  for (let folder = posix.dirname(within); ; folder = posix.dirname(folder)) {
    for (const name of ['tsconfig.json', 'jsconfig.json', 'package.json']) {
      found.push(posix.join(folder, name))
    }
    if (folder === '.') {
      return found
    }
  }
}

/**
 * Reads the settings that decide what imports name. For an index of one folder, the settings above
 * it come from a snapshot of their own, and their digests become part of the generation.
 */
export async function readProjectConfiguration(
  context: () => IndexContext,
  source: WorkspaceSource,
  entries: readonly SourceManifestEntry[],
  request: IndexRequest,
  operationId: string
): Promise<ProjectConfiguration> {
  const files = new Map<string, ConfigurationFile>()
  const outside: ProjectConfiguration['outside'] = []
  const captured = new Map(entries.map((entry) => [entry.relativePath, entry]))
  const read = async (from: WorkspaceSource, listed: readonly SourceManifestEntry[]) => {
    for (let at = 0; at < listed.length; at += READS_AT_ONCE) {
      const batch = listed.slice(at, at + READS_AT_ONCE)
      const texts = await Promise.all(batch.map((entry) => from.text(context(), entry)))
      batch.forEach(({ relativePath }, index) =>
        files.set(relativePath, readConfigurationFile(relativePath, texts[index]!))
      )
    }
  }
  const { within } = request
  const asked = new Set<string>()
  let wanted = [
    ...[...captured.keys()].filter(isConfigurationPath),
    ...(within ? ancestorCandidates(within) : [])
  ]
  for (let round = 0; round < MAX_ROUNDS && wanted.length > 0; round += 1) {
    wanted.forEach((path) => asked.add(path))
    await read(
      source,
      wanted.flatMap((path) => captured.get(path) ?? [])
    )
    const elsewhere = wanted
      .filter((path) => !captured.has(path) && !path.startsWith(`${within}/`) && canSelect(path))
      .slice(0, MAX_SELECTED)
    // A snapshot of the whole workspace already holds every file there is.
    if (within && elsewhere.length > 0) {
      const snapshot = await WorkspaceSource.open(context(), request, `${operationId}.${round}`, {
        kind: 'files',
        files: elsewhere.map((relativePath) => ({ relativePath }))
      })
      try {
        const listed = await snapshot.entries(context())
        await read(snapshot, listed)
        outside.push(
          ...listed.map((one): [string, string] => [one.relativePath, one.contentDigest])
        )
      } finally {
        await snapshot.close(context())
      }
    }
    // A project can extend or reference a file of any name.
    const linked = [...files].flatMap(([path, file]) =>
      file.kind === 'project' ? linkedProjectPaths(path, file) : []
    )
    wanted = [...new Set(linked)].filter((path) => !asked.has(path)).sort()
  }
  return { files, outside: outside.sort(([a], [b]) => (a < b ? -1 : 1)) }
}
