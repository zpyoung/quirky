import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { RequirementResult } from '../../shared/fork-heimdall-objective/requirement-verification'
import {
  planTask,
  requirementMapping,
  requirementResults,
  type RequirementTrackingHostOptions,
  type WorkerAnswer
} from './requirement-tracking-test-host'

const execFileAsync = promisify(execFile)

export const LAUNCH_BRIEF = [
  '- L-1: A launch request starts a run on the server.',
  '- L-2: Retrying a launch whose acknowledgement was lost starts no second run.',
  '- L-3: Existing launch output stays unchanged.'
].join('\n')

export const LAUNCH_SERVER = `export function createServer() {
  const runs = []
  return { runs, launch: (id) => (runs.includes(id) ? runs.length : runs.push(id)) }
}
`

/** Ignores the request ID, so the server alone keeps a retry from starting a second run. */
export const LAUNCH_SERVER_ONE_RUN = LAUNCH_SERVER.replace('runs.includes(id)', 'runs.length > 0')

const launchClient = (requestId: string): string => `export function launch(server, link) {
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const run = server.launch(${requestId})
    if (link.delivers(attempt)) return run
  }
}
`
/** Passes its own check: only a lost acknowledgement shows that a retry looks like a new request. */
export const LAUNCH_CLIENT_NEW_ID_PER_ATTEMPT = launchClient('`run-${attempt}`')
export const LAUNCH_CLIENT_ONE_ID = launchClient("'run-1'")

const LAUNCH_PROBE = `
import { createServer } from './src/server.mjs'
import { launch } from './src/client.mjs'
const delivered = createServer()
launch(delivered, { delivers: () => true })
const lostOnce = createServer()
launch(lostOnce, { delivers: (attempt) => attempt > 1 })
console.log(JSON.stringify({ L1: delivered.runs.length === 1, L2: lostOnce.runs.length === 1 }))
`

export async function writeWorkspaceFile(
  workspacePath: string,
  path: string,
  text: string
): Promise<void> {
  await mkdir(join(workspacePath, 'src'), { recursive: true })
  await writeFile(join(workspacePath, path), text)
}

/** Launches against the integrated workspace twice, the second time losing the first answer. */
export async function probeLaunches(
  workspacePath: string
): Promise<(id: string) => Partial<RequirementResult>> {
  const { stdout } = await execFileAsync(
    process.execPath,
    ['--input-type=module', '--eval', LAUNCH_PROBE],
    { cwd: workspacePath }
  )
  const result: { L1: boolean; L2: boolean } = JSON.parse(stdout)
  return (id) => {
    switch (id) {
      case 'R1':
        return { verdict: result.L1 ? 'met' : 'missing', inputs: ['src/server.mjs'] }
      case 'R2':
        return {
          verdict: result.L2 ? 'met' : 'missing',
          reason: result.L2 ? 'One run after a lost answer.' : 'A lost answer started two runs.',
          inputs: ['src/client.mjs']
        }
      default:
        return { inputs: ['src/server.mjs'] }
    }
  }
}

export type LaunchReview = (workspacePath: string, prompt: string) => Promise<object>

/** The default reviewer: runs the probe and reports only on what it was asked. */
export const reviewLaunches: LaunchReview = async (workspacePath, prompt) =>
  requirementResults(prompt, await probeLaunches(workspacePath))

/** One repair planner answer: a new task that rewrites the client. */
export type LaunchCorrection = {
  taskKey: string
  client: string
  requirementIds: string[]
  approvedRevision?: number
}

/** Two tasks that pass on their own. Every task verdict is a pass, so only the requirements differ. */
export function launchWorkers(options: {
  workspacePath: () => string
  client?: string
  review?: LaunchReview
  corrections?: LaunchCorrection[]
}): WorkerAnswer {
  const files: Record<string, string> = {
    server: LAUNCH_SERVER,
    client: options.client ?? LAUNCH_CLIENT_ONE_ID
  }
  const corrections = [...(options.corrections ?? [])]
  const planned = ['server', 'client']
  return async (action, prompt) => {
    switch (action.kind) {
      case 'dispatch-planner':
        if (action.plannerMode === 'repair' && corrections.length > 0) {
          const { taskKey, client, requirementIds, approvedRevision = 1 } = corrections.shift()!
          files[taskKey] = client
          return {
            repair: {
              upsertTasks: [planTask(taskKey, { deps: ['client'], territory: ['src/client.mjs'] })],
              dropTaskKeys: []
            },
            assumptions: [],
            requirements: requirementMapping(approvedRevision, { [taskKey]: requirementIds })
          }
        }
        return {
          plan: ['server', 'client'].map((key) => planTask(key, { territory: [`src/${key}.mjs`] })),
          assumptions: [],
          requirements: requirementMapping(1, { server: ['R1', 'R3'], client: ['R2'] })
        }
      case 'dispatch-plan-review':
        return { verdict: 'approve', assumptions: [], findings: [], summary: 'Sound plan.' }
      case 'dispatch-node': {
        const path = `src/${action.taskKey === 'server' ? 'server' : 'client'}.mjs`
        planned.push(...(planned.includes(action.taskKey) ? [] : [action.taskKey]))
        await writeWorkspaceFile(options.workspacePath(), path, files[action.taskKey])
        return {
          taskKey: action.taskKey,
          summary: 'Every requirement is met.',
          filesModified: [path],
          criteriaSelfAssessment: [{ criterionIndex: 0, result: 'pass', note: 'Checked.' }]
        }
      }
      default: {
        const review = await (options.review ?? reviewLaunches)(options.workspacePath(), prompt)
        const blocked = 'verdict' in review && review.verdict === 'block' ? 'client' : null
        return {
          verdict: 'approve',
          criteriaResults: planned.map((taskKey) => ({
            taskKey,
            criterionIndex: 0,
            result: taskKey === blocked ? 'block' : 'pass',
            note: 'Checked.'
          })),
          summary: 'Every criterion passes.',
          ...review
        }
      }
    }
  }
}

export function launchContract(
  mode: 'advisory' | 'enforced'
): RequirementTrackingHostOptions['contract'] {
  return {
    objectiveText: LAUNCH_BRIEF,
    requirements: { version: 1, mode },
    maxConcurrency: 1
  }
}
