import { GIT_CHECK_IGNORED_MAX_PATHS } from '../git-check-ignored-limit'
import { z } from 'zod'
import { OptionalGitAdmissionTier } from './git-admission-tier-params'
import { OptionalTuiAgent } from './worktree-params'

export const WorktreeSelector = z.object({
  worktree: z
    .unknown()
    .transform((v) => (typeof v === 'string' ? v : ''))
    .pipe(z.string().min(1, 'Missing worktree selector'))
})

const PausedOperation = z.object({
  kind: z.enum(['merge', 'rebase', 'cherry-pick', 'revert']),
  runId: z.string().regex(/^[0-9a-f]{64}$/)
})

const pausedRunAction = {
  action: z.enum(['continue', 'abort']),
  operation: PausedOperation,
  reportOutcome: z.boolean().optional()
}
const pausedSkipAction = {
  action: z.literal('skip-empty-rebase'),
  operation: PausedOperation.extend({ kind: z.literal('rebase') }),
  replayOid: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i),
  reportOutcome: z.boolean().optional()
}
const pausedPathAction = {
  action: z.enum(['keep-file', 'accept-deletion', 'mark-resolved']),
  operation: PausedOperation.nullable(),
  path: z.string().min(1)
}
export const GitPausedOperationRequest = z.discriminatedUnion('action', [
  z.object(pausedRunAction),
  z.object(pausedSkipAction),
  z.object(pausedPathAction)
])
export const GitUpdatePausedOperation = z.discriminatedUnion('action', [
  WorktreeSelector.extend(pausedRunAction),
  WorktreeSelector.extend(pausedSkipAction),
  WorktreeSelector.extend(pausedPathAction)
])

export const GitStatusParams = WorktreeSelector.extend({
  admissionTier: OptionalGitAdmissionTier,
  includeIgnored: z.boolean().optional(),
  includeLineStats: z.boolean().optional(),
  bypassEffectiveUpstreamNegativeCache: z.boolean().optional(),
  reuseLineStats: z.boolean().optional(),
  // Shape is re-validated host-side before it reaches a git argv.
  branchLineTotalMergeBase: z.string().optional()
})

export const GitCheckIgnored = WorktreeSelector.extend({
  paths: z.array(z.string().min(1, 'Missing path')).max(GIT_CHECK_IGNORED_MAX_PATHS)
})

export const GitSubmoduleStatus = WorktreeSelector.extend({
  submodulePath: z
    .unknown()
    .transform((v) => (typeof v === 'string' ? v : ''))
    .pipe(
      z
        .string()
        .min(1, 'Missing submodule path')
        // Why: never let a submodule path be parsed as a git flag (arg injection).
        .refine((value) => !value.startsWith('-'), 'Submodule path must not start with -')
    ),
  // Why: submodule expansion is requested from a Source Control row; the row
  // area determines whether the gitlink range is HEAD->index or index->worktree.
  area: z.enum(['staged', 'unstaged', 'untracked']).optional()
})

export const GitFilePath = WorktreeSelector.extend({
  filePath: z
    .unknown()
    .transform((v) => (typeof v === 'string' ? v : ''))
    .pipe(z.string().min(1, 'Missing file path'))
})

export const GitDiff = GitFilePath.extend({
  staged: z.boolean(),
  compareAgainstHead: z.boolean().optional(),
  oldPath: z.string().optional(),
  legacyTextPreview: z.literal(true).optional()
})

// Hosts that predate knownHeadOid ignore it and resend the full blame.
export const GitBlame = GitFilePath.extend({
  knownHeadOid: z.string().optional()
})

export const GitBranchCompare = WorktreeSelector.extend({
  admissionTier: OptionalGitAdmissionTier,
  baseRef: z
    .unknown()
    .transform((v) => (typeof v === 'string' ? v : ''))
    .pipe(
      z
        .string()
        .min(1, 'Missing base ref')
        .refine((value) => !value.startsWith('-'), 'Base ref must not start with -')
    )
})

export const FullGitObjectId = z
  .string()
  .regex(/^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/, 'Expected a full git object id')

export const GitCommitCompare = WorktreeSelector.extend({
  commitId: z
    .unknown()
    .transform((v) => (typeof v === 'string' ? v : ''))
    .pipe(FullGitObjectId)
})

export const GitHistory = WorktreeSelector.extend({
  limit: z.number().int().min(1).max(200).optional(),
  baseRef: z.string().nullable().optional(),
  branchOnly: z.boolean().optional(),
  skip: z.number().int().min(0).max(100_000).optional()
})

export const GitBranchDiff = GitFilePath.extend({
  compare: z.object({
    baseRef: z.string().optional(),
    baseOid: FullGitObjectId.optional(),
    headOid: FullGitObjectId,
    mergeBase: FullGitObjectId
  }),
  oldPath: z.string().optional()
})

export const GitCommitDiff = GitFilePath.extend({
  commitOid: FullGitObjectId,
  parentOid: FullGitObjectId.nullable().optional(),
  oldPath: z.string().optional()
})

export const GitCommit = WorktreeSelector.extend({
  message: z
    .unknown()
    .transform((v) => (typeof v === 'string' ? v : ''))
    .pipe(z.string().min(1, 'Missing commit message'))
})

export const CommitMessageModelCapability = z.object({
  id: z.string(),
  label: z.string(),
  thinkingLevels: z.array(z.object({ id: z.string(), label: z.string() })).optional(),
  defaultThinkingLevel: z.string().optional()
})

export const CommitMessageAiSettings = z.object({
  enabled: z.boolean(),
  agentId: z.string().nullable(),
  selectedModelByAgent: z.record(z.string(), z.string()),
  selectedModelByAgentByHost: z.record(z.string(), z.record(z.string(), z.string())).optional(),
  discoveredModelsByAgent: z.record(z.string(), z.array(CommitMessageModelCapability)).optional(),
  discoveredModelsByAgentByHost: z
    .record(z.string(), z.record(z.string(), z.array(CommitMessageModelCapability)))
    .optional(),
  selectedThinkingByModel: z.record(z.string(), z.string()),
  customPrompt: z.string(),
  customAgentCommand: z.string()
})

export const SourceControlLaunchOptionValue = z.union([z.string().min(1).max(128), z.boolean()])
export const SourceControlLaunchOptions = z.object({
  model: z.string().min(1).max(128).optional(),
  optionValues: z
    .record(z.string().min(1).max(64), SourceControlLaunchOptionValue)
    .refine((values) => Object.keys(values).length <= 16, 'Too many launch option values')
    .optional()
})

export const SourceControlAiSettings = CommitMessageAiSettings.omit({ customPrompt: true }).extend({
  actions: z
    .record(
      z.string(),
      z.object({
        agentId: z.string().nullable().optional(),
        commandInputTemplate: z.string().optional(),
        agentArgs: z.string().optional(),
        launchOptions: SourceControlLaunchOptions.nullable().optional()
      })
    )
    .optional(),
  instructionsByOperation: z.record(z.string(), z.string()).optional(),
  modelOverridesByOperation: z
    .record(
      z.string(),
      z.object({
        selectedModelByAgent: z.record(z.string(), z.string()).optional(),
        selectedModelByAgentByHost: z
          .record(z.string(), z.record(z.string(), z.string()))
          .optional(),
        selectedThinkingByModel: z.record(z.string(), z.string()).optional()
      })
    )
    .optional(),
  prCreationDefaults: z
    .object({
      draft: z.boolean().optional(),
      useTemplate: z.boolean().optional(),
      generateDetailsOnOpen: z.boolean().optional(),
      openAfterCreate: z.boolean().optional()
    })
    .optional(),
  launchActionDefaults: z
    .record(
      z.string(),
      z.object({
        agentId: z.string().nullable().optional(),
        commandInputTemplate: z.string().optional(),
        agentArgs: z.string().optional(),
        launchOptions: SourceControlLaunchOptions.nullable().optional()
      })
    )
    .optional()
})

export const ResolvedSourceControlAiGenerationParams = z.object({
  agentId: z.string(),
  model: z.string(),
  thinkingLevel: z.string().optional(),
  customPrompt: z.string().optional(),
  commandInputTemplate: z.string().optional(),
  agentArgs: z.string().optional(),
  recipeAgentArgs: z.string().optional(),
  launchOptions: SourceControlLaunchOptions.optional(),
  customAgentCommand: z.string().optional(),
  agentCommandOverride: z.string().optional()
})

export const GitGenerateCommitMessage = WorktreeSelector.extend({
  commitMessageAi: CommitMessageAiSettings.optional(),
  sourceControlAi: SourceControlAiSettings.optional(),
  sourceControlAiResolvedParams: ResolvedSourceControlAiGenerationParams.optional(),
  agentCmdOverrides: z.record(z.string(), z.string()).optional(),
  defaultTuiAgent: OptionalTuiAgent.nullable(),
  commitMessageDiscoveryHostKey: z.string().optional()
})

export const GitDiscoverCommitMessageModels = WorktreeSelector.extend({
  agentId: z.string().min(1, 'Missing agent id'),
  agentCmdOverrides: z.record(z.string(), z.string()).optional()
})

export const GitGeneratePullRequestFields = GitGenerateCommitMessage.extend({
  base: z.string().min(1, 'Missing base branch'),
  title: z.string(),
  body: z.string(),
  draft: z.boolean(),
  provider: z.enum(['github', 'gitlab', 'unsupported']).optional(),
  useTemplate: z.boolean().optional()
})

export const GitBulkPaths = WorktreeSelector.extend({
  filePaths: z.array(z.string().min(1, 'Missing file path'))
})

// Why: optional so older hosts strip it and stage the listed `filePaths` instead.
export const GitBulkStage = GitBulkPaths.extend({
  scope: z.enum(['all', 'tracked']).optional()
})

export const GitPushTargetParam = z.object({
  remoteName: z.string(),
  branchName: z.string(),
  remoteUrl: z.string().optional(),
  remoteCreated: z.boolean().optional()
})

export const GitPush = WorktreeSelector.extend({
  publish: z.boolean().optional(),
  forceWithLease: z.boolean().optional(),
  pushTarget: GitPushTargetParam.optional()
})

export const GitTargetedRemote = WorktreeSelector.extend({
  pushTarget: GitPushTargetParam.optional()
})

export const GitForkSync = WorktreeSelector.extend({
  expectedUpstream: z.object({
    owner: z.string().trim().min(1),
    repo: z.string().trim().min(1),
    host: z.string().trim().optional()
  })
})

export const GitLocalBaseBranchSync = WorktreeSelector.extend({
  action: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('sync'),
      operationId: z.string().uuid(),
      snapshot: z.object({
        localBranch: z.string().min(1),
        localOid: z.string().min(40).max(64),
        remoteOid: z.string().min(40).max(64),
        remoteTrackingRef: z.string().min(1)
      })
    }),
    z.object({ kind: z.literal('status'), operationId: z.string().uuid() }),
    z.object({ kind: z.literal('undo'), operationId: z.string().uuid() })
  ])
})

export const GitRebaseFromBase = WorktreeSelector.extend({
  baseRef: z
    .unknown()
    .transform((v) => (typeof v === 'string' ? v : ''))
    .pipe(
      z
        .string()
        .min(1, 'Missing base ref')
        .refine((value) => !value.startsWith('-'), 'Base ref must not start with -')
    )
})

export const GitCheckout = WorktreeSelector.extend({
  branch: z
    .unknown()
    .transform((v) => (typeof v === 'string' ? v : ''))
    .pipe(
      z
        .string()
        .min(1, 'Missing branch')
        // Why: never let a branch arg be parsed as a git flag (arg injection).
        .refine((value) => !value.startsWith('-'), 'Branch must not start with -')
    )
})

export const GitRemoteFileUrl = WorktreeSelector.extend({
  relativePath: z
    .unknown()
    .transform((v) => (typeof v === 'string' ? v : ''))
    .pipe(z.string().min(1, 'Missing relative path')),
  line: z.number().int().min(1),
  endLine: z.number().int().min(1).optional()
})

export const GitRemoteCommitUrl = WorktreeSelector.extend({
  sha: z
    .unknown()
    .transform((v) => (typeof v === 'string' ? v : ''))
    .pipe(FullGitObjectId)
})
