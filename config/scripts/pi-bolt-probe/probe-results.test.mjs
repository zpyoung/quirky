import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CHECK_IDS,
  allChecksWork,
  buildResults,
  formatSummary,
  missingCheckIds,
  redactText,
  saveResults
} from './probe-results.mjs'

const identity = { homeDir: '/Users/probe-person', userName: 'probe-person' }
const versions = { piBoltVersion: '1.6.0', piVersion: '1.10.0' }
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
  it('lists the twelve checks in order', () => {
    expect(CHECK_IDS).toEqual([
      'versions',
      'extension-loading',
      'save-before-edit',
      'block-edit',
      'broken-extension',
      'trim-output',
      'branch-back',
      'close-and-reopen',
      'change-request',
      'claude-5-6-model',
      'context-clearing',
      'signed-compaction'
    ])
  })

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
      formatVersion: 1,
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
      ]
    })
  })
})

describe('passing', () => {
  it('needs a working result for every check', () => {
    const all = CHECK_IDS.map(works)

    expect(allChecksWork(resultsWith(...all))).toBe(true)
    expect(allChecksWork(resultsWith(...all.slice(1)))).toBe(false)
    expect(
      allChecksWork(
        resultsWith(...all.slice(1), { ...all[0], status: 'could-not-check', reason: 'no' })
      )
    ).toBe(false)
    expect(missingCheckIds(resultsWith(...all.slice(2)))).toEqual(CHECK_IDS.slice(0, 2))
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
        }
      )
    )

    expect(summary).toContain('Pi-Bolt 1.6.0, Pi 1.10.0')
    expect(summary).toContain('✓ Versions: works')
    expect(summary).toContain("✗ Branch back: doesn't work")
    expect(summary).toContain('expected: the earlier point')
    expect(summary).toContain('got: the latest message')
    expect(summary).toContain("? Context clearing: couldn't check")
    expect(summary).toContain('reason: not signed in')
    expect(summary).toContain('No result for: extension-loading, save-before-edit')
  })
})

describe('results file', () => {
  it('is named for the version, has no date and replaces only that version', () => {
    const older = buildResults({ piBoltVersion: '1.5.0', piVersion: '1.9.0', checks: [] })
    saveResults(older, { directory, ...identity })
    const file = saveResults(resultsWith(works('versions')), { directory, ...identity })
    const first = readFileSync(file, 'utf8')
    saveResults(resultsWith(works('versions')), { directory, ...identity })

    expect(path.basename(file)).toBe('1.6.0.json')
    expect(readFileSync(file, 'utf8')).toBe(first)
    expect(JSON.parse(first)).toEqual(resultsWith(works('versions')))
    expect(first.endsWith('\n')).toBe(true)
    expect(readdirSync(directory).sort()).toEqual(['1.5.0.json', '1.6.0.json'])
  })

  it.each(['write', 'rename'])('keeps the previous file when the %s fails', (step) => {
    const file = saveResults(resultsWith(works('versions')), { directory, ...identity })
    const previous = readFileSync(file, 'utf8')
    failing.step = step

    expect(() => saveResults(resultsWith(works('block-edit')), { directory, ...identity })).toThrow(
      'disk full'
    )
    expect(readFileSync(file, 'utf8')).toBe(previous)
    expect(readdirSync(directory)).toEqual(['1.6.0.json'])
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
