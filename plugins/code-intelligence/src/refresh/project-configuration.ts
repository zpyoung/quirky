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
import { WorkspaceSource } from './workspace-source'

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
  const read = async (from: WorkspaceSource, listed: readonly SourceManifestEntry[]) => {
    for (const entry of listed) {
      const { relativePath } = entry
      files.set(
        relativePath,
        readConfigurationFile(relativePath, await from.text(context(), entry))
      )
    }
  }
  await read(
    source,
    entries.filter(({ relativePath }) => isConfigurationPath(relativePath))
  )
  const outside: ProjectConfiguration['outside'] = []
  const { within } = request
  if (!within) {
    return { files, outside }
  }
  const asked = new Set(entries.map(({ relativePath }) => relativePath))
  const linked = () =>
    [...files].flatMap(([path, file]) =>
      file.kind === 'project' ? linkedProjectPaths(path, file) : []
    )
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const wanted = [...new Set([...(round === 0 ? ancestorCandidates(within) : []), ...linked()])]
      .filter((path) => !asked.has(path) && !path.startsWith(`${within}/`) && canSelect(path))
      .sort()
      .slice(0, MAX_SELECTED)
    if (wanted.length === 0) {
      break
    }
    wanted.forEach((path) => asked.add(path))
    const snapshot = await WorkspaceSource.open(context(), request, `${operationId}.${round}`, {
      kind: 'files',
      files: wanted.map((relativePath) => ({ relativePath }))
    })
    try {
      const listed = await snapshot.entries(context())
      await read(snapshot, listed)
      outside.push(...listed.map((one): [string, string] => [one.relativePath, one.contentDigest]))
    } finally {
      await snapshot.close(context())
    }
  }
  return { files, outside: outside.sort(([a], [b]) => (a < b ? -1 : 1)) }
}
