// Approved live desktop stories, grouped by their Storybook titles.
export const desktopSurfaces = {
  'Shell/Rails':
    'GitWorkspace FolderWorkspace SshWorkspace ShortWindowOverflow HiddenPageAndReset ' +
    'UnavailablePluginTool PluginsPageLoading',
  'Shell/Dock': 'SplitAndResize EmptyDock LoadingTool CompactFrame SingleTool',
  'Shell/Groups': 'SingleGroup SideBySide Stacked CloseEmptySplit',
  'Shell/Tabs':
    'MixedTabs PinnedTab Overflow CreationMenu RetryOpenUrl EmptyStrip TerminalOnlyMenu ' +
    'CreationDisabled RecentTabs',
  'Shell/Status Bar':
    'StatusIndicators VisibilityMenu WorkspaceAndExternalPorts NoPortsDetected UsageInStatusBar ' +
    'UsageNotConfigured PortScanInProgress PortScanPermissionDenied ResourceManager ' +
    'ResourceDaemonUnavailable',
  'Shell/Usage':
    'DetailedQuotaRoster CompactQuotaRoster LoadingUsage SignInRequired RetryProviderRefresh ' +
    'NoUsageData ProviderUnavailable',
  'Shell/Jump':
    'Recents TypedResultGroups RemotePartialFailure RetryRemoteSearch Empty Loading CmdJ',
  'Shell/Quick Open':
    'Files Search NoMatch KeyboardSelection ListingUnavailable PermissionDenied Loading ' +
    'RetryOpen',
  'Shell/Commands': 'QuickActions RunQuickAction EmojiShortcodes AcceptEmoji',
  'Shell/Window':
    'DesktopGitPicker NarrowPicker FolderPicker SshProjectPicker EmptyWindow LinuxWindowed ' +
    'LinuxMaximized LegacySidebarControls DesktopFullscreen PairedWebLegacyStrip',
  'Shell/Notifications':
    'LinkRouting HostOffline HostVersionBehind GitMissing GitHubCliMissing KeepQuirkyBrowser ' +
    'GitHubCliSignedOut StackedNotificationCards WindowZoom EditorZoom TerminalZoom ' +
    'AttentionWaiting AttentionFailed',
  'Shell/Updates':
    'CheckingForUpdates LatestVersion AvailableWithReleaseNotes PackageManagedRelease ' +
    'Downloading Available DownloadMinimized ReadyToInstall PreparingToInstall CheckFailed ' +
    'DownloadFailed DownloadCannotRetry LocalBuildFailed Http2DownloadBlocked ' +
    'CompatibilitySetupFailed InstallWaitingForInstances InstallationFailed InstallationBusy ' +
    'BackgroundServerUnresponsive',
  'Shell/Permissions':
    'AwaitingMacOsDecision NotificationPermissionBlocked FileAccessPrompt FirstHookApproval ' +
    'CheckingNotificationPermission NotificationPermissionEnabled RepeatedFileAccessPrompts ' +
    'ChangedHook ReviewOnlyApproval CreatedBranchHookDiffers SharedFolderArchiveHook',
  'Shell/Recovery':
    'ContainedRenderFailure RendererRootFailure CompactOverlayFailure RichEditorFailure ' +
    'UnexpectedExitReport RecoverableUiReport ReportLoading NoCapturedReport',
  'Workspaces/Sidebar':
    'Projects StatusGroups RemoteProject HiddenProjects SavedView TagFilter WorkspaceLineage ' +
    'Empty Discovering StaleFolder ProjectsWithRemotes RepositoryChooser BitbucketAndAzureRepos ' +
    'CodebergAndGenericHost NarrowProjectLinks LastKnownRepository RepositoryBrowserUnavailable',
  'Workspaces/Board': 'StatusLanes Empty Filtered',
  'Workspaces/Project Dialogs': 'PreservedBranchBatchReview NonGitFolder',
  'Workspaces/Cards':
    'Tagged NestedAgents Pinned Rename WorkspaceMenu RemoteDisconnected RemoteRetry Deleting',
  'Workspaces/Add Project':
    'LandingEmpty LocalFolder LocalFolderPermissionDenied CreateEmptyProject Clone ' +
    'CloneInProgress LandingWithProjects ClonePermissionDenied SshProject SshDisconnected ' +
    'SshPermissionDenied SshNoHosts NestedImport NestedScanInProgress NestedNothingSelected',
  'Workspaces/Create':
    'GitProject FolderProject LinkedPullRequest NoProjects ProjectRequired ProjectPicker ' +
    'BaseBranch Advanced CreationRejected Submitting ConnectionRequired',
  'Workspaces/Provisioning':
    'Preparing FetchingBaseBranch WaitingForRecipe ProvisioningLog ProvisioningFailed ' +
    'CheckoutFailed CheckoutProgress Ready FolderReady',
  'Workspaces/Removal':
    'ConfirmDelete DirtyChanges BatchDelete ForceDelete MainCheckoutBlocked Deleting ' +
    'StaleSelection SleepTwin ForgetSavedSsh ForgetRemovedSsh RetryNestedReview',
  'Workspaces/Cleanup':
    'BrowseAndSelect Empty ReviewProtectedWorkspaces InitialScan CachedDuringRefresh ' +
    'SidebarReviewEntry NoFilterMatches ScanFailure ReviewLocalFiles StopActiveAgent Deleting ' +
    'BackgroundProgress PartialCompletion',
  'Workspaces/Space':
    'ManagerPanel InAppPage SeparateWindow BeforeFirstScan Scanning Stopping CachedDuringScan ' +
    'ScanFailure PermissionDenied',
  'Tools/Terminal':
    'Regular SplitRight SplitDown Search Restoring SessionRestored SessionResumeUnavailable ' +
    'Sleeping AutomaticRestoresPaused TerminalLimitReached HostUnderPressure ' +
    'RestoreDeadlineReached ProcessExited MobileDriving HeldAtPhoneSize Recovering Disconnected ' +
    'AwaitingSshSignIn PairingRefused ServerReplaced SshConnecting SshAuthenticationRejected ' +
    'SshHostRemoved',
  'Tools/Terminal Commands':
    'SavedCommands Empty HostLoading HostUnavailable AddCommand EditCommand SaveRefused',
  'Tools/Floating':
    'Empty TerminalPane BrowserUnavailable PlainSshOpening PlainSsh PlainSshOpenFailed ' +
    'PlainSshEnded',
  'Tools/Explorer':
    'RepositoryTree FolderWorkspace SparseRepository FileNameSearch SearchWithIncludeFilter ' +
    'EmptyWorkspace DotfilesFilter PermissionDenied LoadingTree NoWorkspaceSelected',
  'Tools/Sidebar':
    'VaultHistoryAndTabs OverflowTabs FocusedSessionInfo NoFocusedAgent EmptyVault ' +
    'ScanningVault VaultUnavailable TabBadges',
  'Tools/Editor':
    'Editing Changes NoChanges ReadOnly EmptyFile LoadingFile FailedFileLoad FileAccessDenied',
  'Tools/Editor Tools':
    'ChecksCompleted ChecksFailed ChecksLoading ChecksWithoutDetails ChecksRetry ' +
    'ChecksAccessDenied GitGraph GitGraphEmpty GitGraphLoading GitGraphRetry ' +
    'GitGraphAccessDenied',
  'Tools/Markdown':
    'RichEditingAndToolbar Source Preview PreviewTab SearchAndReset TableOfContents ' +
    'FrontMatterToolbar UnsupportedRichSyntax EmptyDraft',
  'Tools/Editor Media':
    'ImagePreview LoadingImage FailedImage PdfPreview InvalidPdf AudioPreview VideoPreview ' +
    'UnsupportedMedia BinaryFile BinaryMarkdownPreview',
  'Tools/Artifacts':
    'SelectionAndReset CaptureAvailable TrashSelected ChangedBeforeTrash EmptyLibrary ' +
    'LoadingLibrary PermissionDenied Unavailable',
  'Tools/Browser':
    'PageHeader LoadingPage BlankAddress AddressSuggestions FindMatches FindNoMatches Annotate ' +
    'SavedAnnotation NoPage',
  'Tools/Browser Profiles':
    'CreateProfile CreatingProfile SwitchProfile ImportBrowserData DiscoveringImportSources ' +
    'NoImportSources ImportDiscoveryUnavailable SourceBrowserLocked ImportPermissionDenied ' +
    'CookiesImported',
  'Tools/Browser Overlays':
    'SitePermission JavaScriptPrompt JavaScriptAlert JavaScriptConfirmation HttpAuthentication ' +
    'RejectedCredentials ExternalApplication PageLoadFailure PairedServerPage ' +
    'PairedServerWithoutBrowser SshConnecting SshForwardingBlocked SshConnectionUnavailable',
  'Tools/Browser/Popup Origin':
    'Secure InsecureHttp LoopbackHttp Blank ProtocolOnly ErrorDocument UnknownOrigin LongOrigin',
  'Tools/Emulator':
    'DevicePicker UnavailableDevice ConnectedToolbarAndFrame NoDevices Disconnected Connecting ' +
    'ConnectionFailedAndRetry',
  'Tools/Ports':
    'ForwardedAndDetected EditForward EmptyForwardList Reconnecting SavedForwardUnavailable ' +
    'ForwardConflictAndRetry ForwardInProgress',
  'Review/Source Control':
    'List Tree WorkspaceContext CleanWorkspace StatusReadFailed TooManyChanges ' +
    'ConflictingChanges PausedMerge MergeBusy CommitChanges Committing CommitBlockedByConflict ' +
    'CommitRejected DiscardUntrackedFile DiscardStagedChanges FolderWorkspace ' +
    'CleanFolderWorkspace FolderWorkspaceLoading FolderRepositoryUnreadable',
  'Review/Branches':
    'BranchPicker SwitchLocalBranch TrackRemoteBranch CreateBranch DetachedHead NoBranches ' +
    'LoadingBranches FilterByRef CannotListBranches OlderHost SwitchingBranch SwitchBlocked ' +
    'RetrySwitch TextDiff CommitDiff BinaryDiff ImageDiff LoadingDiff DiffUnavailable',
  'Review/Checks':
    'MixedResults AllPassing GitLabPipeline Empty Loading ChecksUnavailable RetryCheckDetails ' +
    'RetryingCheckDetails JobLog EmptyJobLog PendingJobLog JobLogNotRequested JobLogUnavailable',
  'Review/Create Review':
    'GitHubPullRequest GitLabMergeRequest PushBeforeCreate StackedPullRequest MissingTitle ' +
    'SameHeadAndBase ChooseBaseBranch PermissionDenied Submitting GeneratingDetails ' +
    'CreationRejected DraftAndClosedActions DraftActionBusy MarkReadyForReview ' +
    'MergeBlockedByConflicts MergeRejected MergedReviewCleanupBusy',
  'Review/Diffs':
    'Unstaged Staged Split Changes ChangesEmpty ChangesLoading Combined CombinedEmpty ' +
    'CombinedRetry AgentChanges AgentChangesViewOnly AgentChangesLoading AgentChangesEmpty ' +
    'AgentPatchRetry LargeFile',
  'Review/Conflicts':
    'Review SkippedByCombinedDiff DeletedFile Loading ReadFailed ResolvedLocally AllResolved ' +
    'EmptySnapshot',
  'Review/Behavior':
    'GitLabDetails GitHubSourceExcerpt NoBehavioralChanges ComparisonInProgress ' +
    'ComparisonFailed RetryComparison ProjectAccessRequired AnalyzerUnavailable',
  'Review/Comments':
    'SavedNote SentNote Draft ReviewCommentDraft RestoredDraft DraftRetry DraftSaving Notes ' +
    'NotesEmpty ClearNotes ClearingNotes OpenThread ResolvedThread ReadOnlyThread',
  'Tasks/Pull Request':
    'Conversation Checks ChecksFailing ChecksPending ChecksEmpty ChecksLoading Files ' +
    'FilesUnavailable FileDiffUnavailable FilesEmpty FilesLoading RepositoryUnavailable ' +
    'DetailsUnavailable',
  'Tasks/Merge Requests':
    'Description Closed Merged DetailsLoading DetailsUnavailable RetryDetails Conversation ' +
    'EmptyConversation Comment CommentDraftReset Edit SaveDetails CancelEdit Reviewers Files ' +
    'EmptyFiles InlineReview Pipeline EmptyPipeline JobLog JobLogLoading JobLogPermissionDenied ' +
    'RetryJob',
  'Tasks/Projects':
    'Picker PickerLoading PickerPermission Table Board BoardFallback Roadmap RoadmapFallback ' +
    'RestrictedItems EmptyView LoadingView UnavailableView',
  'Tasks/Jira Board':
    'Board ViewSwitching CurrentSprint EmptyLanes Updating MoveIssue RequiredTransitionComment ' +
    'TransitionRetry NoAvailableTransition',
  'Tasks/Jira Issue':
    'Detail EditTitle ChangeStatus IssueLinks LinkedWorkspace NoComments AddComment ' +
    'CommentsUnavailable Create CreateWithRequiredFields SubmitNewIssue LoadingCreateFields ' +
    'CreateFieldsUnavailable Creating',
  'Tasks/Linear/Issue':
    'IssueDetail EditIssueSheet ActivityWithoutComments LoadingActivity ActivityLoadFailed ' +
    'RetryActivity AddActivityComment LinkedWorkspace NewIssue SubmitNewIssue CreatingIssue',
  'Tasks/Linear/Projects and views':
    'ProjectsList NoProjects LoadingProjects ProjectsPermissionDenied ProjectOverview ' +
    'LoadingProjectOverview ProjectOverviewFailed RetryProjectOverview CustomViews ' +
    'NoCustomViews LoadingCustomViews CustomViewsLoadFailed CustomViewProjects NewProject ' +
    'SubmitNewProject CreatingProject',
  'Agents/Launch': 'DetectedAgents MissingAgent ModelOverride StaleModelOverride SshHostDefaults',
  'Agents/Floating Launch':
    'DefaultAgent ChooseAgent ChatDisabled CommitMessageAgent CommitMessageAgentDisabled ' +
    'WorkspaceAgentOrSetupOnly',
  'Agents/Continuation':
    'FocusedContinuation FullTranscript DetectingAgents NoEnabledAgents DetectionFailed ' +
    'ForkSession ForkWorkspaceReadOnly HandoffBrief',
  'Agents/Resume': 'InterruptedChats RetryableFailure UnconfirmedDelivery ResumeInProgress',
  'Agents/Activity':
    'GroupedByStatus GroupedByProject UnreadOnly ThreadDetails ClearCompleted NoActivity',
  'Agents/Avatar':
    'EmptyConversation Starting TurnedOff UnsupportedHost ConnectionLost UsageLimit ' +
    'MercuryBlocked MercuryReadyToRestart ' +
    'StoppedWithHistory ChatDisabled WorkflowPrompts VoiceDictation VoiceModelMissing ' +
    'VoicePermissionPending VoicePermissionDenied',
  'Agents/Avatar Rules':
    'RulesList EmptyRules ConfirmAndRemove ConfirmationRefused ConfirmationPending ' +
    'RuleCoverageEditor RuleScopeEditor',
  'Agents/Bots':
    'Home FirstRun Paused AllBotsPaused NoBotSelected Draft Create CreateFromTemplate Creating ' +
    'CreateFailureAndRetry ItemNeedsYou LoadingItem OutsiderItem WaitingItem CompletedItem',
  'Agents/Bot Settings':
    'ProposedSchedule ConfirmedSchedule NoSchedule WakeChannels DisconnectedChannels ' +
    'ConnectedChannels ChannelConnectionFailure NoAssignments BlockedAssignment',
  'Agents/Dashboard':
    'PopoutBoard InWindowDrawer FiltersAndSearch SubagentDetail NeedsYou IdleVisible Empty ' +
    'TerminalDetail TerminalUnavailable',
  'Agents/Needs You':
    'Waiting Empty RecentWithOriginFallback HostUnavailable TerminalPermission ' +
    'TerminalPermissionUnavailable RecoverAnswer RecoveredDraft ReviewIrreversibleApproval',
  'Agents/Skills':
    'Discovery Sharing Scanning Empty NoMatches DiscoveryFailure FreshnessUpdateAvailable ' +
    'FreshnessCurrent FreshnessNeedsAttention FreshnessFailure',
  'Chat/Conversation': 'Complete Empty Streaming Stopped OlderMessages LoadingHistory LoadFailed',
  'Chat/Composer':
    'Ready QueueWhileWorking SteerDraft Queued QueueEditing QueueSending QueuePaused ' +
    'ReturnedMessage RetrySend FixedPermissions Disabled',
  'Chat/Approvals':
    'ToolApproval PlanApproval WaitingInAnotherTurn StructuredQuestion SendingQuestionAnswer ' +
    'PermissionModes PermissionModeLocked',
  'Chat/Asks': 'AllFields Validation Submitting DeliveryFailure Unavailable Queue',
  'Chat/Resume Picker': 'SessionHistory',
  'Chat/Tools':
    'ToolOutput ToolRunning ToolFailed ToolInterrupted TestsPassed TestsFailed TestsRunning ' +
    'ChecklistPassed ChecklistFailed ChecklistPending ChecklistEmpty ChecklistSuperseded ' +
    'PermissionRequested PermissionDenied',
  'Chat/Turns':
    'SubagentsWorking SubagentsSettled ConsultReply ConsultRunning ConsultFailed MediaGallery ' +
    'MediaRetry RewindAvailable RewindBlocked',
  'Automation/Automations':
    'List Templates Loading LoadUnavailable CreationUnavailable Detail ExternalReadOnly ' +
    'RunUnavailable DeleteConfirmation PromptPreview EmptyHistory HistoryUnavailable',
  'Automation/Editor':
    'Create EditSchedule SchedulePreview InvalidSchedule Saving NoProjects Precheck ' +
    'SetupDecision SetupApproval ChangedSetupApproval',
  'Automation/Runs':
    'Dashboard Empty Loading PartialHistory RunDetail DispatchFailed Rerunning PrecheckSkipped ' +
    'OutputPreview Queued NoOutput',
  'Automation/Races':
    'NoRaceYet RaceUnsupported WorkersRunning RaceNeedsChoice RestorePreview RestoreReadRetry ' +
    'RestoreLoading StartRace RestoreConflict RestoreAlreadyMatches NoMeasuredResults ' +
    'PreferredResult ChooseAndClearResult ResultRestoreBlockedWhileRunning',
  'Automation/Loops':
    'SetupReady SetupWithoutAgent SetupSubmitting RunningRail PausedAtLimit ' +
    'ActionRefusedThenRetried DecisionNeeded SetupQueueNeedsItems StopConfirmation ' +
    'AgentHostUnreachable EmptyQueue ActiveQueue EvidenceHandoff HandoffWithIsolationGaps',
  'Automation/Adaptive':
    'CompletionGoal ImprovementWaitingForReading MeasurementPlan QueueItemPlan RubricPassed ' +
    'RubricCouldNotJudge MetricReadings RubricPlan AttemptsRecorded AttemptsEmpty ' +
    'AttemptsLoading AttemptsReadRetry',
  'Automation/Objectives':
    'ObjectiveDetail LoadingObjectiveDetail ObjectiveDetailUnsupported ObjectiveDetailFailed ' +
    'RequirementCoverage RequirementVerification RequirementsAwaitingApproval ' +
    'RequirementsUnsupported PlanRevisions ApprovedPlan EmptyPlan Enrollment ' +
    'NoEligibleWorkspace EnrollmentRetry',
  'Automation/Review Sitter':
    'Enrollment GitLabEnrollment LoadingStatus ServiceUnavailable ClosedReview Watching ' +
    'AwaitingApproval OwnerReadOnly Stopped ActivityUnavailable EnrollmentRetry',
  'Automation/Heimdall':
    'Fleet EmptyFleet RefreshingFleet RefreshFailed WatcherDetail UnreachableOwner ' +
    'LoadingWatcherDetail WatcherDetailUnavailable WorkerQuestion NoWorkers WorkersReadOnly ' +
    'WorkerStopping ApprovalEscalation EscalationReadOnly EscalationApproving FleetActivity ' +
    'EmptyActivity LoadingActivity PartialActivity Budget BudgetExhausted UnlimitedBudget ' +
    'BudgetBusy BudgetReadOnly',
  'Setup/Onboarding':
    'DefaultAgent ManualAgentPermissions NoDetectedAgents DetectingAgents AgentNotOnPath ' +
    'Appearance GhosttyDiscovered GhosttySearching GitHubCliMissing GitHubSignInNeeded ' +
    'GitHubSignInStarting GitHubConnected NotificationPermissionPending ' +
    'NotificationPermissionBlocked SkipConfirmation GitHubChecking GitHubStepSkipped ' +
    'Notifications NotificationPermissionChecking SkipWithEscape',
  'Setup/Guides':
    'SetupChecklist SetupChecklistInProgress FullDiskAccessRecommended FullDiskAccessGranted ' +
    'ContextualTour ContextualTourFinalStep NoSetupStepSelected',
  'Setup/Discover':
    'FeatureWall FeatureWallTasks FeatureWallAgents FeatureWallWorkbench FeatureWallCodeReview ' +
    'CommandPaletteTip VoiceDictationTip CliSetupTip CliSetupInstalling NativeChatUpgradeTip ' +
    'NativeChatAlreadyDefault SessionSearchTip SessionSearchIndexing SessionSearchReady ' +
    'OrcaFirstLaunchOffer OrcaKeychainDenied OrcaImportRunning OrcaImportFinished ' +
    'OrcaNothingNew OrcaImportRollback OrcaImportRetry',
  'Web/Connection':
    'Disconnected AccessRevoked ReconnectRequired AutomaticReconnect PairingRefused ' +
    'AwaitingSshSignIn ReplacedRuntime RendererRecovery',
  'Web/Pairing':
    'Initial InvalidPairingInput KeepSavedServer ReplacementUnavailable LegacyLinkUnavailable ' +
    'MobileLinkRejected SessionOnlyPairing ReusableCodeNotice SessionOnlyNotice',
  'Web/Remote':
    'HostPicker NoHostsMatch NoHosts PickerDisabled BoundedHostList SshTunnelUnsupported ' +
    'SshHomeNoexec SshServerNotAnswering SshLaunchSessionEnded',
  'Settings/Server Access':
    'HostVerification KeyPassphraseQueue RevokedSession IncorrectServer BatchUpdate',
  'Settings/MCP Sign-in': 'Authorization ManualCallback FailedAndRetry',
  'Controls/Gallery': 'Populated Long Empty Loading ErrorState Disconnected',
  'Controls/Actions':
    'PrimaryButton ButtonVariants IconButton DisabledButton BusyButton HorizontalButtonGroup ' +
    'VerticalButtonGroup UnpressedToggle PressedToggle DisabledToggle',
  'Controls/Selections':
    'UncheckedCheckbox CheckedCheckbox MixedCheckbox DisabledCheckbox SwitchOff SwitchOn ' +
    'DisabledSwitch PendingSwitch SavingSwitch SelectPlaceholder SelectMenu InvalidSelect ' +
    'DisabledSelect RepositoryMultiCombobox AllRepositoriesSelected NoRepositories ' +
    'SingleToggleGroup MultipleToggleGroup',
  'Controls/Fields':
    'LabeledTextarea CodeTextarea CellTextarea InvalidTextarea DisabledTextarea ColorSwatch ' +
    'ColorEditor KeyboardSlider RangeSlider DisabledSlider',
  'Controls/Overlays':
    'ConfirmationDialog DetailsSheet CommandSelection CommandNoResults HoverPreview ' +
    'TooltipKeyboard AnchoredPopover DialogOverPopover',
  'Controls/Menus': 'DropdownChoices NestedDropdown ContextChoices',
  'Controls/Layout':
    'WorkspaceCard ScrollableActivity CollapsedDetails AccordionSections KeyboardTabs',
  'Controls/Status':
    'StatusBadges DeterminateProgress IndeterminateProgress SavedToast RetryToast LoadingToast ' +
    'SecurityPermission',
  'Controls/Icons':
    'FileTypes AgentIdentities UnknownAgent ChatEngineBadge DetachedHead DetachedHeadIcon ' +
    'CopyCheckOutput CopyRejected NothingToCopy CopyCode',
  'Controls/Indicators':
    'AgentIdle AgentWorking AgentMonitoring AgentBlocked AgentQuestion AgentPermission ' +
    'AgentInterrupted AgentFailed AgentDone AgentStale AgentUnconfirmed AgentProgress ' +
    'AgentProgressPaused WorktreeActivity WorktreeNeedsPermission WorktreeFailure ' +
    'WorktreeInterrupted WorktreeUnconfirmed Loading LoadingReviewDescription ' +
    'LoadingReviewConversation LoadingReviewFiles LoadingReviewChecks IntegrationConnected ' +
    'IntegrationNeedsAttention IntegrationDisconnected',
  'Controls/Shortcuts':
    'ShortcutChips DoubleTap EnterButtonHint ModifiedEnterButtonHint DestructiveConfirmation ' +
    'ConfirmationWithField AcknowledgeNotice'
}
