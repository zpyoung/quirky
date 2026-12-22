import path from 'node:path'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { callMock, loggedJson, spawnMock, useCli } from './cli-main-fixture'
import { main } from './index'
import { encodePairingOffer, PAIRING_OFFER_VERSION } from '../shared/pairing'

type StageTranscript = {
  exitCode: number | null
  stdout: string
  stderr: string
  parseError?: string
}

type DoctorReport = {
  ok: boolean
  checks: { id: string; status: string; remediation?: string }[]
  provisionTranscript?: { provision: StageTranscript; destroy?: StageTranscript }
}

const repos: string[] = []

/** A throwaway repo whose `quirky.yaml` declares one recipe over the given hook scripts. */
function recipeRepo(id: string, hooks: string[], scripts: Record<string, string>): string {
  const repoPath = mkdtempSync(path.join(tmpdir(), 'quirky-vm-doctor-'))
  repos.push(repoPath)
  mkdirSync(path.join(repoPath, 'scripts', 'quirky-vm'), { recursive: true })
  for (const [name, body] of Object.entries(scripts)) {
    writeFileSync(path.join(repoPath, 'scripts', 'quirky-vm', name), body)
  }
  writeFileSync(
    path.join(repoPath, 'quirky.yaml'),
    ['environmentRecipes:', `  - id: ${id}`, '    name: Sandbox', ...hooks].join('\n')
  )
  return repoPath
}

const nodeHook = (script: string) =>
  JSON.stringify(`${process.execPath} ./scripts/quirky-vm/${script}`)

/** A child that writes the given output on the next tick and exits cleanly. */
function hookChild(output: { stdout?: string; stderr?: string } = {}) {
  const child = Object.assign(new EventEmitter(), {
    stdout: Object.assign(new EventEmitter(), { setEncoding: vi.fn() }),
    stderr: Object.assign(new EventEmitter(), { setEncoding: vi.fn() }),
    stdin: { write: vi.fn(), end: vi.fn() },
    kill: vi.fn()
  })
  spawnMock.mockImplementationOnce(() => {
    process.nextTick(() => {
      if (output.stdout) {
        child.stdout.emit('data', Buffer.from(output.stdout))
      }
      if (output.stderr) {
        child.stderr.emit('data', Buffer.from(output.stderr))
      }
      child.emit('exit', 0, null)
      child.emit('close', 0, null)
    })
    return child
  })
  return child
}

async function doctor(id: string, repoPath: string, ...extra: string[]): Promise<DoctorReport> {
  await main(['vm', 'recipe', 'doctor', id, '--repo-path', repoPath, ...extra, '--json'])
  return loggedJson()
}

function expectPassed(report: DoctorReport): void {
  if (!report.ok) {
    throw new Error(JSON.stringify(report))
  }
  expect(report.ok).toBe(true)
}

const check = (id: string, status: string) => expect.objectContaining({ id, status })

describe('quirky cli vm recipe doctor', () => {
  useCli()

  afterEach(() => {
    for (const repoPath of repos.splice(0)) {
      rmSync(repoPath, { recursive: true, force: true })
    }
  })

  it('runs vm recipe doctor locally without contacting the app runtime', async () => {
    const repoPath = recipeRepo(
      'cloud-sandbox',
      ['    create: ./scripts/quirky-vm/start.sh', '    destroy: ./scripts/quirky-vm/cleanup.sh'],
      { 'start.sh': '#!/bin/sh\n', 'cleanup.sh': '#!/bin/sh\n' }
    )
    chmodSync(path.join(repoPath, 'scripts', 'quirky-vm', 'start.sh'), 0o755)
    chmodSync(path.join(repoPath, 'scripts', 'quirky-vm', 'cleanup.sh'), 0o755)

    const report = await doctor('cloud-sandbox', repoPath)

    expectPassed(report)
    expect(report.checks).toEqual(
      expect.arrayContaining([
        check('quirky_yaml.parse', 'pass'),
        check('recipe.exists', 'pass'),
        check('recipe.create', 'pass'),
        check('recipe.destroy', 'pass')
      ])
    )
    expect(callMock).not.toHaveBeenCalled()
  })

  it('warns when vm recipe doctor finds no cleanup hook', async () => {
    const repoPath = recipeRepo('manual-sandbox', ['    create: ./scripts/quirky-vm/start.sh'], {
      'start.sh': '#!/bin/sh\n'
    })

    const report = await doctor('manual-sandbox', repoPath)

    expectPassed(report)
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        id: 'recipe.destroy',
        status: 'warn',
        remediation: 'Add destroy or explicitly set destroy: none.'
      })
    )
  })

  it('runs vm recipe doctor provision mode and invokes cleanup', async () => {
    const pairingCode = encodePairingOffer({
      v: PAIRING_OFFER_VERSION,
      endpoint: 'ws://sandbox.example.com:6767',
      deviceToken: 'token',
      publicKeyB64: 'public-key'
    })
    const result = { schemaVersion: 1, pairingCode, projectRoot: '/workspace/repo' }
    const repoPath = recipeRepo(
      'cloud-sandbox',
      [`    create: ${nodeHook('start.js')}`, `    destroy: ${nodeHook('cleanup.js')}`],
      {
        'start.js': `console.log(${JSON.stringify(JSON.stringify(result))})`,
        'cleanup.js': [
          "const fs = require('fs')",
          "const input = fs.readFileSync(0, 'utf8')",
          'const payload = JSON.parse(input)',
          "fs.writeFileSync('cleanup-ran.json', JSON.stringify(payload))"
        ].join('\n')
      }
    )
    hookChild({ stdout: JSON.stringify(result) })
    const cleanupChild = hookChild()

    const report = await doctor('cloud-sandbox', repoPath, '--provision')

    expectPassed(report)
    expect(report.checks).toEqual(
      expect.arrayContaining([
        check('recipe.provision', 'pass'),
        check('recipe.result.endpoint.public_ws', 'warn'),
        check('recipe.result.project_root', 'pass'),
        check('recipe.destroy.run', 'pass')
      ])
    )
    // The transcript carries both stages so the agent can self-diagnose.
    expect(report.provisionTranscript?.provision.exitCode).toBe(0)
    expect(report.provisionTranscript?.destroy?.exitCode).toBe(0)
    expect(JSON.parse(String(cleanupChild.stdin.end.mock.calls[0]?.[0]))).toMatchObject({
      recipeId: 'cloud-sandbox',
      recipeResult: { projectRoot: '/workspace/repo' }
    })
  })

  it('returns the full create transcript when provision fails so the agent can self-diagnose', async () => {
    const repoPath = recipeRepo(
      'cloud-sandbox',
      [`    create: ${nodeHook('start.js')}`, '    destroy: none'],
      { 'start.js': 'process.exit(0)' }
    )
    // create emits a non-JSON line to stdout + a real diagnostic to stderr, then exits 0
    hookChild({
      stdout: 'Provisioning sandbox...\n',
      stderr: 'vercel: error: missing scope\n'
    })

    const report = await doctor('cloud-sandbox', repoPath, '--provision')

    expect(report.ok).toBe(false)
    expect(report.checks).toEqual(expect.arrayContaining([check('recipe.provision', 'fail')]))
    // The agent gets the full create output, not a 500-char tail.
    expect(report.provisionTranscript?.provision.stdout).toContain('Provisioning sandbox...')
    expect(report.provisionTranscript?.provision.stderr).toContain('missing scope')
    expect(report.provisionTranscript?.provision.parseError).toBeTruthy()
  })
})
