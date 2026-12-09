import { beforeEach, describe, expect, it, vi } from 'vitest'

const { resolveCliCommandMock } = vi.hoisted(() => ({
  resolveCliCommandMock: vi.fn((command: string) => command)
}))

vi.mock('./codex-cli/command', () => ({
  resolveCliCommand: resolveCliCommandMock
}))

import type { SshTarget } from '../shared/ssh-types'
import { resolveExternalEditorLaunchSpec } from './external-editor-launch'
import { resolveRemoteSshEditorLaunchSpec } from './remote-ssh-editor-launch'

const BUILDER_ALIAS: SshTarget = {
  id: 'ssh-1',
  label: 'Builder',
  host: 'builder.example.com',
  port: 2222,
  username: 'ada',
  source: 'ssh-config',
  configHost: 'builder'
}

function remoteLaunchSpec(
  command: string,
  pathValue: string,
  options: Parameters<typeof resolveRemoteSshEditorLaunchSpec>[3],
  target: SshTarget = BUILDER_ALIAS
) {
  const result = resolveRemoteSshEditorLaunchSpec(command, pathValue, target, options)
  return result.ok ? result.launchSpec : null
}

describe('resolveExternalEditorLaunchSpec', () => {
  beforeEach(() => {
    resolveCliCommandMock.mockReset()
    resolveCliCommandMock.mockImplementation((command: string) => command)
  })

  it('keeps simple CLI commands on the executable launch path', () => {
    const spec = resolveExternalEditorLaunchSpec('cursor', '/tmp/workspace', {
      platform: 'darwin'
    })
    expect(spec).toEqual({
      kind: 'executable',
      spawnCmd: expect.any(String),
      spawnArgs: ['--new-window', '/tmp/workspace']
    })
  })

  it('falls back to the macOS app CLI when PATH misses code', () => {
    const macCli = '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'

    expect(
      resolveExternalEditorLaunchSpec('code', '/tmp/workspace', {
        platform: 'darwin',
        fileExists: (candidate) => candidate === macCli
      })
    ).toEqual({
      kind: 'executable',
      spawnCmd: macCli,
      spawnArgs: ['/tmp/workspace']
    })
  })

  it('appends escaped paths to compound macOS open commands', () => {
    expect(
      resolveExternalEditorLaunchSpec('open -a "Typora"', "/tmp/note's.md", {
        platform: 'darwin'
      })
    ).toEqual({
      kind: 'shell',
      spawnCmd: '/bin/sh',
      spawnArgs: ['-c', "open -a \"Typora\" '/tmp/note'\\''s.md'"]
    })
  })

  it('treats an existing POSIX executable path with spaces as an executable launcher', () => {
    const ideaPath = '/Users/me/Library/Application Support/JetBrains/Toolbox/scripts/idea'
    expect(
      resolveExternalEditorLaunchSpec(ideaPath, '/tmp/workspace', {
        platform: 'darwin',
        fileExists: (candidate) => candidate === ideaPath
      })
    ).toEqual({
      kind: 'executable',
      spawnCmd: ideaPath,
      spawnArgs: ['/tmp/workspace']
    })
  })

  it('keeps absolute POSIX commands with arguments on the shell launch path', () => {
    expect(
      resolveExternalEditorLaunchSpec('/usr/local/bin/code --reuse-window', '/tmp/workspace', {
        platform: 'darwin',
        fileExists: () => false
      })
    ).toEqual({
      kind: 'shell',
      spawnCmd: '/bin/sh',
      spawnArgs: ['-c', '/usr/local/bin/code --reuse-window /tmp/workspace']
    })
  })
})

describe('resolveRemoteSshEditorLaunchSpec', () => {
  beforeEach(() => {
    resolveCliCommandMock.mockReset()
    resolveCliCommandMock.mockImplementation((command: string) => command)
  })

  it.each(['code', 'code-insiders'])('builds exact Remote-SSH arguments for %s', (command) => {
    expect(
      remoteLaunchSpec(command, '/home/Ada Lovelace/project', {
        platform: 'linux'
      })
    ).toEqual({
      kind: 'executable',
      spawnCmd: command,
      spawnArgs: ['--remote', 'ssh-remote+builder', '/home/Ada Lovelace/project']
    })
  })

  it('supports an existing direct POSIX launcher path containing spaces', () => {
    const command = '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'
    expect(
      remoteLaunchSpec(command, '/srv/project', {
        platform: 'darwin',
        fileExists: (candidate) => candidate === command
      })
    ).toMatchObject({
      kind: 'executable',
      spawnCmd: command,
      spawnArgs: ['--remote', 'ssh-remote+builder', '/srv/project']
    })
  })

  it('falls back to the macOS app CLI for Remote-SSH when PATH misses code', () => {
    const macCli = '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'

    expect(
      remoteLaunchSpec('code', '/home/ada/project', {
        platform: 'darwin',
        fileExists: (candidate) => candidate === macCli
      })
    ).toEqual({
      kind: 'executable',
      spawnCmd: macCli,
      spawnArgs: ['--remote', 'ssh-remote+builder', '/home/ada/project']
    })
  })

  it('opens Cursor through Remote-SSH in a new window', () => {
    expect(remoteLaunchSpec('cursor', '/srv/project', { platform: 'linux' })?.spawnArgs).toEqual([
      '--new-window',
      '--remote',
      'ssh-remote+builder',
      '/srv/project'
    ])
  })

  it('opens Zed with an ssh:// URL that keeps a manual custom port', () => {
    const manualTarget: SshTarget = { ...BUILDER_ALIAS, source: 'manual', configHost: undefined }
    expect(
      remoteLaunchSpec('zed', '/home/Ada Lovelace/project', { platform: 'linux' }, manualTarget)
    ).toEqual({
      kind: 'executable',
      spawnCmd: 'zed',
      spawnArgs: ['ssh://ada@builder.example.com:2222/home/Ada%20Lovelace/project']
    })
  })

  it('still requires an SSH config alias for a VS Code custom port', () => {
    const manualTarget: SshTarget = { ...BUILDER_ALIAS, source: 'manual', configHost: undefined }
    expect(
      resolveRemoteSshEditorLaunchSpec('code', '/srv/project', manualTarget, { platform: 'linux' })
    ).toEqual({ ok: false, reason: 'ssh-alias-required', host: 'builder.example.com', port: 2222 })
  })

  it.each(['subl', 'code --reuse-window', 'open -a "Visual Studio Code"'])(
    'rejects unsupported and compound SSH commands: %s',
    (command) => {
      expect(
        resolveRemoteSshEditorLaunchSpec(command, '/srv/project', BUILDER_ALIAS, {
          platform: 'linux'
        })
      ).toEqual({ ok: false, reason: 'remote-editor-unsupported' })
    }
  )
})
