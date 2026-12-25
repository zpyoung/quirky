import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PI_BOLT_CHECK_IDS } from '../../../src/shared/pi-bolt-harness-compatibility.ts'
import {
  buildResults,
  formatSummary,
  missingCheckIds,
  nothingFailed,
  redactText,
  saveResults
} from './probe-results.mjs'

const identity = { homeDir: '/Users/probe-person', userName: 'probe-person' }
const versions = {
  piBoltVersion: '1.6.0',
  piVersion: '1.10.0',
  platform: 'darwin-arm64',
  extensionBuild: `sha256:${'0a'.repeat(32)}`
}
const works = (id) => ({ id, title: id, model: 'stand-in', status: 'works' })
const resultsWith = (...checks) => buildResults({ ...versions, checks })

const failing = vi.hoisted(() => ({ step: null }))
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    writeFileSync(file, data, options) {
      if (failing.step !== 'write') {
        return actual.writeFileSync(file, data, options)
      }
      actual.writeFileSync(file, data.slice(0, 10), options)
      throw new Error('disk full')
    },
    renameSync(from, to) {
      if (failing.step === 'rename') {
        throw new Error('disk full')
      }
      return actual.renameSync(from, to)
    }
  }
})

let directory
beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'probe-results-test-'))
})
afterEach(() => {
  failing.step = null
  rmSync(directory, { recursive: true, force: true })
})

describe('results shape', () => {
  it('keeps only the fields that belong to each status, in check order', () => {
    const results = resultsWith(
      { ...works('extension-loading'), actual: 'stray', extra: 1 },
      {
        id: 'versions',
        title: 'Versions',
        model: 'none',
        status: 'could-not-check',
        reason: 'offline',
        expected: 'stray'
      }
    )

    expect(results).toEqual({
      formatVersion: 2,
      ...versions,
      checks: [
        {
          id: 'versions',
          title: 'Versions',
          model: 'none',
          status: 'could-not-check',
          reason: 'offline'
        },
        { id: 'extension-loading', title: 'extension-loading', model: 'stand-in', status: 'works' }
      ],
      modules: expect.any(Array)
    })
  })
})

describe('passing', () => {
  const all = PI_BOLT_CHECK_IDS.map(works)

  it('needs a result for every check', () => {
    expect(nothingFailed(resultsWith(...all))).toBe(true)
    expect(nothingFailed(resultsWith(...all.slice(1)))).toBe(false)
    expect(missingCheckIds(resultsWith(...all.slice(2)))).toEqual(PI_BOLT_CHECK_IDS.slice(0, 2))
  })

  it.each([
    ['unsupported', true],
    ['skipped', true],
    ['could-not-check', false]
  ])('counts %s as harmless: %s', (status, harmless) => {
    const results = resultsWith({ ...all[0], status, reason: 'why' }, ...all.slice(1))

    expect(nothingFailed(results)).toBe(harmless)
  })

  it('summarizes each status and names the checks with no result', () => {
    const summary = formatSummary(
      resultsWith(
        { ...works('versions'), title: 'Versions' },
        {
          ...works('branch-back'),
          title: 'Branch back',
          status: 'does-not-work',
          expected: 'the earlier point',
          actual: 'the latest message'
        },
        {
          ...works('context-clearing'),
          title: 'Context clearing',
          status: 'could-not-check',
          reason: 'not signed in'
        },
        {
          ...works('native-signed-compaction'),
          title: 'Native signed compaction',
          status: 'unsupported',
          reason: 'this build has none'
        },
        { ...works('signed-compaction'), title: 'Paid', status: 'skipped', reason: 'not asked for' }
      )
    )

    expect(summary).toContain('Pi-Bolt 1.6.0, Pi 1.10.0')
    expect(summary).toContain('✓ Versions: works')
    expect(summary).toContain("✗ Branch back: doesn't work")
    expect(summary).toContain('expected: the earlier point')
    expect(summary).toContain('got: the latest message')
    expect(summary).toContain("? Context clearing: couldn't check")
    expect(summary).toContain('reason: not signed in')
    expect(summary).toContain('- Native signed compaction: not supported by this build')
    expect(summary).toContain('- Paid: skipped')
    expect(summary).toContain(
      "1 work, 1 don't work, 1 unsupported, 1 skipped, 1 couldn't be checked"
    )
    expect(summary).toContain('No result for: plain-chat, extension-loading')
    expect(summary).toContain('branch-back (does-not-work): expected: the earlier point')
  })
})

describe('results file', () => {
  it('is named for the version and platform, has no date and replaces only that file', () => {
    const older = buildResults({ ...versions, piBoltVersion: '1.5.0', checks: [] })
    writeFileSync(path.join(directory, '1.6.0.json'), 'the first baseline')
    saveResults(older, { directory, ...identity })
    const file = saveResults(resultsWith(works('versions')), { directory, ...identity })
    const first = readFileSync(file, 'utf8')
    saveResults(resultsWith(works('versions')), { directory, ...identity })

    expect(path.basename(file)).toBe('1.6.0-darwin-arm64.json')
    expect(readFileSync(file, 'utf8')).toBe(first)
    expect(JSON.parse(first)).toEqual(resultsWith(works('versions')))
    expect(first.endsWith('\n')).toBe(true)
    expect(readdirSync(directory).sort()).toEqual([
      '1.5.0-darwin-arm64.json',
      '1.6.0-darwin-arm64.json',
      '1.6.0.json'
    ])
    expect(readFileSync(path.join(directory, '1.6.0.json'), 'utf8')).toBe('the first baseline')
  })

  it.each(['write', 'rename'])('keeps the previous file when the %s fails', (step) => {
    const file = saveResults(resultsWith(works('versions')), { directory, ...identity })
    const previous = readFileSync(file, 'utf8')
    failing.step = step

    expect(() => saveResults(resultsWith(works('block-edit')), { directory, ...identity })).toThrow(
      'disk full'
    )
    expect(readFileSync(file, 'utf8')).toBe(previous)
    expect(readdirSync(directory)).toEqual(['1.6.0-darwin-arm64.json'])
  })

  it.each([
    ['the home directory', 'failed at /Users/probe-person/project'],
    ['the user name', 'signed in as Probe-Person'],
    ['an email address', 'account someone@example.com'],
    ['a token-like string', 'key sk-ant-oat01-abcdefgh12345678'],
    ['a token-like string', 'header Bearer abcdefghijklmnop123456'],
    ['a token-like string', 'id 0123456789abcdef0123456789abcdef'],
    ['a token-like string', 'jwt eyJhbGciOiJ9.eyJzdWIiOiIxIn0.c2ln']
  ])('refuses to save %s', (kind, actual) => {
    const results = resultsWith({
      ...works('versions'),
      status: 'does-not-work',
      expected: 'fine',
      actual
    })

    let refusal
    try {
      saveResults(results, { directory, ...identity })
    } catch (error) {
      refusal = error.message
    }

    expect(refusal).toContain(`versions actual contains ${kind}`)
    expect(refusal).not.toContain(actual)
    expect(readdirSync(directory)).toEqual([])
  })

  it('refuses a result the host could not read back', () => {
    const results = resultsWith({ ...works('versions'), title: '' })

    expect(() => saveResults(results, { directory, ...identity })).toThrow('title')
    expect(readdirSync(directory)).toEqual([])
  })

  it('saves the option names the checks report', () => {
    const reason =
      'rejected context-management-2025-06-27, clear_tool_uses_20250919 and fine-grained-tool-streaming-2025-05-14 on claude-sonnet-5-6'
    const results = resultsWith({ ...works('versions'), status: 'could-not-check', reason })

    expect(() => saveResults(results, { directory, ...identity })).not.toThrow()
  })

  it('redacts paths and account details from text it did not write', () => {
    const redacted = redactText(
      "ENOENT: open '/private/var/folders/ab/T/x/a.txt' for probe-person <a@b.io> sk-ant-abcdefgh12345678",
      identity
    )

    expect(redacted).toBe("ENOENT: open '<path>' for <user> <<email>> <token>")
  })
})
