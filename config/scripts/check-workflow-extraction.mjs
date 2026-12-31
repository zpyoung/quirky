import { existsSync, readFileSync } from 'node:fs'
import { runProcess } from '@quirky/process-host'
import { assessPluginPrivateAccess, PLUGIN_ACCESS_SEARCHES } from './plugin-private-access.mjs'

// Match only the removed host contracts. Third-party issue trackers and the
// native tracker still in use during the staged migration have separate APIs.
const retired = [
  String.raw`issues:(read|propose)|issues[.](create@1|proposeChange|proposal)|ctx[.]issues|PluginProposalReview|IssuePluginSlots`,
  String.raw`pipelines:read|pipelines[.]runs|pipeline[.]run[.]changed|ctx[.]pipelines[.]runs`,
  'consult[.]debate[.]saveDecision|SaveDecisionSheet',
  '(^|[^[:alnum:]_])ISSUE_(WORKFLOW_)?(COMMAND_SPECS|HANDLERS)($|[^[:alnum:]_])',
  'quirky issue (list|show|create|update|comment|relate|next|claim|triage|decision|workflow)'
].join('|')
// Forbid two owners at distribution. Once the native store is removed,
// keep checking even in builds which remove every plugin and catalog entry.
const projects = JSON.parse(readFileSync('config/plugin-projects.json', 'utf8'))
const checkTracker =
  projects.includes('issues') ||
  !existsSync('src/main/issues/issue-store.ts') ||
  process.argv.includes('--without-native-issues')
const checkPipelines =
  projects.includes('pipelines') ||
  !existsSync('src/main/fork-workstreams/pipeline-store.ts') ||
  process.argv.includes('--without-native-pipelines')
const checkWorkstreams =
  projects.includes('workstreams') ||
  !existsSync('src/main/fork-workstreams/workstream-service.ts') ||
  process.argv.includes('--without-native-workstreams')
const nativeWorkstreams = [
  `["']workstream[.](create|list|get|readDoc|updateSettings|attachMember|detachMember|todoAdd|todoUpdate|todoReorder|closePreview|closeCommit|reopen|log|milestone|escalate|escalationAnswer|attachFile|decisionRequest|decisionSettle|decisionPass|decisionAnswer|decisionReopen|decisionList|report|directive|ruleAdd|ruleRemove|summarySet|summaryMarkSeen|setLiaisonEnabled)["']`,
  'workstreams:changed|ui:openWorkstreamDashboard|WORKSTREAMS_CHANGED_CHANNEL',
  '(^|[^[:alnum:]_])(WorkstreamService|WorkstreamRecordBook|WorkstreamSupervisor|WorkstreamDecisions|WorkstreamsSlice|WorkstreamsSidebarSection|WorkstreamDashboardRoute|NewWorkstreamDialog|CloseWorkstreamDialog|WorkstreamMembershipMenuItems|startWorkstreams|requireWorkstreamService|getWorkstreamDecisions|getWorkstreamWorkerHooks)([^[:alnum:]_]|$)'
].join('|')
const nativeWorkstreamFiles = [
  /^src\/(main|shared|cli)\/fork-workstreams\//,
  /^src\/main\/runtime\/rpc\/methods\/fork-workstreams\//,
  /^src\/main\/runtime\/rpc\/workstream-boundary-gate/,
  /^src\/main\/runtime\/orchestration\/workstream-worker-hooks/,
  /^src\/main\/runtime\/workspaces\/before-worktree-removal-hook/,
  /^src\/preload\/api\/workstreams-bridge/,
  /^src\/renderer\/src\/(components\/)?fork-workstreams\//,
  /^mobile\/src\/fork-workstreams\//
]
const nativePipelines = [
  `["']pipeline[.](list|stageSkills|get|saveYaml|saveDefinition|create|runGateCheck|readMemberState)["']`,
  `["']workstream[.](pipelineApply|pipelineSwitch|stageShow|stageLaunch|stageAdvance|stageSkipRequest|stageVerdict|stageHandoff|oneOffPreflight|oneOffStart|oneOffStop|oneOffList)["']`,
  'WORKSTREAM_PIPELINES_RUNTIME_CAPABILITY|WORKSTREAM_PIPELINES_PEER_GATE_CAPABILITY|WORKSTREAM_ONE_OFF_RUNS_RUNTIME_CAPABILITY',
  'pipelineTierOverrides|assertOneOffWorkerStartAllowed|PIPELINES_CHANGED_CHANNEL',
  '(^|[^[:alnum:]_])(WorkstreamPipelines|WorkstreamOneOffRuns|PipelineStore|PipelineGateRunner|PipelinesSettingsSection|RunPipelineDialog|PipelineRunsDialog|StageDetailSheet|StageHandoffSheet|OneOffStageChip)([^[:alnum:]_]|$)'
].join('|')
const nativePipelineFiles = [
  /^src\/(main|shared)\/fork-workstreams\/(pipeline-|workstream-pipeline|workstream-one-off|one-off-)/,
  /^src\/main\/runtime\/rpc\/methods\/fork-workstreams\/(pipelines|one-off-runs)/,
  /^src\/cli\/fork-workstreams\/(pipeline-|stage-handlers)/,
  /^src\/renderer\/src\/components\/settings\/pipelines\//,
  /^src\/renderer\/src\/components\/fork-workstreams\/locales-(pipelines|one-off-)/,
  /^src\/main\/plugins\/plugin-pipeline-runs/,
  /^src\/main\/mercury-tools\/mercury-pipeline-/,
  /^mobile\/src\/fork-workstreams\/(one-off-entries|StageHandoffSheet)/
]
const nativeTracker = [
  'issues[.]db|issues:changed|issues[.]v1|issues[.]workflows[.]',
  '(^|[^[:alnum:]_])(issue-workflow|iwf:|IssueWorkflow[A-Z]|issueWorkflow[A-Z])',
  '(^|[^[:alnum:]_])(openIssuesPage|issuesPageData|IssueQuickCreateDialog|IssueStartWorkDialog|IssuesTriageBadgeRetainer|IssuesPage)([^[:alnum:]_]|$)',
  '(^|[^[:alnum:]_])(QuirkyRuntimeWithIssues|requireIssuesService|IssuesChangedPayload|issuesApi|issueWorkflowsApi)([^[:alnum:]_]|$)',
  `["']issues[.](list|get|create|update|comment|relate|link|startWork|reserveStart|releaseStart|claim|triage|triageSeen|undo|summary)["']`,
  `["']issues[.](decisions|settings|labels|views)[.]`,
  'ISSUES_RPC_METHOD|ISSUE_WORKFLOWS_RPC_METHOD|ISSUES_RUNTIME_CAPABILITY',
  '(^|[^[:alnum:]_])(IssuesService|IssueStoreSchema|IssuesPanel|convertLedgers|translateLedgerRequest)([^[:alnum:]_]|$)',
  'issue_work_reservations|workflow_change_log'
].join('|')
const nativeFiles = [
  /^src\/(main|shared)\/issues\//,
  /^src\/main\/runtime\/quirky-runtime-issues[.]/,
  /^src\/renderer\/src\/components\/(issues\/|right-sidebar\/IssuesPanel[.])/,
  /^src\/renderer\/src\/runtime\/runtime-(issues|issue-workflows)-client[.]/,
  /^src\/renderer\/src\/store\/slices\/ui\/ui-slice-(contract-)?issues-page[-.]/,
  /^src\/(preload\/api|shared\/rpc-contract|main\/runtime\/rpc\/methods|renderer\/src\/store\/slices)\/(issues|issue-workflows)[-.]/
]
const scope = [
  '.',
  ':(exclude)plugins/brainstorm/**',
  ':(exclude)plugins/pipelines/**',
  ':(exclude)plugins/workstreams/**',
  ':(exclude)docs/**',
  ':(exclude)CHANGELOG.md',
  ':(exclude)config/plugin-projects.json',
  ':(exclude)config/scripts/check-workflow-extraction.mjs',
  // The preview, its assertions and screenshot evidence reference the plugin, not a native feature.
  ':(exclude,glob)config/storybook/**',
  ':(exclude,literal)config/ui-scoreboard.json',
  ':(exclude,literal)tests/e2e/storybook-catalog.spec.ts',
  ':(exclude,literal)tests/e2e/storybook-pr-review.spec.ts',
  ':(exclude,literal)tests/e2e/helpers/storybook-plugin-inventory.ts'
]
async function trackedFiles(args) {
  const result = await runProcess({
    program: 'git',
    args,
    cwd: process.cwd(),
    maxOutputBytes: 16777216,
    timeoutMs: 60000
  })
  if (result.code !== 0 && !(args[0] === 'grep' && result.code === 1)) {
    throw new Error(result.stderr || 'Could not inspect tracked sources')
  }
  return result.stdout.split('\0').filter(Boolean)
}
if (process.argv.includes('--built')) {
  const guard = await runProcess({
    program: 'git',
    args: [
      'grep',
      '--no-index',
      '-IilE',
      '-e',
      'brainstorm',
      '-e',
      retired,
      ...(checkTracker ? ['-e', nativeTracker, '-e', 'quirky[.]issues'] : []),
      ...(checkPipelines ? ['-e', nativePipelines] : []),
      ...(checkWorkstreams ? ['-e', nativeWorkstreams] : []),
      '--',
      'out/cli',
      'out/main',
      'out/preload',
      'out/plugins',
      ...(checkTracker || checkPipelines || checkWorkstreams ? ['out/shared', 'out/packages'] : []),
      'out/renderer',
      'out/web',
      'out/mobile-web'
    ],
    cwd: process.cwd(),
    // a full build takes CI about a minute to scan
    timeoutMs: 240000
  })
  if (guard.code !== 1) {
    throw new Error(
      guard.stdout ||
        guard.stderr ||
        (guard.timedOut ? 'Timed out inspecting the build' : 'Unable to inspect build')
    )
  }
}
for (const args of [
  ['ls-files', '-z', '--', ...scope],
  ...(checkTracker
    ? [['grep', '-IlzE', '-e', nativeTracker, '--', 'src', 'mobile/src', 'resources']]
    : []),
  ...(checkPipelines
    ? [['grep', '-IlzE', '-e', nativePipelines, '--', 'src', 'mobile/src', 'resources']]
    : []),
  ...(checkWorkstreams
    ? [['grep', '-IlzE', '-e', nativeWorkstreams, '--', 'src', 'mobile/src', 'resources']]
    : []),
  ['grep', '-Iilz', '-e', 'brainstorm', '--', ...scope],
  ['grep', '-IilzE', '-e', retired, '--', 'src', 'mobile/src', 'examples/plugins'],
  // Plugin skills are discovered from the active version with its tool schemas.
  ['grep', '-Ilz', '-e', 'quirky-issues', '--', 'src/cli', 'skills', 'skill-guides', 'skill-stubs'],
  // References to an optional provider belong in plugin manifests and fixtures.
  [
    'grep',
    '-IlzE',
    '-e',
    'quirky[.]issues',
    '--',
    'src',
    'mobile/src',
    'resources',
    ':(exclude)**/*.test.*'
  ]
]) {
  const names = await trackedFiles(args)
  const leaks =
    args[0] === 'grep'
      ? names
      : names.filter(
          (path) =>
            /brainstorm/i.test(path) ||
            /^src\/cli\/((handlers|specs)\/issue[-.]|issue-flag-help[.])/.test(path) ||
            (checkTracker && nativeFiles.some((pattern) => pattern.test(path))) ||
            (checkPipelines && nativePipelineFiles.some((pattern) => pattern.test(path))) ||
            (checkWorkstreams && nativeWorkstreamFiles.some((pattern) => pattern.test(path)))
        )
  if (leaks.length) {
    throw new Error(`Native feature dependency in ${leaks.join(', ')}`)
  }
}
const readers = await Promise.all(
  PLUGIN_ACCESS_SEARCHES.map(([pattern, ...paths]) =>
    trackedFiles(['grep', '-IlzE', '-e', pattern, '--', ...paths])
  )
)
const manifests = (await trackedFiles(['ls-files', '-z', '--', 'plugins/*/quirky-plugin.json']))
  // A plugin-free build removes the folders but not the index entries.
  .filter((path) => existsSync(path))
  .map((path) => [path.split('/')[1], JSON.parse(readFileSync(path, 'utf8'))])
const privateAccess = assessPluginPrivateAccess(
  new Map(readers.flat().map((path) => [path, readFileSync(path, 'utf8')])),
  new Map(manifests)
)
if (privateAccess.length) {
  throw new Error(`Plugin private access:\n${privateAccess.join('\n')}`)
}
