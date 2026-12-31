import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { relative } from 'node:path'

// Playwright copies attachments to hashed paths. Bind the uploaded PNG to its passing test by content.
export default class UiEvidenceReporter {
  tests = []

  onTestEnd(test, result) {
    if (result.status !== 'passed' || test.expectedStatus !== 'passed') {
      return
    }
    const screenshots = result.attachments
      .filter(({ contentType, path }) => contentType === 'image/png' && path)
      .map(({ name, path }) => ({
        name,
        digest: createHash('sha256').update(readFileSync(path)).digest('hex')
      }))
    this.tests.push({
      spec: relative(process.cwd(), test.location.file),
      title: test.title,
      screenshots
    })
  }

  onEnd(result) {
    if (result.status === 'passed' && this.tests.length) {
      mkdirSync('test-results', { recursive: true })
      writeFileSync(
        'test-results/ui-receipt.json',
        JSON.stringify({
          sourceSha: process.env.QUIRKY_UI_SOURCE_SHA,
          runId: Number(process.env.GITHUB_RUN_ID),
          tests: this.tests
        })
      )
    }
  }
}
