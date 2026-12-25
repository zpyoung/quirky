import { readFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import type { Context } from '@quirky/plugin-sdk'
import { preparePlugin } from '@quirky/plugin-sdk/test'
import { afterEach, expect, it } from 'vitest'
import { driftCaseWorkspace } from '../../../plugins/code-intelligence/src/fixtures/drift-case-workspace'
import { DRIFT_CASES } from '../../../plugins/code-intelligence/src/fixtures/drift-cases'
import codeIntelligence from '../../../plugins/code-intelligence/src/worker'
import type { RequirementVerdict } from '../../shared/fork-heimdall-objective/requirement-verification'
import { approvedRequirementsReadResult } from '../../shared/plugins/approved-requirements'
import { pluginManifestSchema, qualifiedPluginKey } from '../../shared/plugins/plugin-manifest'
import { writeWorkspaceFile } from '../fork-heimdall-objective/launch-scenario-test-fixtures'
import { recordRequirementReview } from '../fork-heimdall-objective/recorded-requirement-review-test-fixtures'
import { planTask } from '../fork-heimdall-objective/requirement-tracking-test-host'
import {
  approvedRequirementsReader,
  MAIN_WORKTREE,
  PROJECT
} from './approved-requirements-reader.test-fixture'
import { approvedPromptOnce, portOf } from './approved-scope.test-fixture'
import { activatePlan } from './planned-objective.test-fixture'
import type { ValidDiscoveredPlugin } from './plugin-discovery'
import { sendPluginRequest } from './plugin-requests'

const COUNTS = { name: 'behavior_drift_counts', version: 1 }
const SEND_FILE = 'src/send-prompt.ts'
const PLANNED_AT_MS = Date.UTC(2026, 11, 12, 12)

const temporaryDirectories: string[] = []
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

function shipped(id: string, request?: object): ValidDiscoveredPlugin {
  const source = readFileSync(`plugins/${id}/quirky-plugin.json`, 'utf8')
  const { contributes, ...rest } = JSON.parse(source.replaceAll('__FIRST_V2_HOST__', '2.0.0'))
  const manifest = pluginManifestSchema.parse({
    ...rest,
    contributes: request
      ? { ...contributes, requests: [...contributes.requests, request] }
      : contributes
  })
  return {
    manifest,
    pluginKey: qualifiedPluginKey(manifest),
    projectScopes: [PROJECT],
    rootDir: '',
    isDev: false,
    contentHash: null,
    consentFingerprint: id,
    generation: 'current'
  }
}

/** An objective in Heimdall that asks for one prompt, with a plan that somebody can review. */
async function plannedPromptOnce() {
  const host = await approvedPromptOnce(temporaryDirectories)
  cleanups.push(() => host.close())
  const { objectiveStore, target } = host
  await writeWorkspaceFile(target.workspacePath, SEND_FILE, 'export const send = () => {}\n')
  activatePlan(host, {
    revisionNumber: 1,
    plan: [planTask('send', { territory: [SEND_FILE] })],
    tasks: { send: ['R1'] },
    atMs: PLANNED_AT_MS
  })
  let reviews = 0
  return {
    host,
    review(verdict: RequirementVerdict) {
      reviews += 1
      return recordRequirementReview({
        objectiveStore,
        enrollment: host.enrollment(),
        contract: host.contract,
        target,
        attemptFingerprint: `review-${reviews}`,
        observedAtMs: PLANNED_AT_MS + reviews * 60_000,
        results: [
          {
            id: 'R1',
            verdict,
            reason: 'Tried the scenario of R1.',
            evidence: [{ kind: 'file', ref: `${SEND_FILE}:1` }],
            inputs: [SEND_FILE]
          }
        ]
      })
    }
  }
}

it('reads an independent verdict while it answers another plugin', async () => {
  const duplicate = DRIFT_CASES.find(({ covers }) => covers === 'Two completions')!
  const workspace = await driftCaseWorkspace(duplicate, {
    projectKey: PROJECT,
    workspaceId: `worktree:${MAIN_WORKTREE}`
  })
  const { host, review } = await plannedPromptOnce()
  const provider = shipped('code-intelligence')
  const caller = shipped('evaluations', { pluginKey: provider.pluginKey, ...COUNTS })
  const plugins = new Map([provider, caller].map((plugin) => [plugin.pluginKey, plugin]))
  const { call } = await approvedRequirementsReader(portOf(host, { worktreeId: MAIN_WORKTREE }), {
    cleanups,
    temporaryDirectories,
    manifest: provider.manifest
  })
  const { commands, provides = [] } = provider.manifest.contributes
  const worker = await preparePlugin(codeIntelligence, [
    ...new Set([...commands.map(({ id }) => id), ...provides.map(({ handler }) => handler)])
  ])
  cleanups.push(() => codeIntelligence.dispose?.())

  const kinds: string[] = []
  const counts = async () => {
    const answer = await sendPluginRequest(
      caller,
      { pluginKey: provider.pluginKey, projectKey: PROJECT, ...COUNTS, input: {} },
      (key) => plugins.get(key),
      () => true,
      async () => ({
        commands: [],
        lastActivityAt: () => 0,
        deliverEvent: () => {},
        inFlightCount: () => 0,
        dispose: async () => {},
        kill: () => {},
        onExit: () => {},
        invokeCommand: (id, input, invocation) => {
          kinds.push(invocation?.kind ?? 'none')
          const context = {
            ...workspace.host.context(workspace.directory),
            invocation,
            approvedRequirements: {
              list: (asked: unknown) => call('approvedRequirements.list', asked),
              read: (asked: unknown) => call('approvedRequirements.read', asked),
              verdicts: (asked: unknown) => call('approvedRequirements.verdicts', asked)
            }
          }
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this handler uses only the host capabilities given here.
          return worker(id, context as unknown as Context, input)
        }
      })
    )
    return answer.available ? answer.result : answer
  }
  const agreed = (numbers: object) => ({
    status: 'ok',
    detector: 'run-rules@1',
    asOfMs: expect.any(Number),
    complete: true,
    rules: 1,
    true: 0,
    disputed: 0,
    missed: 0,
    unknown: 0,
    ...numbers
  })

  // The rule was confirmed for the very words that the owner approved in Heimdall.
  const { objectiveId } = workspace.approval
  expect(
    approvedRequirementsReadResult.parse(
      await call('approvedRequirements.read', { projectKey: PROJECT, objectiveId })
    )
  ).toMatchObject({ requirements: [{ id: 'R1' }] })

  expect(await counts()).toEqual(agreed({ unknown: 1 }))
  await review('missing')
  expect(await counts()).toEqual(agreed({ true: 1 }))
  await review('met')
  expect(await counts()).toEqual(agreed({ disputed: 1 }))
  expect(new Set(kinds)).toEqual(new Set(['plugin']))
})
