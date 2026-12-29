import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const require = createRequire(import.meta.url)
const { files, base, source } = JSON.parse(await readFile(process.argv[2], 'utf8'))
if (source !== process.env.GITHUB_SHA || base !== process.env.BASE) {
  throw new Error('Stale plugin plan')
}
const projects = new Set()
for (const file of files) {
  const match = /^((?:examples\/)?plugins\/[a-z0-9-]+)\//.exec(file)
  if (match && !/\.(?:md|mdx)$/i.test(file)) {
    projects.add(match[1])
  }
}

if (projects.size > 0) {
  const temporary = await mkdtemp(join(tmpdir(), 'quirky-plugin-check-'))
  const sdk = join(temporary, 'sdk')
  const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  let sdkBuilt = false
  try {
    for (const project of projects) {
      const current = join(root, project)
      const text = await readFile(join(current, 'package.json'), 'utf8').catch((error) => {
        if (error.code === 'ENOENT') {
          return null
        }
        throw error
      })
      if (text === null) {
        continue
      }
      const { scripts = {}, dependencies = {}, devDependencies = {} } = JSON.parse(text)
      if (!scripts.build && !scripts.typecheck && !scripts.test) {
        continue
      }
      const isolated = join(temporary, project)
      console.log(`Checking ${project}`)
      await mkdir(join(isolated, '..'), { recursive: true })
      await cp(current, isolated, {
        recursive: true,
        filter: (file) => !['node_modules', 'sdk', '.quirky'].includes(relative(current, file))
      })
      if (dependencies['@quirky/plugin-sdk'] || devDependencies['@quirky/plugin-sdk']) {
        if (!sdkBuilt) {
          const { buildPluginSdk } = await import('./build-plugin-sdk.mjs')
          await buildPluginSdk(sdk)
          sdkBuilt = true
        }
        await cp(sdk, join(isolated, 'sdk'), { recursive: true })
      }
      const npm = (...args) => execFileSync('npm', args, { cwd: isolated, stdio: 'inherit' })
      npm(
        ...(project.startsWith('examples/') ? ['install', '--install-links'] : ['ci']),
        '--ignore-scripts',
        '--no-audit',
        '--no-fund'
      )
      if (scripts.typecheck) {
        npm('run', 'typecheck')
      }
      if (scripts.test) {
        npm('test')
      }
      if (scripts.build === 'quirky plugin pack') {
        // Exercise the same author build without building the CLI or packing the SDK tarball.
        const { buildPlugin } = require('../../src/cli/plugin-build.ts')
        await buildPlugin(isolated, version)
      } else if (scripts.build) {
        npm('run', 'build')
      }
    }
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}
