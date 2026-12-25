import type { Page } from '@stablyai/playwright-test'
import { getQuirkyProfileDirectory } from '../../../src/main/quirky-profiles/profile-storage-paths'
import { DEFAULT_LOCAL_QUIRKY_PROFILE_ID } from '../../../src/shared/quirky-profiles'
import { readFileSync } from 'node:fs'
import { cp, mkdir, symlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { buildPlugin, createPlugin } from '../../../src/cli/plugin-build'

export const pilotVersion: string = JSON.parse(
  readFileSync(resolve('package.json'), 'utf8')
).version
export const pilotEnv = {
  QUIRKY_PLUGIN_PROJECT_ID: 'demo-project',
  QUIRKY_PLUGIN_PROJECT_SCOPES: JSON.stringify({
    'lab.follow-ups': ['project:repo:demo-project'],
    'lab.run-history': ['project:repo:demo-project'],
    'quirky.pipelines': ['project:repo:demo-project'],
    'quirky.issues': ['project:repo:demo-project']
  })
}

export async function prepareWorkstream(directory: string, _running = false) {
  const folderPath = join(directory, 'pilot')
  await mkdir(folderPath, { recursive: true })
  const profile = getQuirkyProfileDirectory(DEFAULT_LOCAL_QUIRKY_PROFILE_ID, directory)
  await mkdir(profile, { recursive: true })
}

export async function buildPilot(
  base: string,
  id = 'run-history',
  source = resolve('examples', 'plugins', id)
) {
  const root = await createPlugin(base, id, 'lab')
  await cp(source, root, { recursive: true })
  const modules = join(root, 'node_modules')
  await mkdir(join(modules, '@quirky'), { recursive: true })
  await symlink(join(root, 'sdk'), join(modules, '@quirky', 'plugin-sdk'), 'dir')
  await symlink(resolve('node_modules', 'esbuild'), join(modules, 'esbuild'), 'dir')
  const first = await buildPlugin(root, pilotVersion)
  return { root, first }
}

export async function linkPilot(page: Page, root: string) {
  await page.evaluate(async (path) => {
    const settings = await window.api.settings.set({ pluginSystemEnabled: true })
    window.__store?.setState({ settings })
    await window.api.plugins.refresh()
    const manage = window.api.plugins.manage
    if (!manage) {
      throw new Error('missing management API')
    }
    const { pluginKey, hash, generation } = await manage({
      action: 'preview',
      source: { kind: 'folder', path }
    })
    if (!hash) {
      throw new Error('missing release hash')
    }
    await manage({ action: 'link', pluginKey, path, hash, expectedGeneration: generation })
  }, root)
}
