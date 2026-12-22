import { z } from 'zod'
import { salvagedOptional, salvagingArray } from '../../../src/shared/zod-salvage'
import type {
  PRCheckAnnotation,
  PRCheckJob,
  PRCheckRunDetails,
  PRCheckStep
} from '../../../src/shared/github/check-types'
import { salvagedFiniteNumber, salvagedText } from '../transport/salvaged-reply-fields'

// `github.prCheckDetails`: one expanded check run, with the annotations, jobs and steps the panel
// lists under it. Checked against PRCheckRunDetails in src/shared/github/check-types.ts, which
// src/main/runtime/rpc/methods/github-pull-request-methods.ts returns from the GitHub client
// verbatim. Every member but the run's own name carries main's default rather than a requirement,
// because the panel renders each one unguarded and the host omits them freely.

const checkAnnotationSchema = z
  .looseObject({
    path: salvagedText('path'),
    startLine: salvagedFiniteNumber('startLine'),
    endLine: salvagedFiniteNumber('endLine'),
    annotationLevel: salvagedText('annotationLevel'),
    title: salvagedText('title'),
    message: salvagedText('message'),
    rawDetails: salvagedText('rawDetails')
  })
  .transform((annotation): PRCheckAnnotation => ({
    path: annotation.path ?? null,
    startLine: annotation.startLine ?? null,
    endLine: annotation.endLine ?? null,
    annotationLevel: annotation.annotationLevel ?? null,
    title: annotation.title ?? null,
    message: annotation.message ?? '',
    rawDetails: annotation.rawDetails ?? null
  }))

const checkStepSchema = z
  .looseObject({
    name: salvagedText('name'),
    status: salvagedText('status'),
    conclusion: salvagedText('conclusion'),
    startedAt: salvagedText('startedAt'),
    completedAt: salvagedText('completedAt')
  })
  .transform((step): PRCheckStep => ({
    name: step.name ?? '',
    status: step.status ?? null,
    conclusion: step.conclusion ?? null,
    startedAt: step.startedAt ?? null,
    completedAt: step.completedAt ?? null
  }))

const checkJobSchema = z
  .looseObject({
    id: salvagedFiniteNumber('id'),
    name: salvagedText('name'),
    status: salvagedText('status'),
    conclusion: salvagedText('conclusion'),
    startedAt: salvagedText('startedAt'),
    completedAt: salvagedText('completedAt'),
    url: salvagedText('url'),
    logTail: salvagedText('logTail'),
    logState: salvagedOptional(
      'logState',
      z.enum(['available', 'empty', 'error', 'not_requested'])
    ),
    steps: salvagedOptional('steps', salvagingArray(checkStepSchema))
  })
  .transform((job): PRCheckJob => ({
    id: job.id ?? null,
    name: job.name ?? '',
    status: job.status ?? null,
    conclusion: job.conclusion ?? null,
    startedAt: job.startedAt ?? null,
    completedAt: job.completedAt ?? null,
    url: job.url ?? null,
    logTail: job.logTail ?? null,
    ...(job.logState === undefined ? {} : { logState: job.logState }),
    steps: job.steps ?? []
  }))

/** One check run, expanded. `name` is the only requirement, exactly as it was main's null gate. */
export const githubPrCheckDetailsSchema = z
  .looseObject({
    name: salvagedText('name'),
    status: salvagedText('status'),
    conclusion: salvagedText('conclusion'),
    url: salvagedText('url'),
    detailsUrl: salvagedText('detailsUrl'),
    startedAt: salvagedText('startedAt'),
    completedAt: salvagedText('completedAt'),
    title: salvagedText('title'),
    summary: salvagedText('summary'),
    text: salvagedText('text'),
    annotations: salvagedOptional('annotations', salvagingArray(checkAnnotationSchema)),
    jobs: salvagedOptional('jobs', salvagingArray(checkJobSchema))
  })
  .transform((run): PRCheckRunDetails | null =>
    run.name === undefined
      ? null
      : {
          name: run.name,
          status: run.status ?? null,
          conclusion: run.conclusion ?? null,
          url: run.url ?? null,
          detailsUrl: run.detailsUrl ?? null,
          startedAt: run.startedAt ?? null,
          completedAt: run.completedAt ?? null,
          title: run.title ?? null,
          summary: run.summary ?? null,
          text: run.text ?? null,
          annotations: run.annotations ?? [],
          jobs: run.jobs ?? []
        }
  )
  .nullable()
