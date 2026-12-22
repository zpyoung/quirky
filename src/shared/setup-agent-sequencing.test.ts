import { spawn } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { getDefaultRepoHookSettings } from './constants'
import {
  createSequencedSetupAgentCommands,
  createSetupAgentSequenceNonce,
  SETUP_COMPLETE_MESSAGE,
  resolveSetupAgentSequenceLaunchCommand,
  SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV,
  SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV,
  SETUP_AGENT_SEQUENCE_SETUP_SCRIPT_ENV,
  type SequencedSetupAgentCommands
} from './setup-agent-sequencing'
import { shouldWaitForSetupBeforeAgentStartup } from './setup-agent-startup-policy'

const TEMP_DIRS: string[] = []

afterEach(() => {
  for (const dir of TEMP_DIRS.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('createSequencedSetupAgentCommands', () => {
  it('defaults agent startup to immediate unless the wait policy is explicit', () => {
    expect(getDefaultRepoHookSettings().setupAgentStartupPolicy).toBe('start-immediately')
    expect(shouldWaitForSetupBeforeAgentStartup(undefined)).toBe(false)
    expect(shouldWaitForSetupBeforeAgentStartup('start-immediately')).toBe(false)
    expect(shouldWaitForSetupBeforeAgentStartup('wait-for-setup')).toBe(true)
  })

  it('uses the original sequenced startup command as the launch hint when present', () => {
    expect(
      resolveSetupAgentSequenceLaunchCommand(
        { [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: 'omp --resume' },
        'generated wait-wrapper'
      )
    ).toBe('omp --resume')
    expect(
      resolveSetupAgentSequenceLaunchCommand(
        { [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: '   ' },
        'generated wait-wrapper'
      )
    ).toBe('generated wait-wrapper')
  })

  it('wraps POSIX setup and startup commands with a matching nonce marker', () => {
    const result = createSequencedSetupAgentCommands({
      runnerScriptPath: '/repo/.git/quirky/setup-runner.sh',
      startupCommand: "codex 'fix bug'",
      nonce: 'nonce-123',
      waitTimeoutSeconds: 9
    })

    expect(result.setupCommand).toMatch(/^bash -lc /)
    expect(setupScript(result)).toContain('bash /repo/.git/quirky/setup-runner.sh')
    expect(setupScript(result)).toContain('printf')
    expect(setupScript(result)).toContain('nonce-123 "$status"')
    expect(setupScript(result)).toContain(
      'mv -f /repo/.git/quirky/setup-runner.sh.nonce-123.done.tmp'
    )
    // Pair-inserting line editors (zsh-autopair) corrupt typed brackets (#18059).
    expect(result.setupCommand).not.toMatch(/[()[\]{}]/)
    const startupScript = result.startupEnv?.[SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV]
    expect(result.startupCommand).toBe(
      `bash -lc 'eval "$${SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV}"'`
    )
    expect(startupScript).toContain('deadline=$((SECONDS + 9))')
    expect(startupScript).not.toContain('date +%s')
    expect(startupScript).toContain('Waiting for setup to finish before starting agent...')
    expect(startupScript).toContain('[ "$seen" = nonce-123 ]')
    expect(startupScript).toContain(
      'rm -f /repo/.git/quirky/setup-runner.sh.nonce-123.done /repo/.git/quirky/setup-runner.sh.nonce-123.done.tmp'
    )
    expect(startupScript).toContain('exec codex')
    expect(startupScript).toContain('fix bug')
    expect(result.startupEnv).toEqual(
      expect.objectContaining({
        [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: "codex 'fix bug'",
        [SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV]: startupScript
      })
    )
  })

  it('announces success so the pane stops showing the waiting line', () => {
    const commands = createSequencedSetupAgentCommands({
      runnerScriptPath: '/repo/.git/quirky/setup-runner.sh',
      startupCommand: 'codex',
      nonce: 'nonce-1'
    })
    const script = commands.startupEnv?.QUIRKY_SEQUENCED_STARTUP_SCRIPT ?? ''
    // Why ordering: `eval`/`exec` never returns, so a later message never renders.
    expect(script.indexOf(SETUP_COMPLETE_MESSAGE)).toBeGreaterThan(-1)
    expect(script.indexOf(SETUP_COMPLETE_MESSAGE)).toBeLessThan(
      script.indexOf('eval "$QUIRKY_SEQUENCED_STARTUP_COMMAND"')
    )
  })

  it('leaves the failure and timeout messages as the only other outcomes', () => {
    const script =
      createSequencedSetupAgentCommands({
        runnerScriptPath: '/repo/.git/quirky/setup-runner.sh',
        startupCommand: 'codex',
        nonce: 'nonce-3'
      }).startupEnv?.QUIRKY_SEQUENCED_STARTUP_SCRIPT ?? ''
    // Silence on success is what made a healthy worktree look stuck.
    expect(script).toContain(SETUP_COMPLETE_MESSAGE)
    expect(script).toContain('Setup failed; skipping agent startup.')
    expect(script).toContain('Timed out waiting for setup before starting agent.')
  })

  it('keeps the POSIX terminal submission below the canonical input floor', () => {
    const result = createSequencedSetupAgentCommands({
      runnerScriptPath: `/repo/${'nested-worktree/'.repeat(100)}setup-runner.sh`,
      startupCommand: 'codex',
      nonce: 'long-path'
    })

    expect(Buffer.byteLength(result.setupCommand)).toBeLessThan(256)
    expect(result.setupCommand).not.toContain('nested-worktree')
    expect(result.setupEnv?.[SETUP_AGENT_SEQUENCE_SETUP_SCRIPT_ENV]).toContain('nested-worktree')
    expect(result.startupCommand.length).toBeLessThan(256)
    expect(result.startupCommand).not.toContain('nested-worktree')
    expect(result.startupEnv?.[SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV]).toContain(
      'nested-worktree'
    )
  })

  it('uses launch-specific marker paths for overlapping setup gates', () => {
    const first = createSequencedSetupAgentCommands({
      runnerScriptPath: '/repo/.git/quirky/setup-runner.sh',
      startupCommand: 'claude',
      nonce: 'first-launch'
    })
    const second = createSequencedSetupAgentCommands({
      runnerScriptPath: '/repo/.git/quirky/setup-runner.sh',
      startupCommand: 'codex',
      nonce: 'second-launch'
    })

    expect(setupScript(first)).toContain('/repo/.git/quirky/setup-runner.sh.first-launch.done')
    expect(first.startupEnv?.[SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV]).toContain(
      '/repo/.git/quirky/setup-runner.sh.first-launch.done'
    )
    expect(setupScript(second)).toContain('/repo/.git/quirky/setup-runner.sh.second-launch.done')
    expect(second.startupEnv?.[SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV]).toContain(
      '/repo/.git/quirky/setup-runner.sh.second-launch.done'
    )
    expect(setupScript(first)).not.toContain('/repo/.git/quirky/setup-runner.sh.second-launch.done')
    expect(setupScript(second)).not.toContain('/repo/.git/quirky/setup-runner.sh.first-launch.done')
  })

  it('keeps simple POSIX startup commands eligible for exec when quoted text has separators', () => {
    const result = createSequencedSetupAgentCommands({
      runnerScriptPath: '/repo/.git/quirky/setup-runner.sh',
      startupCommand: "codex 'fix this; then test'",
      nonce: 'nonce-quoted',
      waitTimeoutSeconds: 9
    })

    const startupScript = result.startupEnv?.[SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV]
    expect(startupScript).toContain("exec codex 'fix this; then test'")
    expect(startupScript).not.toContain('eval codex')
  })

  it('preserves POSIX inline environment assignment startup commands', () => {
    const result = createSequencedSetupAgentCommands({
      runnerScriptPath: '/repo/.git/quirky/setup-runner.sh',
      startupCommand: 'FOO=bar claude',
      nonce: 'nonce-env',
      waitTimeoutSeconds: 9
    })

    const startupScript = result.startupEnv?.[SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV]
    expect(startupScript).toContain('FOO=bar claude')
    expect(startupScript).toContain('exit "$?"')
    expect(startupScript).not.toContain('exec FOO=bar claude')
  })

  it('keeps remote POSIX runners in bash', () => {
    const result = createSequencedSetupAgentCommands({
      runnerScriptPath: '/remote/repo/.git/worktrees/feature/quirky/setup-runner.sh',
      startupCommand: 'claude',
      nonce: 'nonce-remote'
    })

    expect(setupScript(result)).toContain(
      'bash /remote/repo/.git/worktrees/feature/quirky/setup-runner.sh'
    )
    expect(result.startupEnv?.[SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV]).toContain(
      '[ "$seen" = nonce-remote ]'
    )
  })

  it.skipIf(false)(
    'ignores stale markers until the matching setup run finishes, even when startup launches first',
    async () => {
      const tempDir = makeTempDir()
      const runnerScriptPath = join(tempDir, 'setup-runner.sh')
      const startupScriptPath = join(tempDir, 'startup.sh')
      const logPath = join(tempDir, 'sequence.log')
      const markerPath = `${runnerScriptPath}.fresh-sequence.done`

      writeExecutable(
        runnerScriptPath,
        [
          '#!/bin/sh',
          `printf 'setup-start\\n' >> ${quoteSh(logPath)}`,
          'sleep 1',
          `printf 'setup-done\\n' >> ${quoteSh(logPath)}`
        ].join('\n')
      )
      writeExecutable(
        startupScriptPath,
        ['#!/bin/sh', `printf 'agent-start\\n' >> ${quoteSh(logPath)}`].join('\n')
      )
      writeFileSync(markerPath, 'stale:0\n', 'utf8')

      const commands = createSequencedSetupAgentCommands({
        runnerScriptPath,
        startupCommand: `bash ${quoteSh(startupScriptPath)}`,
        nonce: 'fresh-sequence',
        waitTimeoutSeconds: 5
      })

      const startupExitPromise = waitForExit(
        spawn('bash', ['-lc', commands.startupCommand], {
          stdio: 'pipe',
          env: { ...process.env, ...commands.startupEnv }
        })
      )
      await sleep(250)
      expect(readIfExists(logPath)).toBe('')
      expect(readFileSync(markerPath, 'utf8')).toBe('stale:0\n')

      const setupExit = await waitForExit(
        spawn('bash', ['-lc', commands.setupCommand], {
          stdio: 'pipe',
          env: { ...process.env, ...commands.setupEnv }
        })
      )
      expect(setupExit.code).toBe(0)

      const startupExit = await startupExitPromise
      expect(startupExit.code).toBe(0)

      expect(readFileSync(logPath, 'utf8')).toBe('setup-start\nsetup-done\nagent-start\n')
      expect(readIfExists(markerPath)).toBe('')
      expect(readIfExists(`${markerPath}.tmp`)).toBe('')
    }
  )

  it.skipIf(false)(
    'runs compound POSIX startup cleanup commands after setup succeeds',
    async () => {
      const tempDir = makeTempDir()
      const runnerScriptPath = join(tempDir, 'setup-runner.sh')
      const logPath = join(tempDir, 'sequence.log')

      writeExecutable(
        runnerScriptPath,
        ['#!/bin/sh', `printf 'setup-done\\n' >> ${quoteSh(logPath)}`].join('\n')
      )

      const commands = createSequencedSetupAgentCommands({
        runnerScriptPath,
        startupCommand: `printf 'agent-start\\n' >> ${quoteSh(logPath)}; printf 'cleanup\\n' >> ${quoteSh(logPath)}`,
        nonce: 'compound-sequence',
        waitTimeoutSeconds: 5
      })

      const setupExitPromise = waitForExit(
        spawn('bash', ['-lc', commands.setupCommand], {
          stdio: 'pipe',
          env: { ...process.env, ...commands.setupEnv }
        })
      )
      const startupExit = await waitForExit(
        spawn('bash', ['-lc', commands.startupCommand], {
          stdio: 'pipe',
          env: { ...process.env, ...commands.startupEnv }
        })
      )
      const setupExit = await setupExitPromise

      expect(setupExit.code).toBe(0)
      expect(startupExit.code).toBe(0)
      expect(readFileSync(logPath, 'utf8')).toBe('setup-done\nagent-start\ncleanup\n')
      const startupScript = commands.startupEnv?.[SETUP_AGENT_SEQUENCE_STARTUP_SCRIPT_ENV]
      expect(startupScript).toContain('eval')
      expect(startupScript).not.toContain('exec printf')
    }
  )

  it.skipIf(false)('prefers the env-provided startup command after setup succeeds', async () => {
    const tempDir = makeTempDir()
    const runnerScriptPath = join(tempDir, 'setup-runner.sh')
    const startupScriptPath = join(tempDir, 'startup.sh')
    const logPath = join(tempDir, 'sequence.log')

    writeExecutable(
      runnerScriptPath,
      ['#!/bin/sh', `printf 'setup-done\\n' >> ${quoteSh(logPath)}`].join('\n')
    )
    writeExecutable(
      startupScriptPath,
      [
        '#!/bin/sh',
        'if [ "$FOO" = "bar" ]; then',
        `  printf 'env-start\\n' >> ${quoteSh(logPath)}`,
        'fi'
      ].join('\n')
    )

    const commands = createSequencedSetupAgentCommands({
      runnerScriptPath,
      startupCommand: `printf 'inline-start\\n' >> ${quoteSh(logPath)}`,
      nonce: 'env-sequence',
      waitTimeoutSeconds: 5
    })

    const setupExitPromise = waitForExit(
      spawn('bash', ['-lc', commands.setupCommand], {
        stdio: 'pipe',
        env: { ...process.env, ...commands.setupEnv }
      })
    )
    const startupExit = await waitForExit(
      spawn('bash', ['-lc', commands.startupCommand], {
        stdio: 'pipe',
        env: {
          ...process.env,
          ...commands.startupEnv,
          [SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV]: `FOO=bar bash ${quoteSh(startupScriptPath)}; printf 'env-cleanup\\n' >> ${quoteSh(logPath)}`
        }
      })
    )
    const setupExit = await setupExitPromise

    expect(setupExit.code).toBe(0)
    expect(startupExit.code).toBe(0)
    expect(readFileSync(logPath, 'utf8')).toBe('setup-done\nenv-start\nenv-cleanup\n')
  })

  it.skipIf(false)(
    'times out instead of hanging forever when setup never writes a matching marker',
    async () => {
      const tempDir = makeTempDir()
      const runnerScriptPath = join(tempDir, 'setup-runner.sh')

      writeExecutable(runnerScriptPath, '#!/bin/sh\nexit 0\n')

      const commands = createSequencedSetupAgentCommands({
        runnerScriptPath,
        startupCommand: 'printf ready',
        nonce: 'timeout-sequence',
        waitTimeoutSeconds: 1
      })

      const startupExit = await waitForExit(
        spawn('bash', ['-lc', commands.startupCommand], {
          stdio: 'pipe',
          env: { ...process.env, ...commands.startupEnv }
        })
      )

      expect(startupExit.code).toBe(124)
      expect(startupExit.stderr).toContain('Timed out waiting for setup before starting agent.')
    }
  )
})

describe('createSetupAgentSequenceNonce', () => {
  it('prefers crypto.randomUUID when available', () => {
    const originalCrypto = globalThis.crypto
    vi.stubGlobal('crypto', { randomUUID: () => 'uuid-1' })

    expect(createSetupAgentSequenceNonce()).toBe('uuid-1')

    vi.stubGlobal('crypto', originalCrypto)
  })
})

function setupScript(commands: SequencedSetupAgentCommands): string {
  return commands.setupEnv?.[SETUP_AGENT_SEQUENCE_SETUP_SCRIPT_ENV] ?? commands.setupCommand
}

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'quirky-setup-sequencing-'))
  TEMP_DIRS.push(dir)
  return dir
}

function writeExecutable(path: string, contents: string): void {
  writeFileSync(path, contents, 'utf8')
  chmodSync(path, 0o755)
}

function quoteSh(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`
}

function readIfExists(path: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    return ''
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function waitForExit(
  child: ReturnType<typeof spawn>
): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString()
    })
    child.once('error', reject)
    child.once('close', (code) => {
      resolve({ code, stderr })
    })
  })
}
