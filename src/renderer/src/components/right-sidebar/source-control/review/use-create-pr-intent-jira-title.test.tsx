// @vitest-environment happy-dom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { clearSessionPullRequestDraftsForWorktree } from '@/lib/pull-request-draft-session'
import { localizedHostedReviewCopy } from '@/i18n/hosted-review-localized-copy'
import { makeRepo, makeWorktree } from '../../../worktree-jump-palette-test-fixtures'
import { getDefaultSettings } from '../../../../../../shared/constants'
import {
  getDefaultSourceControlAiSettings,
  DEFAULT_SOURCE_CONTROL_AI_PR_CREATION_DEFAULTS
} from '../../../../../../shared/source-control-ai-settings'
import type { HostedReviewCreationEligibility } from '../../../../../../shared/hosted-review'
import type { CreatePrIntentRunToken } from './create-pr-intent-flow'
import { useSourceControlCreatePrIntentReview } from './use-create-pr-intent-review'
import { useSourceControlCreateReviewComposer } from './use-create-review-composer'

const runtime = vi.hoisted(() => ({ generate: vi.fn() }))
vi.mock('@/runtime/runtime-git-generation-client', () => ({
  generateRuntimePullRequestFields: runtime.generate
}))
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  runtime.generate.mockReset()
  clearSessionPullRequestDraftsForWorktree('wt-add-login')
  clearSessionPullRequestDraftsForWorktree('wt-fix-logout')
})

const aiSettings = {
  ...getDefaultSettings('/fixture'),
  sourceControlAi: { ...getDefaultSourceControlAiSettings(), agentId: 'cursor' as const }
}
const createReturningReview = () =>
  vi.fn().mockResolvedValue({ ok: true, number: 100, url: 'https://example.com/reviews/100' })

type TestRunToken = CreatePrIntentRunToken & {
  provider: 'github' | 'gitlab'
  baseRef: string | null
}

function intentRunInput(
  token: TestRunToken,
  createHostedReview: ReturnType<typeof createReturningReview>
) {
  return {
    activeRepo: { ...makeRepo(), connectionId: 'owner' },
    createHostedReview,
    createPrInFlightRef: { current: {} },
    createPrIntentActiveTargetConflicts: () => false,
    createPrIntentCurrentTargetRef: { current: token },
    createPrIntentRunStillOwnsWorktree: () => true,
    getCreatePrIntentOperationTarget: () => ({
      target: { kind: 'local' as const },
      worktreeId: token.worktreeId,
      worktreePath: token.worktreePath
    }),
    handlePullRequestCreated: vi.fn(),
    hostedReviewCreateCopy: localizedHostedReviewCopy(token.provider),
    resolvedPrCreationDefaults: DEFAULT_SOURCE_CONTROL_AI_PR_CREATION_DEFAULTS,
    setCreatePrInFlightByWorktree: vi.fn(),
    setCreatePrIntentNoticeForWorktree: vi.fn()
  }
}

it.each(['github', 'gitlab'] as const)(
  'prefixes unattended %s review creation before and after generation',
  async (provider) => {
    const workspace = makeWorktree('wt-1', 'Jira task', {
      linkedWorkItem: {
        provider: 'jira',
        type: 'issue',
        number: 0,
        title: 'Fix login',
        jiraIdentifier: 'ALT-42',
        url: 'https://jira.example.com/browse/alt-42'
      }
    })
    const lookup = vi
      .spyOn(useAppStore.getState(), 'getKnownWorktreeById')
      .mockReturnValue(workspace)
    const token = {
      repoId: 'repo-1',
      worktreeId: 'wt-1',
      worktreePath: '/repo/wt',
      branch: 'user/alt-42-fix-login',
      provider,
      baseRef: null,
      startedAt: 1
    }
    const eligibility: HostedReviewCreationEligibility = {
      provider,
      review: null,
      canCreate: true,
      blockedReason: null,
      nextAction: null,
      reviewLookupOutcome: 'not_found',
      defaultBaseRef: 'main',
      title: 'Fix login',
      body: 'Details'
    }
    const create = createReturningReview()
    const { result, rerender } = renderHook<
      {
        createHostedReviewForCreatePrIntent: ReturnType<
          typeof useSourceControlCreatePrIntentReview
        >['createHostedReviewForCreatePrIntent']
      },
      { settings: typeof aiSettings | null }
    >(
      ({ settings }) =>
        useSourceControlCreatePrIntentReview({
          ...intentRunInput(token, create),
          prBase: 'main',
          prFieldsOwnerKey: null,
          settings
        }),
      { initialProps: { settings: null } }
    )
    await expect(
      result.current.createHostedReviewForCreatePrIntent(token, eligibility)
    ).resolves.toBe(true)
    expect(create).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ title: 'ALT-42 Fix login' })
    )
    expect(lookup).toHaveBeenCalledWith('wt-1', 'ssh:owner')
    runtime.generate.mockResolvedValue({
      success: true,
      fields: { base: 'main', title: 'alt-42 ALT-42 Better login', body: 'Generated', draft: false }
    })
    rerender({ settings: aiSettings })
    await expect(
      result.current.createHostedReviewForCreatePrIntent(token, eligibility)
    ).resolves.toBe(true)
    expect(runtime.generate).toHaveBeenCalled()
    expect(create).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.objectContaining({ title: 'ALT-42 Better login' })
    )
  }
)

describe('text typed in the composer before an unattended create', () => {
  // Main never sends a title or body, so the composer is the only source of typed text.
  const ready: HostedReviewCreationEligibility = {
    provider: 'github',
    review: null,
    canCreate: true,
    blockedReason: null,
    nextAction: null,
    reviewLookupOutcome: 'not_found',
    defaultBaseRef: 'main'
  }
  const dirty: HostedReviewCreationEligibility = {
    ...ready,
    canCreate: false,
    blockedReason: 'dirty',
    nextAction: 'commit'
  }
  type PanelProps = {
    branch: string
    eligibility: HostedReviewCreationEligibility
    settings: typeof aiSettings | null
  }

  function renderPanel(settings: PanelProps['settings'] = null) {
    const create = createReturningReview()
    const tokenFor = (branch: string): TestRunToken => ({
      repoId: 'repo-1',
      worktreeId: `wt-${branch}`,
      worktreePath: `/repo/${branch}`,
      branch,
      provider: 'github',
      baseRef: 'main',
      startedAt: 1
    })
    const { result, rerender } = renderHook(
      ({ branch, eligibility, settings }: PanelProps) => {
        const token = tokenFor(branch)
        const run = intentRunInput(token, create)
        const composer = useSourceControlCreateReviewComposer({
          activePullRequestGenerationKey: null,
          activePullRequestGenerationRecord: null,
          activePullRequestGenerationSeedRestoreKey: null,
          activeRepo: run.activeRepo,
          activeRepoTarget: { kind: 'local' },
          activeWorktreeId: token.worktreeId,
          branchName: branch,
          effectiveBaseRef: 'main',
          fetchHostedReviewForBranch: vi.fn(),
          handleBranchChangedByPullRequestGeneration: vi.fn(),
          handleCancelGeneratePullRequestFieldsForActive: vi.fn(),
          handleGeneratePullRequestFieldsForActive: vi.fn(),
          handlePullRequestGenerationSeedRestored: vi.fn(),
          hostedReviewCreateProvider: 'github',
          hostedReviewCreation: eligibility,
          isCreatingPr: false,
          openPullRequestGenerationDialog: vi.fn(),
          resolvedPrCreationDefaults: run.resolvedPrCreationDefaults,
          settings,
          sourceControlAiActionsVisible: true,
          updatePullRequestGenerationRecord: vi.fn(),
          worktreePath: token.worktreePath
        })
        const review = useSourceControlCreatePrIntentReview({ ...run, ...composer, settings })
        return { composer, create: () => review.createHostedReviewForCreatePrIntent(token, ready) }
      },
      { initialProps: { branch: 'add-login', eligibility: ready, settings } }
    )
    return { create, result, rerender }
  }

  it('keeps the typed fields when the branch turns dirty before the click', async () => {
    const { create, result, rerender } = renderPanel()
    act(() => {
      result.current.composer.setPrTitle('Typed title')
      result.current.composer.setPrBody('Typed body')
      result.current.composer.setPrDraft(true)
    })
    rerender({ branch: 'add-login', eligibility: dirty, settings: null })

    await expect(result.current.create()).resolves.toBe(true)

    expect(create).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        head: 'add-login',
        title: 'Typed title',
        body: 'Typed body',
        draft: true
      })
    )
  })

  it('never posts fields typed for another workspace', async () => {
    const { create, result, rerender } = renderPanel()
    act(() => {
      result.current.composer.setPrTitle('Typed title')
      result.current.composer.setPrBody('Typed body')
      result.current.composer.setPrDraft(true)
    })
    rerender({ branch: 'fix-logout', eligibility: dirty, settings: null })

    await expect(result.current.create()).resolves.toBe(true)

    expect(create).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        head: 'fix-logout',
        title: 'Fix logout',
        body: '',
        draft: false
      })
    )
  })

  it('generates only the fields that were not typed', async () => {
    runtime.generate.mockResolvedValue({
      success: true,
      fields: { base: 'main', title: 'Generated title', body: 'Generated body', draft: false }
    })
    const { create, result, rerender } = renderPanel(aiSettings)
    act(() => result.current.composer.setPrTitle('Typed title'))
    rerender({ branch: 'add-login', eligibility: dirty, settings: aiSettings })

    await expect(result.current.create()).resolves.toBe(true)

    expect(create).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ title: 'Typed title', body: 'Generated body' })
    )
  })

  it('generates the description when the editor reported an edit but it is empty', async () => {
    runtime.generate.mockResolvedValue({
      success: true,
      fields: { base: 'main', title: 'Generated title', body: 'Generated body', draft: false }
    })
    const { create, result, rerender } = renderPanel(aiSettings)
    act(() => result.current.composer.setPrBody(''))
    rerender({ branch: 'add-login', eligibility: dirty, settings: aiSettings })
    expect(result.current.composer.prFieldRevisions.body).toBeGreaterThan(0)

    await expect(result.current.create()).resolves.toBe(true)

    expect(create).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ title: 'Generated title', body: 'Generated body' })
    )
  })

  it('keeps the typed fields after the composer was refilled for another branch', async () => {
    const { create, result, rerender } = renderPanel()
    act(() => {
      result.current.composer.setPrTitle('Typed title')
      result.current.composer.setPrBody('Typed body')
      result.current.composer.setPrDraft(true)
    })
    rerender({ branch: 'fix-logout', eligibility: ready, settings: null })
    act(() => result.current.composer.setPrTitle('Other title'))
    rerender({ branch: 'add-login', eligibility: dirty, settings: null })

    await expect(result.current.create()).resolves.toBe(true)

    expect(create).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        head: 'add-login',
        title: 'Typed title',
        body: 'Typed body',
        draft: true
      })
    )
  })

  it('does not reuse the fields of a draft that was already submitted', async () => {
    const { create, result, rerender } = renderPanel()
    act(() => {
      result.current.composer.setPrTitle('Submitted title')
      result.current.composer.setPrBody('Submitted body')
    })
    clearSessionPullRequestDraftsForWorktree('wt-add-login')
    rerender({ branch: 'add-login', eligibility: dirty, settings: null })

    await expect(result.current.create()).resolves.toBe(true)

    expect(create).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ title: 'Add login', body: '' })
    )
  })

  it('keeps a title typed while the details are generated', async () => {
    const { create, result } = renderPanel(aiSettings)
    runtime.generate.mockImplementation(async () => {
      act(() => result.current.composer.setPrTitle('Typed during generation'))
      return {
        success: true,
        fields: { base: 'main', title: 'Generated title', body: 'Generated body', draft: false }
      }
    })

    await expect(result.current.create()).resolves.toBe(true)

    expect(create).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ title: 'Typed during generation', body: 'Generated body' })
    )
  })
})
