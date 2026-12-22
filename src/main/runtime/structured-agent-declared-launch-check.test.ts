import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { ApprovedPluginAgent } from '../../shared/plugins/plugin-approval'
import {
  checkDeclaredAgentLaunch,
  readDeclaredAgentVersion,
  satisfiesDeclaredVersionRange
} from './structured-agent-declared-launch-check'
import { testApprovedAgent } from '../plugins/plugin-agent-registration.test-support'

const directory = mkdtempSync(join(tmpdir(), 'quirky-declared-agent-'))
afterAll(() => rmSync(directory, { recursive: true, force: true }))

function program(name: string, output: string): string {
  const path = join(directory, name)
  writeFileSync(path, `#!/bin/sh\necho '${output}'\n`)
  chmodSync(path, 0o755)
  return path
}

const check = (approved: ApprovedPluginAgent | undefined) =>
  checkDeclaredAgentLaunch({
    approved,
    env: { PATH: '/usr/bin:/bin' },
    cwd: directory,
    startUnder: () => async (_program, start) => start()
  })

const OLD = 'Pi-Bolt 0.9.2, Pi 1.10.0'

describe('the version a declared agent prints', () => {
  it('is the first one after its label, not another program’s', () => {
    expect(readDeclaredAgentVersion('Pi-Bolt 1.5.0, Pi 1.10.0', 'Pi-Bolt')).toBe('1.5.0')
    expect(readDeclaredAgentVersion('Pi 1.10.0', 'Pi-Bolt')).toBeNull()
    expect(readDeclaredAgentVersion(`${' '.repeat(4096)}Pi-Bolt 1.5.0`, 'Pi-Bolt')).toBeNull()
  })

  it('keeps a pre-release, ignores what follows it, and matches the label’s case', () => {
    const line = 'Pi-Bolt 1.5.0, Pi 1.10.0, darwin-arm64, JIT off'
    expect(readDeclaredAgentVersion(line, 'Pi-Bolt')).toBe('1.5.0')
    expect(readDeclaredAgentVersion('Pi-Bolt 1.5.0-rc.1', 'Pi-Bolt')).toBe('1.5.0-rc.1')
    expect(readDeclaredAgentVersion('pi 1.5.0', 'Pi-Bolt')).toBeNull()
  })

  it('has to meet every comparator of the supported range', () => {
    expect(satisfiesDeclaredVersionRange('1.5.0', '>=1.4.0 <2.0.0')).toBe(true)
    expect(satisfiesDeclaredVersionRange('2.0.0', '>=1.4.0 <2.0.0')).toBe(false)
    expect(satisfiesDeclaredVersionRange('0.9.2', '>=1.4.0 <2.0.0')).toBe(false)
    expect(satisfiesDeclaredVersionRange('1.4.0', '1.4.0')).toBe(true)
  })

  it.each([
    ['1.5.0', '>=1.5.0 <2.0.0', true],
    ['1.9.9', '>=1.5.0 <2.0.0', true],
    ['2.0.0', '>=1.5.0 <2.0.0', false],
    ['2.0.0-beta.1', '>=1.5.0 <2.0.0', false],
    ['1.6.0-rc.1', '>=1.5.0 <2.0.0', false],
    ['1.6.0-rc.2', '>=1.6.0-rc.1 <2.0.0', true],
    ['1.5.0-rc.1', '>=1.4.0 <2.0.0', false]
  ])(
    'counts a pre-release only where a comparator names one of its release: %s in %s',
    (version, range, met) => {
      expect(satisfiesDeclaredVersionRange(version, range)).toBe(met)
    }
  )
})

describe('pre-release words in a supported range', () => {
  it('are compared in ASCII order, as SemVer says', () => {
    expect(satisfiesDeclaredVersionRange('1.5.0-BETA', '>=1.5.0-alpha')).toBe(false)
    expect(satisfiesDeclaredVersionRange('1.5.0-alpha', '>=1.5.0-BETA')).toBe(true)
    expect(satisfiesDeclaredVersionRange('1.5.0-beta', '>=1.5.0-alpha')).toBe(true)
  })
})

describe('checks before a declared agent starts', () => {
  it('names the program first, then the approval, then the release', async () => {
    const old = program('old', OLD)
    const gone = testApprovedAgent({ resolvedPath: join(directory, 'gone'), problem: 'changed' })

    await expect(check(gone)).resolves.toEqual({
      kind: 'program-missing',
      install: 'brew install pi-bolt'
    })
    await expect(
      check(testApprovedAgent({ resolvedPath: old, problem: 'changed' }))
    ).resolves.toEqual({ kind: 'approval-needed' })
    await expect(check(testApprovedAgent({ resolvedPath: old }))).resolves.toEqual({
      kind: 'version-unsupported',
      found: '0.9.2',
      supported: '>=1.4.0 <2.0.0',
      install: 'brew install pi-bolt'
    })
    await expect(check(undefined)).resolves.toEqual({ kind: 'approval-needed' })
  })

  it('admits a supported release', async () => {
    const resolvedPath = program('current', 'Pi-Bolt 1.5.0, Pi 1.10.0')

    await expect(check(testApprovedAgent({ resolvedPath }))).resolves.toBeNull()
  })
})
