import { describe, expect, it } from 'vitest'
import type { PRCheckRunDetails } from '../../../../src/shared/github/check-types'
import { presentCheckDetail } from './pr-check-detail-content'

function details(over: Partial<PRCheckRunDetails>): PRCheckRunDetails {
  return {
    name: 'ci',
    status: 'completed',
    conclusion: 'failure',
    url: null,
    detailsUrl: null,
    startedAt: null,
    completedAt: null,
    title: null,
    summary: null,
    text: null,
    annotations: [],
    jobs: [],
    ...over
  }
}

type Job = PRCheckRunDetails['jobs'][number]
type Step = Job['steps'][number]

function job(name: string, conclusion: string, over: Partial<Job> = {}): Job {
  return {
    id: 1,
    name,
    status: 'completed',
    conclusion,
    startedAt: null,
    completedAt: null,
    url: null,
    logTail: null,
    steps: [],
    ...over
  }
}

function step(name: string, conclusion: string): Step {
  return { name, status: 'completed', conclusion, startedAt: null, completedAt: null }
}

function annotation(
  path: string | null,
  startLine: number | null,
  message: string
): PRCheckRunDetails['annotations'][number] {
  return {
    path,
    startLine,
    endLine: null,
    annotationLevel: path ? 'failure' : null,
    title: null,
    message,
    rawDetails: null
  }
}

describe('presentCheckDetail', () => {
  it('builds summary lines from conclusion/title/summary, skipping blanks', () => {
    const content = presentCheckDetail(
      details({ conclusion: 'failure', title: 'Build failed', summary: '   ' })
    )
    expect(content.summaryLines).toEqual(['failure', 'Build failed'])
  })

  it('maps annotations with a path:line locator and caps at 20', () => {
    const annotations = Array.from({ length: 25 }, (_, index) =>
      annotation(`src/file${index}.ts`, index + 1, `problem ${index}`)
    )
    const content = presentCheckDetail(details({ annotations }))
    expect(content.annotations).toHaveLength(20)
    expect(content.annotationsTruncated).toBe(true)
    expect(content.annotations[0]).toMatchObject({
      locator: 'src/file0.ts:1',
      level: 'failure',
      message: 'problem 0'
    })
  })

  it('falls back to "Annotation" when no path is present', () => {
    const content = presentCheckDetail(
      details({ annotations: [annotation(null, null, 'no path')] })
    )
    expect(content.annotations[0].locator).toBe('Annotation')
  })

  it('prefers failing jobs and surfaces only their failed steps', () => {
    const failing = job('failing-job', 'failure', {
      id: 2,
      logTail: 'error: boom',
      steps: [step('ok-step', 'success'), step('bad-step', 'failure')]
    })
    const content = presentCheckDetail(details({ jobs: [job('passing-job', 'success'), failing] }))
    expect(content.jobsLabel).toBe('Failed jobs')
    expect(content.jobs).toHaveLength(1)
    expect(content.jobs[0]).toMatchObject({ name: 'failing-job', logTail: 'error: boom' })
    expect(content.jobs[0].failedSteps).toEqual([{ name: 'bad-step', state: 'failure' }])
  })

  it('shows all jobs labeled "Jobs" when none are failing', () => {
    const content = presentCheckDetail(
      details({ conclusion: 'success', jobs: [job('a', 'success')] })
    )
    expect(content.jobsLabel).toBe('Jobs')
    expect(content.jobs).toHaveLength(1)
  })
})
