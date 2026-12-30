import type { MatchAnswer } from '../../../plugins/code-intelligence/src/observed-flow/match-contract'
import type { ExplorerScreen } from './SystemExplorer-data'

export const handler = { path: 'src/catalog/register.ts', symbol: 'listProducts' }
export const site = { ...handler, surface: 'desktop-main', line: 18 }
export const citation = {
  role: 'definition',
  path: handler.path,
  range: [18, 0, 20, 1],
  contentDigest: 'a'.repeat(64)
}
export const start = { transport: 'electron-ipc', name: 'catalog:list' }

export const indexFor = (
  workspaceId: string,
  tree: 'working' | 'head' | 'pinned',
  publishedAt: number
) => ({
  workspaceId,
  tree,
  publishedAt,
  generationId: String(publishedAt).padStart(64, '0'),
  baseCommit: null,
  within: null
})
export const objectiveId = 'catalog'

export const approvalId = 'b'.repeat(64)
const manifestDigest = 'c'.repeat(64)
export const comparisonId = 'd'.repeat(32)
const changeId = 'e'.repeat(64)
export const comparisonRoot = `change:${changeId}`
const observationStepId = 'f'.repeat(64)
const recordedSpan = {
  id: '1'.repeat(64),
  trace: '2'.repeat(64),
  stream: '3'.repeat(64),
  sequence: 1,
  durationMicros: 24_000,
  parent: null,
  links: [],
  operation: null
}

export function isComparison(screen: ExplorerScreen) {
  return (
    screen === 'comparison' || screen === 'comparisonEmpty' || screen === 'comparisonUnavailable'
  )
}

export function hasRun(screen: ExplorerScreen) {
  return (
    screen === 'recordedRuns' || screen === 'recordedPath' || screen === 'recordedRunBuildMismatch'
  )
}

export function createExplorerRunCommands(
  screen: ExplorerScreen,
  project: string,
  primaryIndex: ReturnType<typeof indexFor>,
  folder: boolean
) {
  const primary = primaryIndex.workspaceId
  const comparedIndex = indexFor(primary, 'pinned', 4)
  const beforeIndex = indexFor(primary, 'pinned', 1)
  const run = {
    approvalId,
    binding: {
      workspaceId: primary,
      source: 'catalog-api',
      environment: 'staging',
      run: 'catalog-smoke',
      build: {
        kind: 'manifest',
        digest: screen === 'recordedRunBuildMismatch' ? '4'.repeat(64) : manifestDigest
      },
      member: null
    }
  } satisfies Pick<MatchAnswer['run'], 'approvalId' | 'binding'>
  const recorded = hasRun(screen)
  const comparison = isComparison(screen)

  return (id: string, input: object): unknown => {
    switch (id) {
      case 'explorer.runs':
        return { status: 'ok', runs: recorded ? [run] : [] }
      case 'explorer.observed': {
        if (!recorded || !('approvalId' in input) || input.approvalId !== approvalId) {
          return { status: 'unavailable', reason: 'approval_not_found', matcher: 'span-steps@1' }
        }
        if (
          !('generationId' in input) ||
          input.generationId !== primaryIndex.generationId ||
          run.binding.build.digest !== manifestDigest
        ) {
          return { status: 'unavailable', reason: 'build_mismatch', matcher: 'span-steps@1' }
        }
        const from =
          'start' in input && input.start && typeof input.start === 'object' ? input.start : {}
        const atHandler =
          'path' in from &&
          from.path === handler.path &&
          'symbol' in from &&
          from.symbol === handler.symbol
        const atContract =
          'transport' in from &&
          from.transport === start.transport &&
          'name' in from &&
          from.name === start.name
        const found = atHandler || atContract
        return {
          status: found ? 'ok' : 'empty',
          matcher: 'span-steps@1',
          generation: {
            id: primaryIndex.generationId,
            complete: true,
            source: {
              hostId: 'storybook',
              projectKey: project,
              workspaceId: primary,
              kind: folder ? 'folder' : 'git',
              tree: primaryIndex.tree,
              headCommit: null,
              baseCommit: null,
              manifestDigest
            }
          },
          run: {
            ...run,
            pipelineAttempt: null,
            provenance: {
              basis: 'imported',
              host: 'storybook',
              exports: ['5'.repeat(64)],
              exportsOmitted: 0
            }
          },
          workspace: 'not_checked',
          steps: found
            ? [
                {
                  id: observationStepId,
                  kind: 'entry',
                  direction: 'start',
                  depth: 0,
                  parent: null,
                  status: 'resolved',
                  resolver: 'local',
                  from: null,
                  to: site,
                  citations: [],
                  branches: [],
                  observation: { status: 'observed', spans: [recordedSpan.id] }
                }
              ]
            : [],
          spans: found
            ? [
                {
                  ...recordedSpan,
                  outcome: 'reported_ok',
                  gaps: [],
                  startedAfter: [],
                  match: {
                    status: 'explicit',
                    basis: ['source_symbol'],
                    place: handler,
                    steps: [observationStepId]
                  }
                }
              ]
            : [],
          total: { steps: Number(found), spans: Number(found) },
          cursor: null,
          attempts: [],
          failures: [],
          coverage: {
            steps: { observed: Number(found), ambiguous: 0, unknown: 0, instrumented: 0 },
            matches: { explicit: Number(found), inferred: 0, ambiguous: 0, unmatched: 0 },
            spans: { held: 1, expected: 1 },
            refused: { unsupported_version: 0, malformed_event: 0, revision_conflict: 0 },
            missingParents: 0,
            streams: [],
            omittedStreams: 0
          },
          files:
            'files' in input && Array.isArray(input.files)
              ? input.files.map(() => ({ use: null, reason: 'not_recorded_by_run' }))
              : [],
          limits: [],
          omitted: { spans: 0, attempts: 0, failures: 0 },
          flow: {
            evidence: { declared: 'no', registered: 'yes', callers: 'production' },
            surfaces: [],
            ownership: 'unavailable',
            omitted: { unvisited: 0, dynamicCalls: 0, surfaces: 0 }
          },
          absence: 'not_established',
          checkOutcomes: 'unavailable'
        } satisfies MatchAnswer
      }
      case 'explorer.evidence':
        return recorded && 'approvalId' in input && input.approvalId === approvalId
          ? {
              status: 'ok',
              spans:
                'ids' in input && Array.isArray(input.ids) && input.ids.includes(recordedSpan.id)
                  ? [
                      {
                        ...recordedSpan,
                        status: 'ok',
                        step: null,
                        manifest: null,
                        source: null,
                        gaps: []
                      }
                    ]
                  : []
            }
          : { status: 'unavailable', reason: 'approval_not_found' }
      case 'explorer.context':
        return comparison && 'contextId' in input && input.contextId === comparisonId
          ? {
              status: 'ok',
              kind: 'review',
              label: 'Catalog review',
              workspaceId: primary,
              tree: 'working',
              index: comparedIndex,
              compares: true,
              starts: [],
              query: null
            }
          : { status: 'unavailable', reason: 'context_unavailable' }
      case 'explorer.changes': {
        if (
          !comparison ||
          !('contextId' in input) ||
          input.contextId !== comparisonId ||
          screen === 'comparisonUnavailable'
        ) {
          return { status: 'unavailable', reason: 'context_unavailable' }
        }
        const side = (value: number, generationId: string) => ({
          limit: { value, label: 'batch size' },
          conditions: [],
          citations: [
            {
              path: citation.path,
              range: citation.range,
              contentDigest:
                generationId === beforeIndex.generationId ? '6'.repeat(64) : '7'.repeat(64),
              generationId
            }
          ]
        })
        const changes =
          screen === 'comparisonEmpty'
            ? []
            : [
                {
                  id: changeId,
                  kind: 'limit_changed',
                  materiality: 'medium',
                  ...handler,
                  was: [],
                  whole: false,
                  start: handler,
                  before: side(10, beforeIndex.generationId),
                  after: side(5, comparedIndex.generationId),
                  outcomes: [],
                  risks: [],
                  unknowns: [],
                  outcomesOmitted: 0,
                  unknownsOmitted: 0,
                  tests: 1
                }
              ]
        return {
          status: 'ok',
          changes,
          total: changes.length,
          omitted: 0,
          notCompared: 0,
          partial: false,
          capturedAt: null,
          cursor: null
        }
      }
      case 'explorer.failure':
        return {
          status: 'ok',
          flows: [{ failed: { name: handler.symbol } }],
          cursor: null,
          summary: { stopped: 1 },
          frames: [],
          retries: [],
          unknowns: [],
          omitted: {},
          risks: [{ kind: 'missing_handler', citations: [citation] }],
          steps: [
            {
              name: 'readProducts',
              category: 'stopped',
              reason: 'waits_for_failed_step',
              notes: [],
              through: [],
              citation
            }
          ]
        }
      case 'explorer.checks':
        return { status: 'unavailable', reason: 'limit_reached' }
      case 'explorer.requirements':
        return {
          status: 'ok',
          objectives: [
            { objectiveId, workspaceId: primary, status: 'approved', revision: 1, ended: false }
          ],
          cursor: null,
          complete: true,
          limits: [],
          links: []
        }
      case 'explorer.gaps':
        return {
          status: 'ok',
          objectiveId,
          approvalRevision: 1,
          complete: true,
          generation: { id: primaryIndex.generationId },
          limits: [],
          requirements: {},
          changes: {},
          compared: null,
          cursor: null,
          verification: {
            state: 'unavailable',
            hasResults: false,
            workspaceRead: false,
            asOfMs: null
          },
          obligations: [
            {
              is: 'obligation',
              id: 'catalog-read',
              requirementId: 'CAT-1',
              scenarioId: 'scenario:catalog-read',
              requirement: { id: 'CAT-1', kind: 'preserve', required: true },
              scenario: {
                title: 'List only products visible to the caller',
                given: 'A catalog contains products in two accounts.',
                when: 'A signed-in caller lists the catalog.',
                outcome: 'The response includes products from the caller’s account only.',
                mustNot: ['Include products from another account.']
              },
              status: 'unmapped',
              reason: 'missing_code',
              links: [],
              linksOmitted: 0,
              changeIds: [],
              unresolvedChangeIds: [],
              changesOmitted: 0,
              linkedCodeCompared: false
            }
          ]
        }
      case 'explorer.source':
        if (screen === 'comparison' && 'generationId' in input) {
          const before = input.generationId === beforeIndex.generationId
          if (before || input.generationId === comparedIndex.generationId) {
            return {
              status: 'ok',
              state: 'available',
              excerpt: {
                firstLine: 18,
                lines: [
                  'export function listProducts(account: Account) {',
                  `  return readProducts(account.catalogId, ${before ? 10 : 5})`,
                  '}'
                ]
              },
              open: 'storybook-comparison-source'
            }
          }
        }
        return screen === 'changedSource'
          ? { status: 'ok', state: 'changed' }
          : {
              status: 'ok',
              state: 'available',
              excerpt: {
                firstLine: 18,
                lines: [
                  'export function listProducts(account: Account) {',
                  '  return readProducts(account.catalogId)',
                  '}'
                ]
              },
              open: 'storybook-catalog-source'
            }
      default:
        return { status: 'unavailable' }
    }
  }
}
