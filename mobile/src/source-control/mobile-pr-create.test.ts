import { describe, expect, it } from 'vitest'
import type {
  HostedReviewCreationEligibility,
  HostedReviewLookupOutcome
} from '../../../src/shared/hosted-review'
import { shouldOpenChecksPanelCreateComposer } from '../../../src/renderer/src/components/right-sidebar/checks-panel-review-creation'
import { GITHUB_DRAFT_IMAGES_RUNTIME_CAPABILITY } from '../../../src/shared/github/draft-images'
import { rpcFail, rpcOk, rpcTestClient } from '../test-support/rpc-test-client'
import type { RpcResponse } from '../transport/types'
import {
  noConfiguredBase,
  reviewEligibility,
  sentMethods
} from './mobile-hosted-review.test-fixture'
import {
  buildMobilePrCreateParams,
  createMobilePr,
  getMobilePrCreateBlockMessage,
  mobileRepoSelectorFromWorktreeId,
  resolveMobilePrPrefill,
  shouldPushBeforeMobilePrCreate,
  type MobilePrPrefill
} from './mobile-pr-create'

const WORKTREE = 'repo-1::/tmp/wt'
const UNCONFIRMED =
  'Quirky could not confirm whether this branch already has a pull request. Try again in a moment.'
const COMMIT_FIRST = 'Commit changes before creating a pull request.'
const PR_URL = 'https://github.com/o/r/pull/42'

describe('mobileRepoSelectorFromWorktreeId', () => {
  it('extracts the repo id before the :: separator', () => {
    expect(mobileRepoSelectorFromWorktreeId(WORKTREE)).toBe('id:repo-1')
    expect(mobileRepoSelectorFromWorktreeId('repo-1')).toBe('id:repo-1')
  })
})

describe('buildMobilePrCreateParams', () => {
  it('trims fields and drops empty optionals', () => {
    expect(
      buildMobilePrCreateParams(WORKTREE, {
        provider: 'github',
        base: ' main ',
        title: '  Add feature  ',
        body: '   ',
        draft: false,
        useTemplate: true
      })
    ).toEqual({
      repo: 'id:repo-1',
      worktree: 'id:repo-1::/tmp/wt',
      provider: 'github',
      base: 'main',
      title: 'Add feature',
      draft: false,
      useTemplate: true
    })
  })

  it('keeps a non-empty body and head', () => {
    const params = buildMobilePrCreateParams(WORKTREE, {
      provider: 'gitlab',
      base: 'main',
      head: 'feature/x',
      title: 'T',
      body: 'Body text',
      draft: true
    })
    expect(params).toMatchObject({ head: 'feature/x', body: 'Body text', draft: true })
  })
})

describe('mobile create form gating parity', () => {
  function blockMessage(overrides: Partial<MobilePrPrefill> = {}) {
    return getMobilePrCreateBlockMessage({
      provider: 'github',
      base: 'main',
      title: 'Add feature',
      body: '',
      canCreate: true,
      blockedReason: null,
      ...overrides
    })
  }

  function desktopAllowsComposer(
    overrides: Partial<HostedReviewCreationEligibility> & {
      reviewLookupOutcome: HostedReviewLookupOutcome
    }
  ) {
    const { reviewLookupOutcome } = overrides
    return shouldOpenChecksPanelCreateComposer({
      activeReview: null,
      isFolder: false,
      branch: 'feature/x',
      hostedReviewCreation: { ...reviewEligibility(overrides), reviewLookupOutcome }
    })
  }

  it.each([
    { reason: null, canCreate: true },
    { reason: 'dirty', canCreate: false },
    { reason: 'detached_head', canCreate: false },
    { reason: 'default_branch', canCreate: false },
    { reason: 'no_upstream', canCreate: false },
    { reason: 'needs_push', canCreate: false },
    { reason: 'needs_sync', canCreate: false },
    { reason: 'auth_required', canCreate: false },
    { reason: 'unsupported_provider', canCreate: false },
    { reason: 'existing_review', canCreate: false },
    { reason: 'fork_head_unsupported', canCreate: false }
  ] as const)('matches desktop composer gating for $reason', ({ reason, canCreate }) => {
    // Current hosts always send the lookup outcome, so thread it through the gate.
    const eligibility = {
      canCreate,
      blockedReason: reason,
      nextAction: null,
      reviewLookupOutcome: 'not_found'
    } as const

    expect(blockMessage(eligibility) === null).toBe(desktopAllowsComposer(eligibility))
  })

  it('fails closed when the review-lookup outcome is missing (older host)', () => {
    expect(blockMessage()).toBe(UNCONFIRMED)
    expect(blockMessage({ canCreate: false, blockedReason: 'needs_push' })).toBe(UNCONFIRMED)
  })

  it('fails closed on an unavailable review lookup even when eligibility looks ready', () => {
    expect(blockMessage({ reviewLookupOutcome: 'unavailable' })).toBe(UNCONFIRMED)
  })

  it('fails closed on unavailable even on the needs_push Push & Create path', () => {
    const unavailable = {
      canCreate: false,
      blockedReason: 'needs_push',
      reviewLookupOutcome: 'unavailable'
    } as const
    expect(blockMessage(unavailable)).not.toBeNull()
    expect(desktopAllowsComposer(unavailable)).toBe(false)
  })

  it('stays safely blocked for a reason added by a newer desktop contract', () => {
    expect(
      blockMessage({
        canCreate: false,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a reason only a newer host sends.
        blockedReason: 'future_desktop_reason' as MobilePrPrefill['blockedReason']
      })
    ).toBe('This branch is not ready for a pull request yet.')
  })
})

describe('resolveMobilePrPrefill', () => {
  const baseArgs = {
    branch: 'feature/x',
    title: 'feature/x',
    hasUncommittedChanges: false,
    hasUpstream: true,
    ahead: 1,
    behind: 0
  }
  const found = (overrides: Parameters<typeof reviewEligibility>[0]) =>
    rpcOk(
      reviewEligibility({ title: 'Add feature', reviewLookupOutcome: 'not_found', ...overrides })
    )
  const needsPush = { canCreate: false, blockedReason: 'needs_push', nextAction: 'push' } as const
  const dirty = { canCreate: false, blockedReason: 'dirty', nextAction: 'commit' } as const
  const resolve = (responses: RpcResponse[]) =>
    resolveMobilePrPrefill(rpcTestClient([...noConfiguredBase(), ...responses]), WORKTREE, baseArgs)

  it('sends back a provider token this build does not list, unchanged', async () => {
    // An enum fallback here once sent 'unsupported' and the 'codeberg' host refused its own provider.
    const client = rpcTestClient([
      ...noConfiguredBase(),
      rpcOk({
        ...reviewEligibility({ title: 'Add feature', reviewLookupOutcome: 'not_found' }),
        provider: 'codeberg'
      }),
      rpcOk({ ok: true, number: 12, url: 'https://codeberg.test/pr/12' }),
      rpcOk({ worktree: { id: 'wt' } })
    ])
    const prefill = await resolveMobilePrPrefill(client, WORKTREE, baseArgs)
    expect(prefill.provider).toBe('codeberg')

    await createMobilePr(client, WORKTREE, {
      provider: prefill.provider,
      base: prefill.base,
      title: prefill.title,
      body: prefill.body,
      draft: false
    })
    const created = client.sendRequest.mock.calls.find(([m]) => m === 'hostedReview.create')
    expect(created?.[1]).toMatchObject({ provider: 'codeberg' })
  })

  it('derives provider/base/title/body from eligibility (non-GitHub honored)', async () => {
    const reply = found({ provider: 'gitlab', defaultBaseRef: 'develop', body: 'Body' })
    await expect(resolve([reply])).resolves.toEqual({
      provider: 'gitlab',
      base: 'develop',
      baseRef: 'develop',
      title: 'Add feature',
      body: 'Body',
      canCreate: true,
      blockedReason: null,
      nextAction: null,
      reviewLookupOutcome: 'not_found'
    })
  })

  it('marks needs_push eligibility for submit-time push parity', async () => {
    const prefill = await resolve([found(needsPush)])
    expect(shouldPushBeforeMobilePrCreate(prefill)).toBe(true)
    expect(getMobilePrCreateBlockMessage(prefill)).toBeNull()
  })

  it('returns a mobile block message for desktop-blocked create states', async () => {
    const prefill = await resolve([found({ ...dirty, title: undefined, body: undefined })])
    expect(getMobilePrCreateBlockMessage(prefill)).toBe(COMMIT_FIRST)
  })

  it('returns a blocked fallback when eligibility is unavailable', async () => {
    const prefill = await resolve([rpcFail('nope')])
    expect(prefill).toEqual({
      provider: 'github',
      base: 'main',
      title: 'feature/x',
      body: '',
      // No `canCreate`: a false one would tell the user the branch is not ready.
      blockedReason: null,
      nextAction: null,
      reviewLookupOutcome: 'unavailable'
    })
    expect(getMobilePrCreateBlockMessage(prefill)).not.toBeNull()
  })

  it.each([
    ['a malformed reply', () => rpcOk({ provider: 7 })],
    ['a refusal', () => rpcFail('nope')],
    [
      'a transport rejection',
      (): RpcResponse => {
        throw new Error('offline')
      }
    ]
  ])('asks the user to retry after %s', async (_name, answer) => {
    const prefill = await resolveMobilePrPrefill(rpcTestClient(answer), WORKTREE, baseArgs)
    expect(prefill.canCreate).toBeUndefined()
    expect(getMobilePrCreateBlockMessage(prefill)).toBe(UNCONFIRMED)
  })

  it('still blocks when the host determined the branch is not ready', async () => {
    const prefill = await resolve([found(dirty)])
    expect(prefill.canCreate).toBe(false)
    expect(getMobilePrCreateBlockMessage(prefill)).toBe(COMMIT_FIRST)
  })

  it('threads reviewLookupOutcome from eligibility into the prefill and blocks needs_push', async () => {
    const prefill = await resolve([found({ ...needsPush, reviewLookupOutcome: 'unavailable' })])
    expect(prefill.reviewLookupOutcome).toBe('unavailable')
    expect(getMobilePrCreateBlockMessage(prefill)).not.toBeNull()
  })

  it('blocks without calling the RPC when there is no branch', async () => {
    const client = rpcTestClient([])
    const result = await resolveMobilePrPrefill(client, WORKTREE, {
      ...baseArgs,
      branch: undefined
    })
    expect(result).toMatchObject({
      provider: 'github',
      canCreate: false,
      blockedReason: 'detached_head'
    })
    expect(client.sendRequest).not.toHaveBeenCalled()
  })
})

describe('createMobilePr', () => {
  type Draft = Parameters<typeof createMobilePr>[2]
  const create = (client: Parameters<typeof createMobilePr>[0], overrides: Partial<Draft> = {}) =>
    createMobilePr(client, WORKTREE, {
      provider: 'github',
      base: 'main',
      title: 'T',
      body: '',
      draft: false,
      ...overrides
    })
  const created = () => rpcOk({ ok: true, number: 42, url: PR_URL })
  const linked = () => rpcOk({ worktree: { linkedPR: 42 } })
  const pushed = () => rpcOk({ success: true })
  const alreadyExists = (existingReview: { number?: number; url: string }) =>
    rpcOk({ ok: false, code: 'already_exists', error: 'Already open', existingReview })
  const linkParams = { worktree: 'id:repo-1::/tmp/wt', baseRef: 'main', linkedPR: 42 }
  const IMAGE_BODY = '![Pasted image](data:image/png;base64,iVBORw0KGgo=)'

  it.each([
    ['returns the url on success', 'main'],
    ['persists the same trimmed base ref used for creation', ' main ']
  ])('%s', async (_name, base) => {
    const client = rpcTestClient([created(), linked()])
    await expect(create(client, { base })).resolves.toEqual({ ok: true, number: 42, url: PR_URL })
    expect(client.sendRequest.mock.calls[0][0]).toBe('hostedReview.create')
    expect(client.sendRequest.mock.calls[0][1]).toMatchObject({ base: 'main' })
    expect(client.sendRequest.mock.calls[1].slice(0, 2)).toEqual(['worktree.set', linkParams])
  })

  it.each<[string, Partial<Draft>, string]>([
    [
      'refuses to push or create an ambiguous base on an older host',
      { base: 'origin/main' },
      'newer Quirky server'
    ],
    [
      'refuses to push an image draft when the host would publish without attachments',
      { title: 'Screenshot', body: IMAGE_BODY },
      'draft was not published'
    ]
  ])('%s', async (_name, draft, error) => {
    const client = rpcTestClient([rpcOk({ capabilities: [] })])
    await expect(create(client, { ...draft, pushBeforeCreate: true })).resolves.toMatchObject({
      ok: false,
      error: expect.stringContaining(error)
    })
    expect(sentMethods(client)).toEqual(['status.get'])
  })

  it('publishes the intact image draft once on a capable host', async () => {
    const client = rpcTestClient([
      rpcOk({ capabilities: [GITHUB_DRAFT_IMAGES_RUNTIME_CAPABILITY] }),
      created(),
      linked()
    ])
    await expect(create(client, { title: 'Screenshot', body: IMAGE_BODY })).resolves.toMatchObject({
      ok: true,
      number: 42
    })
    expect(client.sendRequest.mock.calls[1].slice(0, 2)).toMatchObject([
      'hostedReview.create',
      { body: IMAGE_BODY }
    ])
  })

  it('submits and links the exact base on a capable host', async () => {
    const client = rpcTestClient([
      rpcOk({ capabilities: ['hostedReview.exactBase.v1'] }),
      created(),
      linked()
    ])
    await expect(create(client, { base: 'origin/main' })).resolves.toMatchObject({
      ok: true,
      number: 42
    })
    expect(client.sendRequest.mock.calls.slice(1).map((call) => call.slice(0, 2))).toMatchObject([
      ['hostedReview.create', { base: 'refs/heads/origin/main' }],
      ['worktree.set', { baseRef: 'refs/heads/origin/main' }]
    ])
  })

  it('links created merge requests through the provider-specific worktree field', async () => {
    const url = 'https://gitlab.com/o/r/-/merge_requests/7'
    const client = rpcTestClient([
      rpcOk({ ok: true, number: 7, url }),
      rpcOk({ worktree: { linkedGitLabMR: 7 } })
    ])
    await expect(create(client, { provider: 'gitlab' })).resolves.toEqual({
      ok: true,
      number: 7,
      url
    })
    expect(client.sendRequest.mock.calls[1].slice(0, 2)).toEqual([
      'worktree.set',
      { worktree: 'id:repo-1::/tmp/wt', baseRef: 'main', linkedGitLabMR: 7 }
    ])
  })

  it('keeps the created url when the metadata link refresh fails', async () => {
    const client = rpcTestClient([created(), rpcFail('metadata failed')])
    await expect(create(client)).resolves.toEqual({
      ok: true,
      number: 42,
      url: PR_URL,
      linkError: 'metadata failed'
    })
  })

  it('pushes before create when eligibility requires it', async () => {
    const client = rpcTestClient([pushed(), created(), linked()])
    await expect(create(client, { pushBeforeCreate: true })).resolves.toEqual({
      ok: true,
      number: 42,
      url: PR_URL
    })
    expect(sentMethods(client)).toEqual(['git.push', 'hostedReview.create', 'worktree.set'])
    expect(client.sendRequest.mock.calls[0][1]).toEqual({ worktree: 'id:repo-1::/tmp/wt' })
  })

  it('stops before create when the required push fails', async () => {
    const client = rpcTestClient([rpcFail('rejected')])
    await expect(create(client, { pushBeforeCreate: true })).resolves.toEqual({
      ok: false,
      error: 'Push failed. Resolve the push error, then try again.'
    })
    expect(sentMethods(client)).toEqual(['git.push'])
  })

  it('returns existing reviews as linkable success outcomes', async () => {
    const client = rpcTestClient([alreadyExists({ number: 42, url: PR_URL }), linked()])
    await expect(create(client)).resolves.toEqual({
      ok: true,
      existing: true,
      number: 42,
      url: PR_URL
    })
    expect(client.sendRequest.mock.calls[1].slice(0, 2)).toEqual(['worktree.set', linkParams])
  })

  it('returns existing review urls even when no number is available', async () => {
    const client = rpcTestClient([alreadyExists({ url: PR_URL })])
    await expect(create(client)).resolves.toEqual({ ok: true, existing: true, url: PR_URL })
    expect(client.sendRequest).toHaveBeenCalledTimes(1)
  })

  it('formats create failures after a successful required push like desktop', async () => {
    const client = rpcTestClient([
      pushed(),
      rpcOk({ ok: false, code: 'validation', error: 'Create PR failed: bad base' })
    ])
    await expect(create(client, { pushBeforeCreate: true })).resolves.toEqual({
      ok: false,
      error: 'Push succeeded, but PR creation failed: bad base'
    })
  })

  it.each([
    [
      'maps a host failure result to { ok:false }',
      () => rpcOk({ ok: false, code: 'validation', error: 'Push first' }),
      'Push first'
    ],
    [
      'maps an RPC transport failure to { ok:false }',
      () => rpcFail('disconnected'),
      'disconnected'
    ],
    [
      'normalizes a thrown sendRequest into { ok:false }',
      (): RpcResponse => {
        throw new Error('socket hung up')
      },
      'socket hung up'
    ]
  ])('%s', async (_name, answer, error) => {
    await expect(create(rpcTestClient(answer))).resolves.toEqual({ ok: false, error })
  })
})
