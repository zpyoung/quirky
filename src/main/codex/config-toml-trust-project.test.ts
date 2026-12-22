import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import {
  escapeTomlString,
  upsertProjectTrustLevel,
  upsertProjectTrustLevelInContent
} from './config-toml-trust'
import {
  createTrustConfigFixture,
  removeTrustConfigFixture
} from './config-toml-trust-test-fixtures'

let tmpDir: string
let configPath: string

beforeEach(() => {
  const fixture = createTrustConfigFixture()
  tmpDir = fixture.tmpDir
  configPath = fixture.configPath
})

afterEach(() => {
  removeTrustConfigFixture(tmpDir)
})

describe('upsertProjectTrustLevel', () => {
  it('creates a projects trust block when the config is empty', () => {
    expect(upsertProjectTrustLevelInContent('', '/tmp/codex-ws', 'trusted')).toBe(
      ['[projects."/tmp/codex-ws"]', 'trust_level = "trusted"', ''].join('\n')
    )
  })

  it('uses Codex canonicalized project paths when the project exists', () => {
    const nestedDir = join(tmpDir, 'nested')
    const projectDir = join(tmpDir, 'project')
    mkdirSync(nestedDir)
    mkdirSync(projectDir)
    const aliasedProjectPath = join(nestedDir, '..', 'project')
    const trustedPath = realpathSync.native(aliasedProjectPath)
    const trustedTomlPath = escapeTomlString(trustedPath)

    expect(upsertProjectTrustLevelInContent('', aliasedProjectPath, 'trusted')).toBe(
      [`[projects."${trustedTomlPath}"]`, 'trust_level = "trusted"', ''].join('\n')
    )
  })

  it('updates an existing project block without touching unrelated keys', () => {
    const original = [
      'model = "gpt-5.5"',
      '',
      '[projects."/tmp/codex-ws"]',
      'notes = "keep"',
      'trust_level = "untrusted"',
      '',
      '[profiles.default]',
      'sandbox_mode = "workspace-write"',
      ''
    ].join('\n')

    const updated = upsertProjectTrustLevelInContent(original, '/tmp/codex-ws', 'trusted')

    expect(updated).toContain('model = "gpt-5.5"')
    expect(updated).toContain('[projects."/tmp/codex-ws"]\nnotes = "keep"')
    expect(updated).toContain('trust_level = "trusted"')
    expect(updated).not.toContain('trust_level = "untrusted"')
    expect(updated).toContain('[profiles.default]\nsandbox_mode = "workspace-write"')
  })

  it('adds trust_level to an existing project block that does not have one', () => {
    const original = [
      '[projects."/tmp/codex-ws"]',
      'notes = "keep"',
      '',
      '[other]',
      'value = 1',
      ''
    ].join('\n')

    const updated = upsertProjectTrustLevelInContent(original, '/tmp/codex-ws', 'trusted')

    expect(updated).toContain(
      ['[projects."/tmp/codex-ws"]', 'trust_level = "trusted"', 'notes = "keep"'].join('\n')
    )
    expect(updated).toContain('[other]\nvalue = 1')
  })

  it('updates a Codex literal-string project block without duplicating it', () => {
    const original = ["[projects.'/home/u/gemini_etl']", 'trust_level = "untrusted"', ''].join('\n')

    const updated = upsertProjectTrustLevelInContent(original, '/home/u/gemini_etl', 'trusted', {
      alreadyCanonical: true
    })

    expect(updated.match(/\[projects\./g)).toHaveLength(1)
    expect(updated).toContain("[projects.'/home/u/gemini_etl']")
    expect(updated).toContain('trust_level = "trusted"')
    expect(updated).not.toContain('[projects."/home/u/gemini_etl"]')
  })

  it('keeps case-distinct project paths as separate trust blocks', () => {
    const existingPath = '/home/u/Repo'
    const incomingPath = '/home/u/repo'
    const original = [`[projects.'${existingPath}']`, 'trust_level = "untrusted"', ''].join('\n')

    const updated = upsertProjectTrustLevelInContent(original, incomingPath, 'trusted', {
      alreadyCanonical: true
    })

    expect(updated.match(/\[projects\./g)).toHaveLength(2)
    expect(updated).toContain(`[projects.'${existingPath}']`)
    // Why: serializer writes basic-string headers via escapeTomlString; assert that exact form.
    expect(updated).toContain(`[projects."${escapeTomlString(incomingPath)}"]`)
    expect(updated).toContain('trust_level = "untrusted"')
    expect(updated).toContain('trust_level = "trusted"')
  })

  it('matches a literal-string POSIX project path containing a quote and backslash', () => {
    const projectPath = '/tmp/with"quote\\and-backslash'
    const original = [`[projects.'${projectPath}']`, 'trust_level = "untrusted"', ''].join('\n')

    const updated = upsertProjectTrustLevelInContent(original, projectPath, 'trusted', {
      alreadyCanonical: true
    })

    expect(updated.match(/\[projects\./g)).toHaveLength(1)
    expect(updated).toContain(`[projects.'${projectPath}']`)
    expect(updated).toContain('trust_level = "trusted"')
  })

  it('preserves an already-canonical remote project path', () => {
    // Why: SSH paths resolve on the remote; local realpath would canonicalize the wrong machine.
    const updated = upsertProjectTrustLevelInContent('', '/home/nw/repo', 'trusted', {
      alreadyCanonical: true
    })

    expect(updated).toBe(['[projects."/home/nw/repo"]', 'trust_level = "trusted"', ''].join('\n'))
  })

  it('writes config.toml and avoids rewriting an already-trusted project', () => {
    upsertProjectTrustLevel(configPath, '/tmp/codex-ws', 'trusted')
    const firstWrite = readFileSync(configPath, 'utf-8')

    rmSync(`${configPath}.bak`, { force: true })
    upsertProjectTrustLevel(configPath, '/tmp/codex-ws', 'trusted')

    expect(readFileSync(configPath, 'utf-8')).toBe(firstWrite)
    expect(existsSync(`${configPath}.bak`)).toBe(false)
  })
})
