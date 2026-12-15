import { existsSync } from 'node:fs'
import { cp, readFile, writeFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { runProcess } from '@quirky/process-host'

const root = resolve('.')
const output = join(root, 'out/plugins/launch')
const require = createRequire(import.meta.url)
const { buildPlugin } = require(join(root, 'out/cli/plugin-build.js'))
const { version } = require(join(root, 'package.json'))
const projects = JSON.parse(await readFile(join(root, 'config/plugin-projects.json'), 'utf8'))
await rm(output, { recursive: true, force: true })
await cp(join(root, 'resources/plugins/launch'), output, { recursive: true })
const file = join(output, 'bundled-plugins.json')
const index = JSON.parse(await readFile(file, 'utf8'))
for (const name of projects) {
  if (!/^[a-z0-9-]+$/.test(name)) {
    throw new Error('Invalid project directory')
  }
  const project = await mkdtemp(join(tmpdir(), 'quirky-bundle-'))
  try {
    for (const path of ['src', 'package.json', 'package-lock.json', 'quirky-plugin.json']) {
      await cp(join(root, 'plugins', name, path), join(project, path), { recursive: true })
    }
    if (existsSync(join(root, 'plugins', name, 'tsconfig.json'))) {
      await cp(join(root, 'plugins', name, 'tsconfig.json'), join(project, 'tsconfig.json'))
    }
    await cp(join(root, 'out/packages/plugin-sdk'), join(project, 'sdk'), { recursive: true })
    const install = await runProcess({
      program: process.platform === 'win32' ? process.execPath : 'npm',
      args: [
        ...(process.platform === 'win32'
          ? [join(process.execPath, '..', 'node_modules', 'npm', 'bin', 'npm-cli.js')]
          : []),
        'ci',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund'
      ],
      cwd: project,
      stdio: 'inherit',
      timeoutMs: 120000
    })
    if (install.code !== 0) {
      throw new Error(`Cannot install locked dependencies of ${name}`)
    }
    const { pluginKey, path, hash } = await buildPlugin(project, version)
    await cp(path, join(output, pluginKey), { recursive: true, errorOnExist: true, force: false })
    index.plugins.push({ pluginKey, path: pluginKey, contentHash: hash })
    console.log(pluginKey, hash)
  } finally {
    await rm(project, { recursive: true, force: true })
  }
}
await writeFile(file, `${JSON.stringify(index, null, 2)}\n`)
