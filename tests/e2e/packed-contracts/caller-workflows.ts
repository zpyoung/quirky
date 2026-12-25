import {
  FOLDER_PROJECT,
  GIT_PROJECT,
  type PluginRecoveryHost
} from '../recovery/plugin-recovery-host'
import {
  approveIssueWork,
  createPipeline,
  offerIssueWork,
  readIssueRun,
  runIssuesJob
} from '../recovery/plugin-work-routes'

/** One path a person takes through the packed plugins, from the command they use to the last route. */
export type CallerWorkflow = {
  name: string
  projectKey: string
  /** Does the work and answers what the calling plugin then says about it. */
  run: (host: PluginRecoveryHost) => Promise<string>
  /** `consumer -> provider route` for each handler this path has to reach. */
  routes: string[]
  /** What the caller ends up saying, and the runs and sessions it really started. */
  ends: { step: string; runsCreated: number; sessionsStarted: number }
  /** A mismatch that already ships. The check fails once the provider answers, so remove it then. */
  refused?: { route: string; because: string }
}

type Step = Parameters<typeof offerIssueWork>[2]

async function startFromIssues(
  host: PluginRecoveryHost,
  projectKey: string,
  step: Step,
  loseLaunchReply = false
): Promise<string> {
  await createPipeline(host, projectKey)
  const { offerId } = await offerIssueWork(host, projectKey, step)
  await approveIssueWork(host, offerId)
  const lost = loseLaunchReply
    ? host.boundaries.arm('quirky.issues requests.send workflows.launch answered', 'reply')
    : null
  await runIssuesJob(host)
  await lost
  await runIssuesJob(host)
  return (await readIssueRun(host, projectKey)).step
}

const ISSUES_TO_PIPELINES = [
  'quirky.issues -> quirky.pipelines workflows.catalog@1',
  'quirky.issues -> quirky.pipelines workflows.find@1',
  'quirky.pipelines -> quirky.workstreams scope.acquire@1',
  'quirky.pipelines -> quirky.workstreams scope.report@1',
  'quirky.pipelines -> quirky.workstreams scope.startWorker@1',
  'quirky.issues -> quirky.pipelines workflows.status@1'
]

/** Add a path here to prove it. FAB-172's reviewed issue workflow is still missing. */
export const CALLER_WORKFLOWS: readonly CallerWorkflow[] = [
  {
    name: 'an approved issue starts a Pipelines run in a folder',
    projectKey: FOLDER_PROJECT,
    run: (host) => startFromIssues(host, FOLDER_PROJECT, { action: 'worktree_run' }),
    routes: [...ISSUES_TO_PIPELINES, 'quirky.issues -> quirky.pipelines workflows.launch@1'],
    ends: { step: 'active', runsCreated: 1, sessionsStarted: 1 }
  },
  {
    name: 'an approved issue whose launch reply is lost finds the run it started',
    projectKey: FOLDER_PROJECT,
    run: (host) => startFromIssues(host, FOLDER_PROJECT, { action: 'worktree_run' }, true),
    routes: ISSUES_TO_PIPELINES,
    ends: { step: 'active', runsCreated: 1, sessionsStarted: 1 }
  },
  {
    name: 'an approved issue asks for a Workstream in a Git project',
    projectKey: GIT_PROJECT,
    run: (host) =>
      startFromIssues(host, GIT_PROJECT, {
        action: 'new_workstream',
        base: 'main'
      }),
    routes: [
      'quirky.issues -> quirky.workstreams workflows.catalog@1',
      'quirky.issues -> quirky.workstreams workflows.find@1'
    ],
    ends: { step: 'reconciling', runsCreated: 0, sessionsStarted: 0 },
    refused: {
      route: 'quirky.issues -> quirky.workstreams workflows.launch@1',
      because: 'Issues sends worktreeName, branchName and definition, which version 1 does not know'
    }
  }
]
