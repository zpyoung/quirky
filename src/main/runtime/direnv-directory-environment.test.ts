import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyDirectoryEnvironment, resolveDirenvEnvironment } from './direnv-directory-environment'

let root: string
let binDirectory: string
let project: string
const logger = { warn: vi.fn(), error: vi.fn() }

// A stand-in for direnv: records the folder and env it ran with, then plays the given body.
async function installFakeDirenv(body: string): Promise<void> {
  const script = [
    '#!/bin/sh',
    `printf '%s\\n' "$(pwd -P)" "$*" "$PROBE_INPUT" > "${join(root, 'direnv-call')}"`,
    body
  ].join('\n')
  const path = join(binDirectory, 'direnv')
  await writeFile(path, script)
  await chmod(path, 0o755)
}

function envWithFakeDirenv(): Record<string, string> {
  return { PATH: `${binDirectory}:/usr/bin:/bin`, PROBE_INPUT: 'from-base', KEEP: 'kept' }
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'quirky-direnv-'))
  binDirectory = join(root, 'bin')
  project = join(root, 'project')
  await mkdir(binDirectory)
  await mkdir(join(project, 'nested'), { recursive: true })
  await writeFile(join(project, '.envrc'), 'export ENABLE_FEATURE=true\n')
  logger.warn.mockReset()
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('resolveDirenvEnvironment', () => {
  it("applies an allowed .envrc's export to the chat env, run in the chat's folder", async () => {
    await installFakeDirenv(
      `printf '{"ENABLE_FEATURE":"true","DIRENV_DIR":"-%s","KEEP":null}' "$(pwd -P)"`
    )
    const directory = join(project, 'nested')

    const diff = await resolveDirenvEnvironment({ directory, env: envWithFakeDirenv(), logger })
    const env = applyDirectoryEnvironment(envWithFakeDirenv(), diff)

    const [ranIn, args, sawInput] = (await readFile(join(root, 'direnv-call'), 'utf8')).split('\n')
    expect(ranIn).toBe(await realpath(directory))
    expect(args).toBe('export json')
    expect(sawInput).toBe('from-base')
    expect(env.ENABLE_FEATURE).toBe('true')
    expect(env.DIRENV_DIR).toBe(`-${await realpath(directory)}`)
    expect(env).not.toHaveProperty('KEEP')
    expect(env.PROBE_INPUT).toBe('from-base')
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('ignores a blocked .envrc and warns', async () => {
    await installFakeDirenv(
      [
        `echo "direnv: error ${project}/.envrc is blocked. Run \\\`direnv allow\\\` to approve its content" >&2`,
        'exit 1'
      ].join('\n')
    )

    const diff = await resolveDirenvEnvironment({
      directory: project,
      env: envWithFakeDirenv(),
      logger
    })

    expect(diff).toBeNull()
    expect(logger.warn).toHaveBeenCalledWith(
      'direnv export failed; the agent starts without its folder .envrc',
      expect.objectContaining({ exitCode: 1, stderr: expect.stringContaining('is blocked') })
    )
  })

  it('starts without the folder env when direnv is not installed', async () => {
    const diff = await resolveDirenvEnvironment({
      directory: project,
      env: { PATH: binDirectory },
      logger
    })

    expect(diff).toBeNull()
    expect(logger.warn).toHaveBeenCalledWith(
      'direnv is not installed; the agent starts without its folder .envrc',
      expect.objectContaining({ directory: project })
    )
  })

  it('gives up on an export that overruns its budget', async () => {
    await installFakeDirenv('sleep 10')
    const startedAt = Date.now()

    const diff = await resolveDirenvEnvironment({
      directory: project,
      env: envWithFakeDirenv(),
      logger,
      timeoutMs: 200
    })

    expect(diff).toBeNull()
    expect(Date.now() - startedAt).toBeLessThan(5_000)
    expect(logger.warn).toHaveBeenCalledWith(
      'direnv export timed out; the agent starts without its folder .envrc',
      expect.objectContaining({ directory: project })
    )
  })

  it('never runs direnv for a folder with no .envrc at or above it', async () => {
    await installFakeDirenv(`printf '{"ENABLE_FEATURE":"true"}'`)
    await rm(join(project, '.envrc'))

    const diff = await resolveDirenvEnvironment({
      directory: project,
      env: envWithFakeDirenv(),
      logger
    })

    expect(diff).toBeNull()
    await expect(readFile(join(root, 'direnv-call'), 'utf8')).rejects.toThrow()
    expect(logger.warn).not.toHaveBeenCalled()
  })
})
