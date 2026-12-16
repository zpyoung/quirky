import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import bundle from './macos-cli-node-bundle.cjs'

const { packageMacCliNode } = bundle

// CI only: uses an isolated, ad-hoc signed helper, not the desktop app or a release identity.
describe.skipIf(process.platform !== 'darwin' || process.arch !== 'arm64')(
  'packaged Mac CLI',
  () => {
    it('uses plain Node through a symlink in an app nested under a .app directory', async () => {
      const root = mkdtempSync(join(tmpdir(), 'quirky-cli-node-'))
      try {
        const contents = join(root, 'Parent.app', 'Relocated Quirky.app', 'Contents')
        const resourcesDir = join(contents, 'Resources')
        const cliDir = join(resourcesDir, 'app.asar.unpacked', 'out', 'cli')
        const launcher = join(resourcesDir, 'bin', 'quirky')
        const shortcut = join(root, 'quirky')
        const electron = join(contents, 'MacOS', 'Fake Desktop')
        mkdirSync(cliDir, { recursive: true })
        mkdirSync(join(resourcesDir, 'bin'))
        mkdirSync(join(contents, 'MacOS'))
        writeFileSync(
          electron,
          '#!/bin/sh\n[ "$ELECTRON_RUN_AS_NODE" = 1 ] && [ "$2" = --version ] || exit 88\nprintf "electron fallback\\n"\n',
          { mode: 0o755 }
        )
        writeFileSync(
          join(contents, 'Info.plist'),
          `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Fake Desktop</string></dict></plist>`
        )
        copyFileSync(resolve(import.meta.dirname, '../../resources/darwin/bin/quirky'), launcher)
        chmodSync(launcher, 0o755)
        symlinkSync(launcher, shortcut)
        writeFileSync(
          join(cliDir, 'index.js'),
          `
        if (process.versions.electron || process.env.ELECTRON_RUN_AS_NODE) process.exit(89);
        if (process.argv[2] === '--version') console.log('1.2.3');
        else console.log(JSON.stringify({ argv: process.argv.slice(2),
          electron: process.env.QUIRKY_PACKAGED_MAC_APP_EXECUTABLE,
          nodeOptions: process.env.QUIRKY_NODE_OPTIONS }));
      `
        )
        await packageMacCliNode({
          resourcesDir,
          appId: 'test.quirky',
          version: '1.2.3',
          signCode: (path, entitlements) => {
            execFileSync('/usr/bin/codesign', [
              '--force',
              '--sign',
              '-',
              '--entitlements',
              entitlements,
              path
            ])
            execFileSync('/usr/bin/codesign', ['--verify', '--strict', path])
          }
        })
        const result = execFileSync(shortcut, ['skills', 'space and quotes "'], {
          encoding: 'utf8',
          env: {
            ...process.env,
            NODE_OPTIONS: '--unrecognized-quirky-test-option',
            ELECTRON_RUN_AS_NODE: '1'
          }
        })
        expect(JSON.parse(result)).toEqual({
          argv: ['skills', 'space and quotes "'],
          electron: realpathSync(electron),
          nodeOptions: '--unrecognized-quirky-test-option'
        })
        const nodeResources = join(
          contents,
          'Helpers',
          'Quirky CLI Node.app',
          'Contents',
          'Resources'
        )
        writeFileSync(join(nodeResources, 'minimum-system-version'), '999.0\n')
        expect(execFileSync(shortcut, ['--version'], { encoding: 'utf8' }).trim()).toBe(
          'electron fallback'
        )
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    }, 120_000)
  }
)
