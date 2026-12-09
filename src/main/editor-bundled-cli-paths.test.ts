import { homedir } from 'node:os'
import { describe, expect, it } from 'vitest'
import { getRemoteSshEditorKind } from '../shared/remote-ssh-editor-launcher'
import { findBundledEditorCli } from './editor-bundled-cli-paths'

describe('bundled editor CLI fallback', () => {
  it('finds every macOS Zed channel bundle and keeps it a Zed remote-SSH launcher', () => {
    for (const root of ['/Applications', `${homedir()}/Applications`]) {
      for (const app of ['Zed.app', 'Zed Preview.app', 'Zed Nightly.app']) {
        const bundleCli = `${root}/${app}/Contents/MacOS/cli`
        const found = findBundledEditorCli('zed', 'darwin', (path) => path === bundleCli)

        expect(found).toBe(bundleCli)
        expect(getRemoteSshEditorKind(bundleCli)).toBe('zed')
      }
    }
  })

  it('finds the VS Code bundle CLI for code and code-insiders', () => {
    const stable = '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'
    const insiders =
      '/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code'
    expect(findBundledEditorCli('code', 'darwin', (path) => path === stable)).toBe(stable)
    expect(findBundledEditorCli('code-insiders', 'darwin', (path) => path === insiders)).toBe(
      insiders
    )
    expect(findBundledEditorCli('nvim', 'darwin', () => true)).toBeNull()
    expect(findBundledEditorCli('zed', 'linux', () => true)).toBeNull()
  })
})
