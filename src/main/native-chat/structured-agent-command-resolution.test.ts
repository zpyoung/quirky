import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveStructuredAgentCommand } from './structured-agent-command-resolution'
import { resolveCliCommand } from '../../shared/node-cli-command-resolution'

const NOT_RUNNABLE = expect.objectContaining({
  name: 'AgentSessionPreSpawnError',
  reason: 'agentCommandNotRunnable'
})

const scratch: string[] = []
afterEach(() => {
  for (const dir of scratch.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function executable() {
  const directory = mkdtempSync(join(tmpdir(), 'quirky-command-'))
  scratch.push(directory)
  const command = join(directory, 'agent custom')
  writeFileSync(command, '#!/bin/sh\nexit 0\n')
  chmodSync(command, 0o755)
  return { directory, command }
}

describe('structured agent executable resolution', () => {
  it.each(['claude', 'codex'] as const)(
    'uses the configured %s executable on the execution host',
    async (agent) => {
      const { command } = executable()
      const settings = { agentCmdOverrides: { [agent]: `"${command}"` } }
      await expect(resolveStructuredAgentCommand(agent, settings)).resolves.toBe(command)
    }
  )

  it('reads the Command setting of any agent, and its stock binary by the name it is given', async () => {
    const { command } = executable()
    await expect(
      resolveStructuredAgentCommand('opencode', { agentCmdOverrides: { opencode: `"${command}"` } })
    ).resolves.toBe(command)
    await expect(
      resolveStructuredAgentCommand(
        'opencode',
        { agentCmdOverrides: { claude: `"${command}"` } },
        { pathEnv: '/nowhere' },
        { command: 'opencode', resolve: (name) => `/stock/${name}` }
      )
    ).resolves.toBe('/stock/opencode')
  })

  it('resolves a basename through the configured PATH and a home-relative path through the host home', async () => {
    const { directory, command } = executable()
    const basenameCommand = join(directory, 'agent-custom')
    writeFileSync(basenameCommand, '#!/bin/sh\nexit 0\n')
    chmodSync(basenameCommand, 0o755)
    await expect(
      resolveStructuredAgentCommand('codex', {
        agentCmdOverrides: { codex: 'agent-custom' },
        agentDefaultEnv: { codex: { PATH: directory } }
      })
    ).resolves.toBe(basenameCommand)
    await expect(
      resolveStructuredAgentCommand(
        'claude',
        {
          agentCmdOverrides: { claude: '"~/agent custom"' }
        },
        { homePath: directory }
      )
    ).resolves.toBe(command)
  })

  it('rereads a changed override instead of storing another copy of the command', async () => {
    const first = executable()
    const second = executable()
    const settings = { agentCmdOverrides: { claude: `"${first.command}"` } }
    await expect(resolveStructuredAgentCommand('claude', settings)).resolves.toBe(first.command)
    settings.agentCmdOverrides.claude = `"${second.command}"`
    await expect(resolveStructuredAgentCommand('claude', settings)).resolves.toBe(second.command)
  })

  it.each(['', '   ', undefined])(
    'uses the stock executable when the Command is %j',
    async (command) => {
      const settings = command === undefined ? {} : { agentCmdOverrides: { claude: command } }
      await expect(resolveStructuredAgentCommand('claude', settings)).resolves.toBe(
        resolveCliCommand('claude')
      )
    }
  )

  it('refuses missing files, directories, relative paths and command lines instead of the stock executable', async () => {
    const { directory } = executable()
    const folder = join(directory, 'folder')
    mkdirSync(folder)
    for (const command of [
      join(directory, 'missing'),
      folder,
      './claude',
      'npx claude',
      'wrapper --flag',
      'FOO=1 claude',
      '$HOME/bin/claude'
    ]) {
      const settings = { agentCmdOverrides: { claude: command } }
      await expect(resolveStructuredAgentCommand('claude', settings)).rejects.toThrow(NOT_RUNNABLE)
    }
  })

  it.skipIf(process.platform === 'win32')('requires executable permission on Unix', async () => {
    const { command } = executable()
    chmodSync(command, 0o644)
    await expect(
      resolveStructuredAgentCommand('claude', { agentCmdOverrides: { claude: `"${command}"` } })
    ).rejects.toThrow(NOT_RUNNABLE)
  })

  it('keeps the saved value out of the refusal, since a command line can carry a secret', async () => {
    await expect(
      resolveStructuredAgentCommand('codex', {
        agentCmdOverrides: { codex: 'TOKEN=sk-secret codex' }
      })
    ).rejects.toThrow(
      expect.not.objectContaining({ message: expect.stringContaining('sk-secret') })
    )
  })

  describe('on Windows', () => {
    function fileIn(directory: string, name: string): string {
      const file = join(directory, name)
      writeFileSync(file, '')
      return file
    }

    it('refuses an extensionless path, which Windows cannot spawn', async () => {
      const { directory } = executable()
      const command = fileIn(directory, 'claude')
      fileIn(directory, 'claude.cmd')
      await expect(
        resolveStructuredAgentCommand(
          'claude',
          { agentCmdOverrides: { claude: command } },
          { platform: 'win32' }
        )
      ).rejects.toThrow(NOT_RUNNABLE)
    })

    it('refuses a name whose only match on PATH is extensionless', async () => {
      const { directory } = executable()
      fileIn(directory, 'my-claude')
      await expect(
        resolveStructuredAgentCommand(
          'claude',
          { agentCmdOverrides: { claude: 'my-claude' } },
          { platform: 'win32', pathEnv: directory, homePath: directory }
        )
      ).rejects.toThrow(NOT_RUNNABLE)
    })

    it.each(['claude.exe', 'claude.com', 'claude.cmd', 'claude.bat'])(
      'runs an explicit %s path',
      async (name) => {
        const { directory } = executable()
        const command = fileIn(directory, name)
        await expect(
          resolveStructuredAgentCommand(
            'claude',
            { agentCmdOverrides: { claude: `"${command}"` } },
            { platform: 'win32' }
          )
        ).resolves.toBe(command)
      }
    )

    it('finds the .cmd shim for a bare name, as the stock lookup does', async () => {
      const { directory } = executable()
      fileIn(directory, 'my-claude')
      const shim = fileIn(directory, 'my-claude.cmd')
      await expect(
        resolveStructuredAgentCommand(
          'claude',
          { agentCmdOverrides: { claude: 'my-claude' } },
          { platform: 'win32', pathEnv: directory, homePath: directory }
        )
      ).resolves.toBe(shim)
    })
  })
})
