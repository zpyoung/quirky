import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseAudit, parseBatch, reviewScreens } from './ui-visual-review.mjs'

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('synthetic')
])
const PASS = Object.fromEntries(
  [
    'consistency',
    'hierarchy',
    'craft',
    'simplicity',
    'interaction',
    'accessibility',
    'resilience',
    'copy'
  ].map((d) => [d, 'pass'])
)
const screen = (label, patch = {}) => ({ label, ratings: { ...PASS }, issues: [], ...patch })
const completion = (content) => ({
  ok: true,
  status: 200,
  text: async () => JSON.stringify({ choices: [{ message: { content } }] })
})
const payload = (screens, fixes = []) => JSON.stringify({ screens, topFixes: fixes })

let dir
let summary
const savedEnv = { ...process.env }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ui-visual-review-'))
  summary = join(dir, 'summary.md')
  process.env.OPENAI_API_KEY = 'test-key'
  delete process.env.UI_REVIEW_MODEL
  process.env.GITHUB_STEP_SUMMARY = summary
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  for (const key of ['OPENAI_API_KEY', 'UI_REVIEW_MODEL', 'GITHUB_STEP_SUMMARY']) {
    if (savedEnv[key] === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = savedEnv[key]
    }
  }
  vi.restoreAllMocks()
})

const png = (name) => {
  writeFileSync(join(dir, name), PNG)
  return name
}
const group = (labels) => ({
  name: 'settings',
  intent: 'Configure',
  reference: 'STYLEGUIDE settings rows',
  interactions: 'Tab and Enter',
  images: labels.map((label) => ({ label, path: `${label}.png` }))
})
// Fake transport: one clean screen per SCREEN label, unless overridden.
function echo(overrides = {}) {
  return vi.fn(async (url, init) => {
    const body = JSON.parse(init.body)
    const text = body.messages
      .flatMap((m) => (Array.isArray(m.content) ? m.content : []))
      .filter((p) => p.type === 'text')
      .map((p) => p.text)
      .join('\n')
    const screens = [...text.matchAll(/SCREEN label="([^"]+)"/g)].map(
      (m) => overrides[m[1]] ?? screen(m[1])
    )
    return completion(
      payload(
        screens,
        screens.flatMap((s) => s.issues.map((i) => i.fix))
      )
    )
  })
}
const run = (groups, request, extra = {}) =>
  reviewScreens({ groups, request, baseDir: dir, ...extra })

describe('parsers', () => {
  it('accepts valid payloads and rejects missing ratings, wrong labels, bad audit ids', () => {
    expect(parseBatch(payload([screen('a')]), ['a']).screens[0].ratings).toEqual(PASS)
    const ratings = { ...PASS }
    delete ratings.copy
    expect(() => parseBatch(payload([screen('a', { ratings })]), ['a'])).toThrow(/copy/)
    expect(() => parseBatch(payload([screen('a'), screen('extra')]), ['a'])).toThrow()
    expect(() => parseBatch('not json', ['a'])).toThrow()
    expect(() =>
      parseAudit(
        JSON.stringify({
          ratings: PASS,
          recurringIssues: [{ theme: 'x', severity: 'minor', fix: 'y', affected: ['ghost'] }],
          topFixes: ['y']
        }),
        ['g :: a']
      )
    ).toThrow()
  })
})

describe('reviewScreens', () => {
  it('passes a clean review with real data-URL images, default model, and a key-free summary', async () => {
    png('desktop.png')
    png('phone.png')
    const request = echo()
    const result = await run([group(['desktop', 'phone'])], request)
    expect(result).toMatchObject({
      pass: true,
      verdict: 'pass',
      coverage: { supplied: 2, reviewed: 2 }
    })
    const init = request.mock.calls[0][1]
    expect(request.mock.calls[0][0]).toBe('https://api.openai.com/v1/chat/completions')
    expect(JSON.parse(init.body).model).toBe('gpt-5-mini')
    expect(init.body).toContain('data:image/png;base64,')
    expect(init.body).not.toContain(dir)
    const md = readFileSync(summary, 'utf8')
    expect(md).toContain('UI visual review — pass')
    expect(md).not.toContain('test-key')
  })

  it('fails closed on HTTP errors and still writes a report without leaking the key', async () => {
    png('desktop.png')
    const request = vi.fn(async () => ({
      ok: false,
      status: 503,
      text: async () => 'down test-key'
    }))
    const result = await run([group(['desktop'])], request)
    expect(result.pass).toBe(false)
    expect(result.verdict).toBe('error')
    const md = readFileSync(summary, 'utf8')
    expect(md).toContain('503')
    expect(md).not.toContain('test-key')
  })

  it('fails closed on malformed model output and on incomplete coverage', async () => {
    png('desktop.png')
    png('phone.png')
    const malformed = await run(
      [group(['desktop'])],
      vi.fn(async () => completion('nope'))
    )
    expect(malformed).toMatchObject({ pass: false, verdict: 'error' })
    const short = await run(
      [group(['desktop', 'phone'])],
      vi.fn(async () => completion(payload([screen('desktop')])))
    )
    expect(short).toMatchObject({ pass: false, verdict: 'error', coverage: { reviewed: 0 } })
  })

  it('returns needs-work (not error) for a complete non-pass review', async () => {
    png('desktop.png')
    const request = echo({
      desktop: screen('desktop', {
        ratings: { ...PASS, hierarchy: 'needs-work' },
        issues: [
          {
            severity: 'needs-work',
            element: 'Save',
            issue: 'Two primaries compete',
            fix: 'Keep one default button'
          }
        ]
      })
    })
    const result = await run([group(['desktop'])], request)
    expect(result).toMatchObject({ pass: false, verdict: 'needs-work', errors: [] })
    expect(result.topFixes[0]).toContain('one default')
    expect(result.summaryMarkdown).toContain('Save')
  })

  it('never calls the API without a key, and rejects unsafe image paths', async () => {
    png('desktop.png')
    const request = vi.fn(async () => completion(payload([screen('desktop')])))
    delete process.env.OPENAI_API_KEY
    expect((await run([group(['desktop'])], request)).pass).toBe(false)
    process.env.OPENAI_API_KEY = 'test-key'
    const unsafe = { ...group(['desktop']), images: [{ label: 'desktop', path: '../secret.png' }] }
    expect((await run([unsafe], request)).pass).toBe(false)
    expect(request).not.toHaveBeenCalled()
  })
})
