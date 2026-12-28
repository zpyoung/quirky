import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { expect, it } from 'vitest'
import { collectProof, screenCases } from './ui-review-evidence.mjs'

const spec = 'tests/e2e/gallery.spec.ts'
const interaction = 'tests/e2e/interaction.spec.ts'
const entry = { runId: 42, sourceSha: 'a'.repeat(40), specs: [spec, interaction] }
const png = PNG.sync.write(new PNG({ width: 1, height: 1 }))
const attachment = 'test-results/capture.png'

it('collects reporter receipts across separate screenshot and interaction lanes without failed attempts', () => {
  const root = mkdtempSync(join(tmpdir(), 'ui-evidence-receipts-'))
  try {
    const reporterUrl = new URL('../../tests/ui-evidence-reporter.mjs', import.meta.url).href
    const lane = (id, file, screenshots) => {
      const cwd = join(root, id)
      mkdirSync(cwd)
      if (screenshots) {
        mkdirSync(join(cwd, 'test-results'))
        writeFileSync(join(cwd, attachment), png)
      }
      execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
        import { resolve } from 'node:path';
        import Reporter from ${JSON.stringify(reporterUrl)};
        const reporter = new Reporter();
        const [file, path, capture] = process.argv.slice(1);
        const record = (title, expectedStatus, status, name) => reporter.onTestEnd(
          { expectedStatus, title, location: { file: resolve(file) } },
          { status, attachments: name ? [{ contentType: 'image/png', path, name }] : [] }
        );
        record('failed attempt', 'passed', 'failed', 'failed-image');
        record('expected failure', 'failed', 'failed', 'expected-failure-image');
        record('passed case', 'passed', 'passed', capture);
        reporter.onEnd({ status: 'passed' });
      `,
          file,
          attachment,
          screenshots ? 'passing-image' : ''
        ],
        {
          cwd,
          env: {
            ...process.env,
            QUIRKY_UI_SOURCE_SHA: entry.sourceSha,
            GITHUB_RUN_ID: String(entry.runId)
          }
        }
      )
      return {
        'ui-receipt.json': readFileSync(join(cwd, 'test-results/ui-receipt.json')),
        ...(screenshots && { [attachment]: png })
      }
    }
    const captures = lane('captures', spec, true)
    const keyboard = lane('interaction', interaction, false)
    const proof = collectProof(entry, [captures, keyboard])
    expect(proof.tests.map(({ spec, title }) => [spec, title])).toEqual([
      [spec, 'passed case'],
      [interaction, 'passed case']
    ])
    expect([...proof.images.keys()]).toEqual([`${spec}:passing-image`])
    expect(() => collectProof({ ...entry, specs: [interaction] }, [keyboard])).toThrow(/PNGs/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('rejects corrupt screenshot bytes even when they match a receipt digest', () => {
  const corrupt = png.subarray(0, 30)
  const receipt = {
    ...entry,
    tests: [
      {
        spec,
        title: 'passed case',
        screenshots: [
          { name: 'broken', digest: createHash('sha256').update(corrupt).digest('hex') }
        ]
      }
    ]
  }
  expect(() =>
    collectProof({ ...entry, specs: [spec] }, [
      {
        'ui-receipt.json': Buffer.from(JSON.stringify(receipt)),
        [attachment]: corrupt
      }
    ])
  ).toThrow(/broken.*PNG/)
})

it('rejects a capture that matches two same-spec surfaces, including an implicit surface', () => {
  const surface = { spec, prefix: 'gallery', platform: 'mobile' }
  const implicit = { ...surface, prefix: 'gallery-light-regular' }
  const name = 'gallery-light-regular-dark-narrow-error'
  const proof = { tests: [], images: new Map([[name, { spec, name, data: png }]]) }
  expect(() =>
    screenCases(proof, { states: ['error'], surfaces: [surface] }, surface, [surface, implicit])
  ).toThrow(/ambiguous.*gallery-light-regular-dark-narrow-error/)
})
