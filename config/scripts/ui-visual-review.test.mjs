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
    expect(() =>
      parseBatch(payload([screen('a', { ratings: { ...PASS, copy: ['pass'] } })]), ['a'])
    ).toThrow(/rating copy missing\/invalid/)
    expect(() => parseBatch(payload([screen('extra')]), ['a'])).toThrow(/bad label extra/)
    expect(() => parseBatch(payload([screen('a'), screen('a')]), ['a', 'b'])).toThrow(/bad label a/)
    expect(() => parseBatch('not json', ['a'])).toThrow()
    expect(() =>
      parseAudit(
        JSON.stringify({
          ratings: PASS,
          recurringIssues: [
            { theme: 'x', severity: 'minor', fix: 'y', affected: ['g :: a', 'ghost'] }
          ],
          topFixes: ['y']
        }),
        ['g :: a', 'g :: b']
      )
    ).toThrow(/audit issue 1/)
  })

  it.each([['g :: a'], ['g :: a', 'g :: a']].map((affected) => [affected]))(
    'rejects recurring issues without two distinct affected screenshots (%j)',
    (affected) => {
      expect(() =>
        parseAudit(
          JSON.stringify({
            ratings: PASS,
            recurringIssues: [{ theme: 'x', severity: 'minor', fix: 'y', affected }],
            topFixes: ['y']
          }),
          ['g :: a', 'g :: b']
        )
      ).toThrow(/audit issue 1/)
    }
  )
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

  it('reports blocking cross-screen drift even when each screen passes', async () => {
    png('desktop.png')
    png('phone.png')
    const affected = ['settings :: desktop', 'settings :: phone']
    const issue = {
      theme: 'Inconsistent action placement',
      severity: 'blocking',
      fix: 'Use the same placement for both screens',
      affected
    }
    const screenReview = echo()
    const request = async (url, init) => {
      const [system, user] = JSON.parse(init.body).messages
      if (!system.content.includes('AUDIT:')) {
        return screenReview(url, init)
      }
      const [settings] = JSON.parse(user.content[0].text)
      expect(settings.screens.map(({ id }) => id)).toEqual(affected)
      return completion(
        JSON.stringify({ ratings: PASS, recurringIssues: [issue], topFixes: [issue.fix] })
      )
    }
    const result = await run([group(['desktop', 'phone'])], request, { audit: true })
    expect(result).toMatchObject({
      verdict: 'blocking',
      pass: false,
      audit: { recurringIssues: [issue] },
      errors: []
    })
    expect(result.summaryMarkdown).toContain(issue.theme)
  })

  it('compares a historical capture beside its current image without counting old drift as current', async () => {
    const labels = ['one', 'two', 'three', 'previous', 'current']
    labels.forEach((label) => png(`${label}.png`))
    const comparison = group(labels)
    comparison.images[3].historical = true
    const previous = screen('previous', {
      ratings: { ...PASS, consistency: 'blocking' },
      issues: [
        { severity: 'blocking', element: 'Old action', issue: 'Duplicated', fix: 'Remove it' }
      ]
    })
    const screenReview = echo({ previous })
    const request = async (url, init) => {
      const [system, user] = JSON.parse(init.body).messages
      if (!system.content.includes('AUDIT:')) {
        return screenReview(url, init)
      }
      const [settings] = JSON.parse(user.content[0].text)
      expect(settings.screens.map(({ id }) => id)).toEqual(
        ['one', 'two', 'three', 'current'].map((label) => `settings :: ${label}`)
      )
      return completion(JSON.stringify({ ratings: PASS, recurringIssues: [], topFixes: [] }))
    }
    const result = await run([comparison], request, { audit: true })
    expect(result).toMatchObject({ pass: true, audit: { recurringIssues: [] }, errors: [] })
    expect(result.summaryMarkdown).toContain('Old action')
    expect(result.summaryMarkdown).toContain('Remove it')
    expect(result.topFixes).not.toContain('Remove it')
    const requests = screenReview.mock.calls.map(([, init]) => init.body)
    expect(requests.find((body) => body.includes('SCREEN label=\\"previous\\"'))).toContain(
      'SCREEN label=\\"current\\"'
    )
  })

  it('writes a complete report even when the step summary is bounded', async () => {
    const labels = ['one', 'two', 'three', 'four']
    labels.forEach((label) => png(`${label}.png`))
    const issues = Array.from({ length: 20 }, (_, index) => ({
      element: `Control ${index + 1}`,
      severity: 'minor',
      issue: 'Observed issue '.repeat(60),
      fix: 'Recommended change '.repeat(45)
    }))
    const reportPath = join(dir, 'report.md')
    const result = await run(
      [group(labels)],
      async () =>
        completion(
          payload(
            labels.map((label) => screen(label, { issues })),
            ['A fix']
          )
        ),
      { reportPath }
    )
    const report = readFileSync(reportPath, 'utf8')
    expect(result).toMatchObject({ verdict: 'needs-work', errors: [] })
    expect(report.match(/Control 20/g)).toHaveLength(labels.length)
    expect(report.length).toBeGreaterThan(50_000)
    const md = readFileSync(summary, 'utf8')
    expect(md.length).toBeLessThan(50_000)
    expect(md).toContain('visual-review-report')
  })

  it('preserves completed reviews and skips later requests after the overall deadline', async () => {
    const labels = ['one', 'two', 'three', 'four', 'five']
    labels.forEach((label) => png(`${label}.png`))
    const deadline = new AbortController()
    const request = vi.fn(async () => {
      deadline.abort()
      return completion(payload(labels.slice(0, 4).map((label) => screen(label))))
    })
    const result = await run([group(labels)], request, { audit: true, signal: deadline.signal })
    expect(result).toMatchObject({
      pass: false,
      verdict: 'error',
      coverage: { supplied: 5, reviewed: 4 }
    })
    expect(result.summaryMarkdown).toContain('time budget')
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('never calls the API without a key, and rejects unsafe image paths', async () => {
    png('desktop.png')
    const request = vi.fn(async () => completion(payload([screen('desktop')])))
    delete process.env.OPENAI_API_KEY
    expect((await run([group(['desktop'])], request)).pass).toBe(false)
    process.env.OPENAI_API_KEY = 'test-key'
    const unsafe = { ...group(['desktop']), images: [{ label: 'desktop', path: '../desktop.png' }] }
    const baseDir = mkdtempSync(join(dir, 'screens-'))
    const result = await run([unsafe], request, { baseDir })
    expect(result.pass).toBe(false)
    expect(result.errors[0].message).toMatch(/safe relative basename/)
    expect(request).not.toHaveBeenCalled()
  })
})
