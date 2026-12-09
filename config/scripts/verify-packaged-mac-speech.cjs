const { execFileSync } = require('node:child_process')
const { readdirSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { isMachO } = require('./is-mac-mach-o.cjs')

const LOAD_ENGINE = `
  import { createRequire } from 'node:module'
  import { join, sep } from 'node:path'
  import { pathToFileURL } from 'node:url'
  const modulesDir = process.argv[1]
  const entry = join(modulesDir, 'transcribe-cpp', 'dist', 'index.js')
  const engine = await import(pathToFileURL(entry).href)
  if (!engine.libraryPath().startsWith(modulesDir + sep)) {
    throw new Error('transcribe-cpp resolved a library outside the packaged node_modules')
  }
  const loadedAddon = Object.keys(createRequire(entry).cache).some(
    (path) => path.startsWith(modulesDir + sep) && path.endsWith(sep + 'koffi.node')
  )
  if (!loadedAddon) {
    throw new Error('transcribe-cpp did not load the packaged koffi addon')
  }
  console.log('[verify-packaged-mac-speech] Loaded transcribe-cpp', engine.version().version)
`

function verifyPackagedMacSpeech(appOutDir, productFilename) {
  const contents = resolve(appOutDir, `${productFilename}.app`, 'Contents')
  const modulesDir = join(contents, 'Resources', 'node_modules')
  // osx-sign walks Contents, including extraResources, before sealing the app.
  for (const entry of readdirSync(modulesDir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name)
      if (isMachO(path)) {
        execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', path], {
          stdio: 'inherit'
        })
      }
    }
  }
  // Use the signed Electron binary so the probe runs with the app's library validation.
  execFileSync(
    join(contents, 'MacOS', productFilename),
    ['--input-type=module', '-e', LOAD_ENGINE, modulesDir],
    {
      cwd: contents,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        NODE_OPTIONS: '',
        NODE_PATH: '',
        TRANSCRIBE_LIBRARY: ''
      },
      stdio: 'inherit',
      timeout: 30_000
    }
  )
}

module.exports = { verifyPackagedMacSpeech }
