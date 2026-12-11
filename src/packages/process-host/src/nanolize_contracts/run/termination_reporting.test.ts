import { expect, test } from 'vitest'
import { createChildTerminationReporter } from '../../child-termination-reporter'

test('reports only the first confirmed termination for each reporter', () => {
  const reports: string[] = []
  const first = createChildTerminationReporter(() => reports.push('first'))
  const second = createChildTerminationReporter(() => reports.push('second'))

  first.reportIf(false)
  second.reportIf(false)
  expect(reports).toEqual([])

  first.reportIf(true)
  expect(reports).toEqual(['first'])
  first.report()
  first.reportIf(true)
  expect(reports).toEqual(['first'])

  second.report()
  second.reportIf(true)
  second.report()
  expect(reports).toEqual(['first', 'second'])
})

test('accepts confirmation without a termination callback', () => {
  const reporter = createChildTerminationReporter()

  expect(reporter.reportIf(false)).toBeUndefined()
  expect(reporter.reportIf(true)).toBeUndefined()
  expect(reporter.report()).toBeUndefined()
})

test('a callback failure propagates and later reports do not retry it', () => {
  let attempts = 0
  const reporter = createChildTerminationReporter(() => {
    attempts += 1
    throw new Error('notification failed')
  })

  expect(() => reporter.report()).toThrow(/^notification failed$/)
  expect(attempts).toBe(1)
  expect(() => reporter.reportIf(true)).not.toThrow()
  expect(attempts).toBe(1)
})
