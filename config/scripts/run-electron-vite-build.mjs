import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { appendBuildOldSpaceOption } from './node-old-space-limit.mjs'
import { withRolldownThreadLimit } from './rolldown-thread-limit.mjs'
import { RENDERER_BUILD_DIR, verifyRendererBootGraph } from './renderer-boot-graph.mjs'

const require = createRequire(import.meta.url)
const electronVitePackageJson = require.resolve('electron-vite/package.json')
const electronViteCli = path.join(path.dirname(electronVitePackageJson), 'bin', 'electron-vite.js')
const companionBuild = fileURLToPath(new URL('../module-lab/build.mjs', import.meta.url))
const args = process.argv.slice(2)

// The stock and companion builds release their bundler memory before the next process starts.
const buildEnv = {
  ...withRolldownThreadLimit(process.env),
  NODE_OPTIONS: appendBuildOldSpaceOption(process.env.NODE_OPTIONS)
}

function run(script, scriptArgs, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...scriptArgs], { stdio: 'inherit', env })
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      if (signal) {
        process.kill(process.pid, signal)
      }
      resolve(code ?? 1)
    })
  })
}

let status = await run(electronViteCli, ['build', ...args], buildEnv)

// The parallel main/preload builds must not inspect or write renderer outputs.
const target = process.env.QUIRKY_ELECTRON_VITE_TARGET
if (
  status === 0 &&
  (!target || target === 'renderer') &&
  fs.existsSync(path.join(RENDERER_BUILD_DIR, 'index.html'))
) {
  status = verifyRendererBootGraph()
  if (status === 0) {
    status = await run(companionBuild, args, { ...buildEnv, NODE_ENV: 'production' })
  }
}
process.exitCode = status
