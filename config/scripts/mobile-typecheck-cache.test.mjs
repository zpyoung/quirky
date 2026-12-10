import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { parse } from 'yaml'

it('runs the mobile typechecks after install and collects failures on pull requests and main', () => {
  const workflow = parse(readFileSync('.github/workflows/mobile.yml', 'utf8'))
  for (const job of [workflow.jobs.verify, workflow.jobs['main-tests']]) {
    const steps = job.steps
    const install = steps.findIndex((step) => step.name === 'Install dependencies')
    const wait = steps.find((step) => step.wait)
    for (const id of ['production-types', 'test-types']) {
      const check = steps.find((step) => step.id === id)
      expect(check.if).toBeUndefined()
      expect(check.background).toBe(true)
      expect(check['continue-on-error']).toBeUndefined()
      expect(steps.indexOf(check)).toBeGreaterThan(install)
      expect(wait.wait).toContain(id)
      expect(steps.indexOf(wait)).toBeGreaterThan(steps.indexOf(check))
    }
    expect(steps.find((step) => step.id === 'production-types').run).toBe(
      'node scripts/typecheck-mobile.mjs'
    )
    expect(steps.find((step) => step.id === 'test-types').run).toBe(
      'node scripts/check-tests-typecheck-ratchet.mjs'
    )
  }
})
