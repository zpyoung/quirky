import { expect, it } from 'vitest'
import { refusesCallerProject } from './plugin-host-call-project-scope'

it('leaves a fault beside a granted project to the method parser', () => {
  const caller = { kind: 'job' as const, subject: 'job', projectKeys: ['project:a'] }
  const signal = (projectKey: string) => ({
    projectKey,
    operationId: 'has space',
    payload: { text: 'x'.repeat(65_536) }
  })

  expect(refusesCallerProject('jobs.signal', signal('project:a'), caller)).toBe(false)
  expect(refusesCallerProject('jobs.wait', { wait: signal('project:a') }, caller)).toBe(false)
  expect(refusesCallerProject('jobs.signal', signal('project:b'), caller)).toBe(true)
  expect(refusesCallerProject('jobs.wait', { wait: signal('project:b') }, caller)).toBe(true)
  expect(refusesCallerProject('checks.wait', { wait: signal('project:b') }, caller)).toBe(true)
  expect(refusesCallerProject('checks.control', signal('project:b'), caller)).toBe(true)
  expect(refusesCallerProject('checks.status', signal('project:b'), caller)).toBe(true)
})
