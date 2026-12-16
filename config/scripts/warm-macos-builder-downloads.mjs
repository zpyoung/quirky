import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { assertAppleSiliconHost } from './macos-arm64.cjs'

assertAppleSiliconHost()
const require = createRequire(import.meta.url)
const { build, Platform } = require('electron-builder')
const electronVersion = require('electron/package.json').version
const electronApp = resolve(require('electron'), '../../..')

// Use the real DMG target to download the installed builder's toolset, without Quirky's release hooks.
const projectDir = await mkdtemp(join(tmpdir(), 'quirky-builder-cache-'))
try {
  await writeFile(
    join(projectDir, 'package.json'),
    JSON.stringify({ name: 'electron-cache', version: electronVersion })
  )
  await build({
    projectDir,
    prepackaged: electronApp,
    targets: Platform.MAC.createTarget('dmg'),
    publish: 'never',
    config: {
      electronVersion,
      compression: 'store',
      mac: { identity: null, notarize: false },
      dmg: { sign: false, writeUpdateInfo: false }
    }
  })
} finally {
  await rm(projectDir, { recursive: true, force: true })
}
