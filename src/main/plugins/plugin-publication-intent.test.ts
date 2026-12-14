import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { installPluginFromLocalPath, readPluginLockfile } from './plugin-install'
import { writePluginLockfile } from './plugin-install-lockfile-store'
import { writePluginCurrentPointer, readPluginCurrentPointer } from './plugin-current-pointer'
import { recoverPublication } from './plugin-publication-intent'

it.each(['intent', 'pointer', 'lockfile', 'damaged'] as const)(
  'reconciles the durable selection after interruption at %s',
  async (phase) => {
    const base = await mkdtemp(join(tmpdir(), 'publication-'))
    try {
      const sourcePath = join(base, 'src')
      await mkdir(sourcePath)
      const pluginsDir = join(base, 'plugins')
      const key = 'lab.sample'
      const dir = join(pluginsDir, key)
      async function install(code: string) {
        await writeFile(
          join(sourcePath, 'quirky-plugin.json'),
          JSON.stringify({
            manifestVersion: 1,
            pluginApi: 2,
            id: 'sample',
            publisher: 'lab',
            name: 'Sample',
            version: '1.0.0',
            engines: { quirky: '>=1.0.0' },
            main: 'worker.mjs',
            requires: { commands: 1 },
            contributes: { commands: [{ id: 'read', title: 'Read' }] }
          })
        )
        await writeFile(join(sourcePath, 'worker.mjs'), code)
        const result = await installPluginFromLocalPath({
          pluginsDir,
          sourcePath,
          hostVersion: '1.4.0'
        })
        if (!result.ok) {
          throw new Error(result.error)
        }
        return result.contentHash
      }
      const previous = await install('A')
      await recoverPublication(dir)
      const prior = await readPluginLockfile(pluginsDir)
      const target = await install('B')
      if (phase === 'intent') {
        await writePluginCurrentPointer(dir, previous)
      }
      if (phase === 'pointer' || phase === 'intent') {
        await writePluginLockfile(pluginsDir, prior)
      }
      if (phase === 'damaged') {
        await writeFile(join(dir, target, 'worker.mjs'), 'tampered')
        await expect(recoverPublication(dir)).rejects.toThrow('Failed to verify')
        await expect(readFile(join(dir, '.publication.json'), 'utf8')).resolves.toContain(target)
        return
      }
      await recoverPublication(dir)
      await recoverPublication(dir)
      const selected = phase === 'intent' ? previous : target
      expect(await readPluginCurrentPointer(dir)).toBe(selected)
      const onDisk = JSON.parse(await readFile(join(pluginsDir, 'plugins.lock.json'), 'utf8'))
      expect(onDisk.plugins[key].contentHash).toBe(selected)
      await expect(readFile(join(dir, '.publication.json'))).rejects.toMatchObject({
        code: 'ENOENT'
      })
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  }
)
