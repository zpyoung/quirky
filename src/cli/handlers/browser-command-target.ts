import { BROWSER_EXPECT_URL_RUNTIME_CAPABILITY } from '../../shared/browser-runtime-capabilities'
import type { RuntimeStatus } from '../../shared/runtime-types'
import { readCopiedTabField } from '../copied-tab-reference'
import { getOptionalStringFlag, getPresentStringFlag } from '../flags'
import type { RuntimeClient } from '../runtime-client'
import { RuntimeClientError } from '../runtime/types'
import {
  assertLocalCwdWorktreeSelector,
  getBrowserWorktreeSelector,
  normalizeWorktreeSelectorForCaller,
  resolveCurrentWorktreeSelector
} from '../selectors'

type BrowserCliTarget = {
  worktree?: string
  page?: string
  expectUrl?: string
}

export async function getBrowserCommandTarget(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: RuntimeClient,
  requiredCapability?: string
): Promise<BrowserCliTarget> {
  const expectUrl = await getEnforceableExpectUrl(flags, client, requiredCapability)
  const target = await getBrowserPageTarget(flags, cwd, client)
  return expectUrl === undefined ? target : { ...target, expectUrl }
}

// Older runtimes drop unknown params and would act unguarded, so refuse before sending.
async function getEnforceableExpectUrl(
  flags: Map<string, string | boolean>,
  client: RuntimeClient,
  requiredCapability?: string
): Promise<string | undefined> {
  // An empty value, like an unset shell variable, must fail rather than run unguarded.
  const expectUrl = getPresentStringFlag(flags, 'expect-url')
  if (expectUrl === undefined && requiredCapability === undefined) {
    return undefined
  }
  const status = await client.call<RuntimeStatus>('status.get')
  if (requiredCapability && !status.result.capabilities?.includes(requiredCapability)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Quirky runtime does not support atomic or positioned mouse commands. Update Quirky on it.'
    )
  }
  if (
    expectUrl !== undefined &&
    !status.result.capabilities?.includes(BROWSER_EXPECT_URL_RUNTIME_CAPABILITY)
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'This Quirky runtime cannot check --expect-url yet. Update Quirky on it or drop the flag.'
    )
  }
  return expectUrl
}

async function getBrowserPageTarget(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: RuntimeClient
): Promise<BrowserCliTarget> {
  const pageFlag = getOptionalStringFlag(flags, 'page')
  const page = pageFlag ? (readCopiedTabField(pageFlag, 'browserPageId') ?? pageFlag) : undefined
  if (!page) {
    return { worktree: await getBrowserWorktreeSelector(flags, cwd, client) }
  }

  const explicitWorktree = getOptionalStringFlag(flags, 'worktree')
  if (!explicitWorktree || explicitWorktree === 'all') {
    return { page }
  }
  if (explicitWorktree === 'active' || explicitWorktree === 'current') {
    assertLocalCwdWorktreeSelector(explicitWorktree, client)
    return { page, worktree: await resolveCurrentWorktreeSelector(cwd, client) }
  }
  return {
    page,
    worktree: await normalizeWorktreeSelectorForCaller(explicitWorktree, cwd, client)
  }
}
