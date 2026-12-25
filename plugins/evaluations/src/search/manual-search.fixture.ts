import type { JsonValue } from '../evidence/canonical-digest'
import { DRAFT_TEMPLATE, type SearchFile } from './search-file'

export const setup = (prompt: string, passAt = 1) => ({ prompt, scoring: { passAt } })

/** Looks for a cheaper prompt that still passes the hidden tests. */
export const searchFile = (change: Partial<SearchFile> = {}): SearchFile => ({
  format: 'quirky.search',
  version: 1,
  name: 'Cheaper reviews',
  question: 'Can a shorter prompt find the same mistakes for less money?',
  author: { kind: 'user', id: 'owner' },
  taskClass: 'review',
  risk: 'low',
  baseline: { name: 'In use', artifact: setup('Read every file.'), definition: null },
  allowedChanges: [{ kind: 'prompt', path: '/prompt' }],
  protectedPaths: ['/scoring'],
  target: { metric: 'cost', value: null },
  metrics: [
    { id: 'hidden-tests-passed', tolerance: 0, limit: 0.7 },
    { id: 'cost', tolerance: 0, limit: null }
  ],
  constraints: ['check:right'],
  repetitions: 1,
  confidence: 0.8,
  minimumUnits: 8,
  limits: { costMicros: 100_000_000, attemptCostMicros: 500_000, drafts: 5, days: 30 },
  trialTimeoutMs: 600_000,
  stopAfterDraftsWithoutProgress: 5,
  shortlistLimit: 2,
  sharedSettings: 'The same repository rules.',
  environment: 'macOS 26',
  providers: 'Model 5',
  seed: 'first',
  ...change
})

export const draftFile = (name: string, artifact: JsonValue) => ({
  ...DRAFT_TEMPLATE,
  name,
  artifact
})
