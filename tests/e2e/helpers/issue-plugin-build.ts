import { cp, mkdir, symlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { buildPlugin, createPlugin } from '../../../src/cli/plugin-build'
import { pilotVersion } from './run-history-pilot'

export async function buildIssuePilot(base: string) {
  const source = resolve('plugins/issues')
  const root = await createPlugin(base, 'issues', 'quirky')
  await cp(source, root, {
    recursive: true,
    filter: (path) => !/(^|\/)(node_modules|sdk|\.quirky)$/.test(path)
  })
  const modules = join(root, 'node_modules')
  await mkdir(join(modules, '@quirky'), { recursive: true })
  await symlink(join(root, 'sdk'), join(modules, '@quirky', 'plugin-sdk'), 'dir')
  await symlink(resolve('node_modules/esbuild'), join(modules, 'esbuild'), 'dir')
  for (const name of ['zod', 'yaml']) {
    await cp(resolve('node_modules', name), join(modules, name), {
      recursive: true,
      dereference: true
    })
  }
  const build = await buildPlugin(root, pilotVersion)
  return { root, build }
}
