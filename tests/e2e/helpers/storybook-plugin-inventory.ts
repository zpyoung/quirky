import { readFile, readdir } from 'node:fs/promises'
import pluginProjects from '../../../config/plugin-projects.json'
import launchPlugins from '../../../resources/plugins/launch/bundled-plugins.json'
import {
  pluginManifestSchema,
  type PluginManifest
} from '../../../src/shared/plugins/plugin-manifest'
import type { LiveStory } from './storybook-inventory'

type StoryStates = (title: string, exports: string) => LiveStory[]

function contributionsByPlugin(states: StoryStates): Record<string, Record<string, LiveStory[]>> {
  return {
    brainstorm: {
      'workflowPanels:brainstorm': states(
        'Plugins/Brainstorm',
        'Questions Approaches Design EditDecision Working Stalled Comments MockReview SpecReview Handoff HandoffConfirmation Done FinishWorkflow Complete Transcript ExitWorkflow SidePanelDraft SidePanelCapture SidePanel Paused ResumeWorkflow PendingAction ReconcilePendingAction Unavailable'
      ),
      'chatWorkflows:brainstorm': states(
        'Plugins/Brainstorm',
        'Preference Launcher LauncherDisabled SlashLauncher'
      )
    },
    'code-intelligence': {
      'panels:explorer': states(
        'Plugins/System Explorer',
        'NoIndex RefreshIndex RefreshFailure IndexPicker SearchAndTree SearchNoMatches Diagram Path Failure Requirements CitedSource ChangedSource RecordedRuns RecordedPath RecordedRunBuildMismatch Comparison ComparisonEmpty ComparisonUnavailable ConnectionLost NoProjectAccess'
      ),
      'slots:explorer-workspace': states(
        'Plugins/System Explorer/Workspace Entry',
        'WorkspaceEntry WorkspaceEntryDisabled'
      )
    },
    issues: {
      'panels:tracker': states(
        'Plugins/Issues',
        'List Board Detail SplitBoard NewIssue Triage Empty GroupInbox ProjectSettings ReadOnlySettings Approvals EmptyApprovals Workflows EmptyWorkflows WorkflowEditor Runs EmptyRuns FailedRun Decisions EmptyDecisions DecisionReview QuickCreate PossibleDuplicate EditConflict LoadFailure Loading WorkflowReview'
      ),
      'slots:issues.workspace': states(
        'Plugins/Issues Host',
        'WorkspaceSlot DisabledWorkspaceSlot'
      ),
      'slots:issues.project': states('Plugins/Issues Host', 'ProjectSlot'),
      'slots:issues.group': states('Plugins/Issues Host', 'GroupSlot'),
      'slots:issues.status': states('Plugins/Issues Host', 'StatusSlot TriageBadge NoTriageBadge'),
      'slots:issues.settings': states('Plugins/Issues Host', 'SettingsSlot'),
      'slots:issues.projectSettings': states('Plugins/Issues Host', 'ProjectSettingsSlot'),
      'consultExports:consult.decision': states('Plugins/Issues Host', 'SaveAsDecision'),
      'keybindings:showIssues': states('Plugins/Issues Host', 'Shortcuts'),
      'keybindings:newIssue': states('Plugins/Issues Host', 'Shortcuts QuickCreate')
    },
    pipelines: {
      'panels:pipelines': states(
        'Plugins/Pipelines/Panel',
        'Library EmptyLibrary VisualEditor InvalidDefinition Launch LaunchUnavailable LoadingLibrary RunHistory EmptyHistory RunDetail RunAccessLost StageHandoff WaitingForApproval RunRecovery ReplayContent ReplayRecheck Settings PairedReadOnly LoadFailed NoApprovedProjects'
      ),
      'slots:settings-pipelines': states(
        'Plugins/Pipelines/Host Contributions',
        'SettingsContribution'
      ),
      'slots:workspace-run-pipeline': states(
        'Plugins/Pipelines/Host Contributions',
        'WorkspaceActions DisabledWorkspaceActions'
      ),
      'slots:workspace-pipeline-runs': states(
        'Plugins/Pipelines/Host Contributions',
        'LiveRuns LiveRunDetail EmptyLiveRuns WaitingForLiveRuns LiveRunsNotShared StaleLiveRuns UnsupportedLiveRunsHost'
      ),
      'slots:workspace-pipeline-badge': states(
        'Plugins/Pipelines/Host Contributions',
        'WorkspaceBadge'
      )
    },
    'project-resources': {
      'panels:resources': states(
        'Plugins/Project Resources',
        'Library EmptyLibrary Loading Unavailable NoProjectAccess Collection Detail SaveLink SaveText SaveFile SaveRetry Search Checks ProjectHome Presets PresetPreview StartWorkPreview StartWorkHistory PairedLibrary PairedHistory'
      ),
      'captureReview:resources': states('Plugins/Project Resources', 'CaptureReview'),
      'slots:resources-workspace': states(
        'Plugins/Project Resources/Host contributions',
        'WorkspaceSlots'
      ),
      'slots:project-home': states('Plugins/Project Resources/Host contributions', 'Sidebar'),
      'slots:project-home-menu': states(
        'Plugins/Project Resources/Host contributions',
        'ProjectMenuSlot'
      ),
      'slots:resources-settings': states(
        'Plugins/Project Resources/Host contributions',
        'SettingsSlot'
      )
    },
    workstreams: {
      'panels:workstreams': states(
        'Plugins/Workstreams',
        'Active Empty Decisions Archive Detail SessionsAndProgress StageControls StageControlBusy StageControlRetry ReadOnlyStage LinkedResources LinkedResourcesRetry LinkedWorkstreamTarget ApprovalTarget ApprovalRefused NoProjectGrant LoadingProjects ProgressUnavailable SafeClosePreview'
      ),
      'slots:workstreams-workspace': states(
        'Plugins/Workstreams Host',
        'WorkspaceSlot WorkspaceSlotDisabled WorkspaceWithoutGrant'
      ),
      'slots:workstreams-settings': states('Plugins/Workstreams Host', 'SettingsSlot')
    },
    evaluations: {
      'panels:overview': states(
        'Plugins/Evaluations',
        'Overview Runs RunDetail RunDetailPending RunNotStored Empty NoApprovedProjects Loading ReadFailed ProjectAccessRevoked ReadOnly ProviderUnavailable ObservationPaused Outcomes IssueOutcome OutcomesNotConfigured Loops LoopDetail LoopsEmpty LoopCountsOnly Verification VerificationObjection Work WorkTask WorkEmpty Datasets DatasetCase DatasetsEmpty DatasetVaultKeyLost DatasetCountsOnly Reviewers ReviewerComparison ReviewersEmpty ReviewerCountsOnly Experiments Experiment ExperimentsEmpty ExperimentCountsOnly Searches SearchPlan SearchesEmpty SearchCountsOnly Tradeoffs TradeoffDetail TradeoffEntry TradeoffsEmpty TradeoffCountsOnly Deployments DeploymentDetail DeploymentsEmpty DeploymentCountsOnly Selection SelectionDisabled SelectionEmpty SelectionCountsOnly Improvements ProposedChange ImprovementCountsOnly'
      ),
      'slots:settings-evaluations': states(
        'Plugins/Evaluations/Host',
        'SettingsSlot SettingsSlotRetry SettingsSlotDisabled SettingsSlotNeedsApproval'
      )
    },
    ownership: {
      'panels:ownership': states(
        'Plugins/Ownership',
        'Overview Proposals Changes ChangeDetail UnverifiedChange Domains Rules Consultation Pilot StoredData Empty NoApprovedProjects Loading ReadOnly ProjectAccessDenied ReadFailed'
      ),
      'slots:settings-ownership': states('Plugins/Ownership/Host', 'Settings')
    },
    'pi-bolt': {
      'agentHarnesses:pi-bolt': states('Plugins/Pi Bolt', 'ReviewHarnessCommand ApprovedHarness'),
      'chatViews:pi-bolt': states(
        'Plugins/Pi Bolt',
        'ExtensionStatus TrajectoryEvidence PartialTrajectory NoExtensionData'
      )
    },
    'pi-durable': {
      'agentHarnesses:pi-durable': states(
        'Plugins/Pi Durable',
        'ApprovedHarness ReviewWorkerCommand RetryApproval SavingApproval WorkerUnavailable'
      )
    },
    'zpyoung.quirky-navigation-shortcuts': {
      'keybindings:open-tasks': states(
        'Plugins/Navigation Shortcuts',
        'ProposedBindings ReplacesExistingBinding'
      ),
      'keybindings:toggle-search': states('Plugins/Navigation Shortcuts', 'ProposedBindings'),
      'keybindings:toggle-source-control': states(
        'Plugins/Navigation Shortcuts',
        'ProposedBindings'
      )
    },
    'zpyoung.quirky-portuguese': {
      'languagePacks:pt-BR': states('Plugins/Portuguese', 'SelectLanguagePack SavedPackUnavailable')
    },
    'zpyoung.quirky-multipass-recipes': {
      'vmRecipes:recipes/ubuntu-lts.json': states(
        'Plugins/Multipass',
        'LifecycleConsent ChooseWorkspaceRecipe'
      )
    }
  }
}

// Worker tools, data contracts (including live reads), jobs and service commands
// do not provide standalone views. Their visible host controls are mapped in the inventory.
function visualContributionKeys(manifest: PluginManifest): string[] {
  const c = manifest.contributes
  return [
    ...(manifest.workflowPanels ?? []).map(({ workflowId }) => `workflowPanels:${workflowId}`),
    ...(c?.panels ?? []).map(({ id }) => `panels:${id}`),
    ...(c?.slots ?? []).map(({ id }) => `slots:${id}`),
    ...(c?.chatWorkflows ?? []).map(({ id }) => `chatWorkflows:${id}`),
    ...(c?.chatViews ?? []).map(({ id }) => `chatViews:${id}`),
    ...(c?.agentHarnesses ?? []).map(({ id }) => `agentHarnesses:${id}`),
    ...(c?.keybindings ?? []).map(({ command }) => `keybindings:${command}`),
    ...(c?.languagePacks ?? []).map(({ locale }) => `languagePacks:${locale}`),
    ...(c?.vmRecipes ?? []).map((recipe) => `vmRecipes:${recipe.path}`),
    ...(c?.agents ?? []).map((agent) => `agents:${agent.path}`),
    ...(c?.captureReview ? [`captureReview:${c.captureReview.panel}`] : []),
    ...(c?.consultExports ? [`consultExports:${c.consultExports.command}`] : [])
  ]
}

export async function loadPluginInventory(states: StoryStates) {
  const pluginContributions = contributionsByPlugin(states)
  const launchRoot = 'resources/plugins/launch'
  const launchDirectories = await readdir(launchRoot, { withFileTypes: true })
  const sourceDirectories = await readdir('plugins', { withFileTypes: true })
  const manifests = [
    ...sourceDirectories
      .filter((dir) => dir.isDirectory())
      .map(({ name }) => ({
        key: name,
        directory: `plugins/${name}`,
        source: true,
        bundled: pluginProjects.includes(name)
      })),
    ...launchDirectories
      .filter((dir) => dir.isDirectory() && dir.name.startsWith('zpyoung.'))
      .map(({ name }) => ({
        key: name,
        directory: `${launchRoot}/${name}`,
        source: false,
        bundled: launchPlugins.plugins.some((plugin) => plugin.path === name)
      }))
  ]
  const declared = new Set<string>()
  const foundPlugins = new Set<string>()
  const stories: LiveStory[] = []
  for (const { key, directory, source, bundled } of manifests) {
    // Only manifest-bearing directories are plugin projects, not support packages.
    if (!(await readdir(directory)).includes('quirky-plugin.json')) {
      continue
    }
    foundPlugins.add(key)
    const text = await readFile(`${directory}/quirky-plugin.json`, 'utf8')
    const manifest = pluginManifestSchema.parse(
      JSON.parse(source ? text.replace('__FIRST_V2_HOST__', '2.0.0') : text)
    )
    for (const contribution of visualContributionKeys(manifest)) {
      declared.add(`${key}/${contribution}`)
    }
    const install: NonNullable<LiveStory['install']> = bundled ? 'bundled' : 'optional'
    for (const contributionStories of Object.values(pluginContributions[key] ?? {})) {
      stories.push(...contributionStories.map((entry) => ({ ...entry, install })))
    }
  }
  const mapped = Object.entries(pluginContributions).flatMap(([key, entries]) =>
    Object.keys(entries).map((contribution) => `${key}/${contribution}`)
  )
  return {
    stories,
    declared: [...declared],
    mapped,
    pluginsWithoutInventory: [...foundPlugins].filter((key) => !(key in pluginContributions)),
    missingBundledManifests: [
      ...pluginProjects,
      ...launchPlugins.plugins.map((plugin) => plugin.path)
    ].filter((key) => !foundPlugins.has(key))
  }
}
