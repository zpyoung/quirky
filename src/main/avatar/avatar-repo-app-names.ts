import { z } from 'zod'
import { AvatarRpcCallError, type AvatarRpcPort } from './avatar-rpc-port'

const FILE_READ = z.looseObject({ content: z.string(), truncated: z.boolean().optional() })
const PLUGIN_MANIFEST = z.looseObject({ name: z.unknown().optional() })
const PACKAGE_MANIFEST = z.looseObject({
  name: z.unknown().optional(),
  productName: z.unknown().optional(),
  displayName: z.unknown().optional()
})

type CatalogRepo = { id: string; path?: unknown }

/** Names a checkout gives its own app. Only `naming` puts a repo in scope; `claimed` also blocks a shared name. */
export type RepoAppNames = { naming: string[]; claimed: string[] }

class UnreadableManifest extends Error {}

function isMissingFile(error: unknown): boolean {
  return (
    error instanceof AvatarRpcCallError &&
    (error.code === 'not_found' || /ENOENT|no such file/iu.test(error.message))
  )
}

async function readManifest(
  rpc: AvatarRpcPort,
  hostId: string,
  path: string,
  relativePath: string
): Promise<unknown> {
  let result: unknown
  try {
    result = await rpc.call(hostId, 'files.read', { worktree: `path:${path}`, relativePath })
  } catch (error) {
    if (isMissingFile(error)) {
      return null
    }
    throw new UnreadableManifest(relativePath)
  }
  const read = FILE_READ.safeParse(result)
  if (!read.success || read.data.truncated === true) {
    throw new UnreadableManifest(relativePath)
  }
  try {
    return JSON.parse(read.data.content)
  } catch {
    throw new UnreadableManifest(relativePath)
  }
}

function textName(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length >= 3 ? value.trim() : null
}

function present(names: (string | null)[]): string[] {
  return [...new Set(names.filter((name) => name !== null))]
}

/**
 * Each repo's app names, read on the repo's host from its Quirky plugin manifest and package.json.
 * Null when any manifest there could not be read, because an unread one might share a name.
 */
export async function readRepoAppNames(
  rpc: AvatarRpcPort,
  hostId: string,
  repos: readonly CatalogRepo[]
): Promise<Map<string, RepoAppNames> | null> {
  try {
    const entries = await Promise.all(
      repos.map(async (repo): Promise<[string, RepoAppNames]> => {
        if (typeof repo.path !== 'string' || repo.path === '') {
          throw new UnreadableManifest(repo.id)
        }
        const [plugin, pkg] = await Promise.all([
          readManifest(rpc, hostId, repo.path, 'quirky-plugin.json'),
          readManifest(rpc, hostId, repo.path, 'package.json')
        ])
        const pluginFields = PLUGIN_MANIFEST.safeParse(plugin)
        const packageFields = PACKAGE_MANIFEST.safeParse(pkg)
        const naming = present([pluginFields.success ? textName(pluginFields.data.name) : null])
        const packageName = packageFields.success ? textName(packageFields.data.name) : null
        const claimed = present([
          ...naming,
          packageFields.success ? textName(packageFields.data.productName) : null,
          packageFields.success ? textName(packageFields.data.displayName) : null,
          packageName,
          packageName === null ? null : textName(packageName.replace(/^@[^/]+\//u, ''))
        ])
        return [repo.id, { naming, claimed }]
      })
    )
    return new Map(entries)
  } catch (error) {
    if (error instanceof UnreadableManifest) {
      return null
    }
    throw error
  }
}
