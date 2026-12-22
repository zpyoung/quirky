import { createHash } from 'node:crypto'
import { lstat, mkdir, mkdtemp, realpath, rename, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { z } from 'zod'
import { isQualifiedPluginKey } from '../../shared/plugins/plugin-manifest'
import { readContainedPluginArtifactText } from './plugin-artifact-validation'
import { copyPluginFileModes, hashPluginTree } from './plugin-content-hash'
import { copyPluginTree } from './plugin-install-staging'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const ready = z.strictObject({
  format: z.literal(1),
  pluginKey: z.string().refine(isQualifiedPluginKey),
  hash: digest
})
export type PluginReady = z.infer<typeof ready>

export async function readPluginReady(root: string): Promise<PluginReady | null> {
  const dir = join(root, '.quirky')
  const stat = await lstat(dir).catch((e: unknown) => {
    if (e instanceof Error && 'code' in e && e.code === 'ENOENT') {
      return null
    }
    throw e
  })
  if (!stat) {
    return null
  }
  if (!stat.isDirectory() || !(await lstat(join(dir, 'ready.json'))).isFile()) {
    throw new Error('invalid build marker')
  }
  return ready.parse(
    JSON.parse(await readContainedPluginArtifactText(root, '.quirky/ready.json', 1024))
  )
}

export function developmentIdentity(root: string): string {
  return createHash('sha256').update(resolve(root)).digest('hex')
}

export async function snapshotPluginBuild(input: {
  root: string
  cache: string
  marker: PluginReady | null
}): Promise<{ path: string; hash: string }> {
  const { marker, cache } = input
  const root = await realpath(input.root)
  const source = marker ? join(root, '.quirky', 'builds', marker.hash) : root
  if (marker && ((await realpath(source)) !== source || !(await lstat(source)).isDirectory())) {
    throw new Error('invalid build directory')
  }
  await mkdir(cache, { recursive: true, mode: 0o700 })
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await hashPluginTree(source)
    if (!before.ok || (marker && before.hash !== marker.hash)) {
      throw new Error('build integrity check failed')
    }
    const path = join(cache, before.hash)
    const existing = await lstat(path).catch(() => null)
    if (existing) {
      if (!existing.isDirectory()) {
        throw new Error('invalid cached build')
      }
      const cached = await hashPluginTree(path)
      if (!cached.ok || cached.hash !== before.hash) {
        throw new Error('cached build integrity check failed')
      }
      await copyPluginFileModes(source, path)
      return { path, hash: before.hash }
    }
    const stage = await mkdtemp(join(cache, '.stage-'))
    try {
      await copyPluginTree(source, stage)
      const copy = await hashPluginTree(stage)
      const after = await hashPluginTree(source)
      if (!copy.ok || !after.ok || copy.hash !== before.hash || after.hash !== before.hash) {
        continue
      }
      await rename(stage, path)
      return { path, hash: before.hash }
    } finally {
      await rm(stage, { recursive: true, force: true })
    }
  }
  throw new Error('build changed during copy')
}
