import { runProcess } from '@quirky/process-host'
import { getQuirkyProfileDirectory } from '../../../src/main/quirky-profiles/profile-storage-paths'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../../src/shared/quirky-profiles'
import { cp, mkdir, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { buildPlugin, createPlugin } from '../../../src/cli/plugin-build'
import { pilotVersion } from './run-history-pilot'

export async function buildIssuePilot(base: string, name: string = 'issues') {
  const source = resolve('plugins', name)
  const root = await createPlugin(base, name, 'quirky')
  await cp(source, root, {
    recursive: true,
    filter: (path) => !/(^|\/)(node_modules|sdk|\.quirky)$/.test(path)
  })
  const modules = join(root, 'node_modules')
  await mkdir(join(modules, '@quirky'), { recursive: true })
  await symlink(join(root, 'sdk'), join(modules, '@quirky', 'plugin-sdk'), 'dir')
  await symlink(resolve('node_modules/esbuild'), join(modules, 'esbuild'), 'dir')
  // The packer can't resolve this older copy by its package.json, only by its index.js.
  const parser = join(modules, '@babel', 'parser')
  await cp(resolve('node_modules/@babel/parser/lib'), parser, {
    recursive: true,
    dereference: true
  })
  await writeFile(join(parser, 'package.json'), '{"type":"commonjs"}')
  for (const name of ['zod', 'yaml']) {
    await cp(resolve('node_modules', name), join(modules, name), {
      recursive: true,
      dereference: true
    })
  }
  const build = await buildPlugin(root, pilotVersion)
  return { root, build }
}

export async function prepareEmptyTracker(base: string, directory: string) {
  const { root, build } = await buildIssuePilot(base)
  const profile = getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, directory)
  await mkdir(profile, { recursive: true })
  const setup = await runProcess({
    program: process.execPath,
    cwd: root,
    args: [join(build.path, 'setup.mjs'), profile, 'empty'],
    env: process.env,
    timeoutMs: 30000
  })
  if (setup.code !== 0) {
    throw new Error(setup.stderr)
  }
  return root
}
