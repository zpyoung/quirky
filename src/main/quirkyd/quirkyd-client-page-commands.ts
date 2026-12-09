/**
 * The browser commands quirkyd answers itself. Pages a paired desktop hosts for it live in this
 * runtime's lease and page registries, so opening one never needs a browser engine here. Tab
 * commands see one logical list: the engine's tabs (if any), then the desktop-hosted pages.
 */
import { BrowserError } from '../browser/browser-error'
import type { RuntimeBrowserCommands } from '../runtime/browser/browser-commands'
import type { RuntimeBrowserCommandHost } from '../runtime/browser/browser-command-contracts'
import type {
  BrowserTabListResult,
  BrowserTabShowResult,
  BrowserTabSwitchResult
} from '../../shared/runtime-types'
import { browserUnavailableError } from '../runtime/runtime-browser-commands-factory'
import { normalizeBrowserNavigationUrl } from '../../shared/browser-url'
import { browserTabCreateClientPageStartsActive } from '../runtime/browser-tab-create-publication'
import {
  closeBrowserPageWithoutEngine,
  resolveClientPageToClose,
  retireRuntimeBrowserClientPage
} from '../runtime/browser/browser-client-page-close'
import {
  BROWSER_HOST_UNAVAILABLE_MESSAGE,
  createBrowserClientPage,
  createBrowserPageOnPairedHost,
  DEFAULT_BROWSER_PROFILE_ID,
  hasPairedPageHost,
  openBrowserUrlOnClient
} from '../runtime/browser/browser-client-page-opening'
import { hiddenEngineTabRefusal, unplacedAgentTabError } from './quirkyd-hidden-engine-refusal'
import {
  BrowserClientPageQueries,
  yieldClientPageSelection,
  type BrowserEngineTabs
} from '../runtime/browser/browser-client-page-queries'
import {
  findListedBrowserTab,
  readBrowserTabAnnotations
} from '../runtime/browser/browser-tab-annotations'

/** Sends a call to the engine; `name` defaults to the member the proxy was asked for. */
type Forward = (args: unknown[], name?: string) => unknown

const LOGICAL_TAB_QUERIES = [
  'browserTabList',
  'browserTabCurrent',
  'browserTabShow',
  'browserTabSwitch'
] as const

/** The member quirkyd answers for `name`, or undefined to send it to the engine. */
export function quirkydClientPageCommand(
  host: RuntimeBrowserCommandHost,
  name: string,
  forward: Forward,
  engineAvailable: () => boolean
): ((...args: never[]) => unknown) | undefined {
  const logicalTabs = (): BrowserClientPageQueries =>
    new BrowserClientPageQueries(
      host,
      quirkydProfileLabel,
      engineAvailable() ? engineTabs(forward) : null
    )
  if (name === 'browserOpenUrlOnClient') {
    return (...[params, options]: Parameters<RuntimeBrowserCommands['browserOpenUrlOnClient']>) =>
      openBrowserUrlOnClient(host, params, {
        signal: options?.signal,
        fallback: engineAvailable()
          ? async () => {
              const result = await forward(
                [
                  {
                    url: params.url,
                    worktree: params.worktree,
                    placement: { kind: 'server' },
                    activate: false
                  }
                ],
                'browserTabCreate'
              )
              if (
                !result ||
                typeof result !== 'object' ||
                !('browserPageId' in result) ||
                typeof result.browserPageId !== 'string'
              ) {
                throw new BrowserError(
                  'browser_error',
                  'The browser engine returned an unreadable tab result.'
                )
              }
              return { browserPageId: result.browserPageId }
            }
          : undefined
      })
  }
  if (name === 'browserTabCreate') {
    return (...args: Parameters<RuntimeBrowserCommands['browserTabCreate']>) =>
      createTab(host, args, forward, engineAvailable)
  }
  if (name === 'browserTabClose') {
    return async (...args: Parameters<RuntimeBrowserCommands['browserTabClose']>) => {
      const params = args[0] ?? {}
      // Why the logical list: an index or the current tab may name a desktop-hosted page.
      const page = await resolveClientPageToClose(host, logicalTabs(), params)
      if (page) {
        return retireRuntimeBrowserClientPage(host, page)
      }
      return engineAvailable()
        ? forward(args)
        : closeBrowserPageWithoutEngine(host, params, browserUnavailableError)
    }
  }
  if (
    name === 'browserTabSetProfile' ||
    name === 'browserTabProfileShow' ||
    name === 'browserTabProfileClone'
  ) {
    return async (params: { page?: string; worktree?: string; profileId?: string }) => {
      const { page, worktree, profileId } = params
      const pages = host.getRuntimeBrowserPageRegistry()
      const workspaceId = worktree ? (await host.resolveBrowserWorkspace(worktree)).id : undefined
      const target = page
        ? pages.getPage(page)
        : workspaceId
          ? pages.listPages(workspaceId).find((candidate) => candidate.active)
          : undefined
      if (!target) {
        return forward([params])
      }
      if (workspaceId && target.workspaceId !== workspaceId) {
        throw new BrowserError(
          'browser_tab_not_found',
          `Browser page ${target.browserPageId} was not found in this worktree.`
        )
      }
      if (name === 'browserTabProfileShow') {
        const profile = quirkydProfileLabel(target.browserProfileId)
        return {
          browserPageId: target.browserPageId,
          worktreeId: target.workspaceId,
          profileId: profile.id,
          profileLabel: profile.label
        }
      }
      const profile = quirkydProfileLabel(quirkydBrowserProfileId(profileId))
      if (name === 'browserTabProfileClone') {
        const url = normalizeBrowserNavigationUrl(target.url)
        if (url?.startsWith('file:')) {
          throw new BrowserError(
            'invalid_argument',
            'A paired desktop cannot clone a local file tab.'
          )
        }
        const pairedDeviceId =
          target.pairedDeviceId ??
          host.getBrowserHostLeaseRegistry().select(target.placement.browserHostClientId)
            .pairedDeviceId
        const workspace = await host.resolveBrowserWorkspace(`id:${target.workspaceId}`)
        const created = await createBrowserClientPage(
          host,
          {
            url: target.url,
            activate: false,
            placement: { kind: 'client', browserHostClientId: target.placement.browserHostClientId }
          },
          {
            worktree: workspace,
            browserProfileId: profile.id,
            caller: { pairedDeviceId, clientKind: 'runtime' }
          }
        )
        return {
          ...created,
          sourceBrowserPageId: target.browserPageId,
          profileId: profile.id,
          profileLabel: profile.label
        }
      }
      return {
        browserPageId: target.browserPageId,
        profileId: profile.id,
        profileLabel: profile.label
      }
    }
  }
  if (name === 'browserTabAnnotations') {
    return async (...args: Parameters<RuntimeBrowserCommands['browserTabAnnotations']>) => {
      const { page, worktree } = args[0] ?? {}
      // The engine's active flags are global, so a worktree's current tab needs its own query.
      const tab = page
        ? findListedBrowserTab((await logicalTabs().browserTabList({ worktree })).tabs, page)
        : (await logicalTabs().browserTabCurrent({ worktree })).tab
      return readBrowserTabAnnotations(host, tab)
    }
  }
  const query = LOGICAL_TAB_QUERIES.find((candidate) => candidate === name)
  if (query) {
    return (...args: unknown[]) => {
      const hasClientPages = host.getRuntimeBrowserPageRegistry().listPages().length > 0
      // Why: with nothing desktop-hosted, the engine's answer (or its refusal) is the whole answer.
      if (!hasClientPages && (engineAvailable() || !hasPairedPageHost(host))) {
        return forward(args)
      }
      return callTabQuery(logicalTabs(), query, args)
    }
  }
  return undefined
}

function createTab(
  host: RuntimeBrowserCommandHost,
  [params, caller]: Parameters<RuntimeBrowserCommands['browserTabCreate']>,
  forward: Forward,
  engineAvailable: () => boolean
): unknown {
  if (params?.placement?.kind === 'client') {
    const placement = params.placement
    return (async () => {
      const worktree = params.worktree
        ? await host.resolveBrowserWorkspace(params.worktree)
        : undefined
      return createBrowserClientPage(
        host,
        { ...params, placement },
        { worktree, browserProfileId: quirkydBrowserProfileId(params.profileId), caller }
      )
    })()
  }
  const hasEngine = engineAvailable()
  if (!params?.placement && !caller?.pairedDeviceId) {
    const invalid = unplacedAgentTabError(params ?? {}, hasEngine)
    if (invalid) {
      return Promise.reject(invalid)
    }
    if (hasEngine && params?.profileId && params.profileId !== DEFAULT_BROWSER_PROFILE_ID) {
      return Promise.reject(
        new BrowserError(
          'invalid_argument',
          `Browser profile ${params.profileId} is only available in this host’s own browser. Rerun tab create with --headless.`
        )
      )
    }
    return createBrowserPageOnPairedHost(
      host,
      params ?? {},
      quirkydBrowserProfileId(params?.profileId)
    ).catch((error: unknown) => {
      if (
        error instanceof BrowserError &&
        error.code === 'browser_host_unavailable' &&
        error.message === BROWSER_HOST_UNAVAILABLE_MESSAGE
      ) {
        throw hiddenEngineTabRefusal(hasEngine)
      }
      throw error
    })
  }
  if (
    !hasEngine ||
    !browserTabCreateClientPageStartsActive(params?.activate) ||
    host.getRuntimeBrowserPageRegistry().listPages().length === 0
  ) {
    return forward([params, caller])
  }
  return (async () => {
    const created = await forward([params, caller])
    await yieldClientPageSelection(host, params?.worktree)
    return created
  })()
}

/** The engine's own tabs, read back through the proxy's forward. */
function engineTabs(forward: Forward): BrowserEngineTabs {
  return {
    list: async (params) =>
      requireTabResult(await forward([params], 'browserTabList'), isTabListResult),
    current: async (params) =>
      requireTabResult(await forward([params], 'browserTabCurrent'), isTabShowResult),
    switchTo: async (params) =>
      requireTabResult(await forward([params], 'browserTabSwitch'), isTabSwitchResult)
  }
}

function requireTabResult<T>(value: unknown, guard: (candidate: unknown) => candidate is T): T {
  if (!guard(value)) {
    throw new BrowserError('browser_error', 'The browser engine returned an unreadable tab result.')
  }
  return value
}

function isTabListResult(value: unknown): value is BrowserTabListResult {
  return (
    isRecord(value) &&
    Array.isArray(value.tabs) &&
    value.tabs.every(
      (tab: unknown) =>
        isRecord(tab) && typeof tab.browserPageId === 'string' && typeof tab.active === 'boolean'
    )
  )
}

function isTabShowResult(value: unknown): value is BrowserTabShowResult {
  return isRecord(value) && isRecord(value.tab) && typeof value.tab.browserPageId === 'string'
}

function isTabSwitchResult(value: unknown): value is BrowserTabSwitchResult {
  return isRecord(value) && typeof value.browserPageId === 'string'
}

function callTabQuery(
  queries: BrowserClientPageQueries,
  name: (typeof LOGICAL_TAB_QUERIES)[number],
  args: unknown[]
): unknown {
  const params: Record<string, unknown> = isRecord(args[0]) ? args[0] : {}
  const worktree = typeof params.worktree === 'string' ? params.worktree : undefined
  const page = typeof params.page === 'string' ? params.page : undefined
  switch (name) {
    case 'browserTabList':
      return queries.browserTabList({ worktree })
    case 'browserTabCurrent':
      return queries.browserTabCurrent({ worktree })
    case 'browserTabShow':
      if (!page) {
        throw new BrowserError('invalid_argument', 'Missing required --page')
      }
      return queries.browserTabShow({ page, worktree })
    case 'browserTabSwitch':
      return queries.browserTabSwitch({
        worktree,
        page,
        index: typeof params.index === 'number' ? params.index : undefined,
        focus: typeof params.focus === 'boolean' ? params.focus : undefined
      })
  }
}

// Why only the default: quirkyd has no profile registry to describe any other to a desktop.
function quirkydBrowserProfileId(profileId: string | undefined): string {
  if (profileId !== undefined && profileId !== DEFAULT_BROWSER_PROFILE_ID) {
    throw new BrowserError(
      'invalid_argument',
      `Browser profile ${profileId} was not found. Pages this server shows on a paired desktop use the Default profile.`
    )
  }
  return DEFAULT_BROWSER_PROFILE_ID
}

function quirkydProfileLabel(browserProfileId: string): { id: string; label: string } {
  return {
    id: browserProfileId,
    label: browserProfileId === DEFAULT_BROWSER_PROFILE_ID ? 'Default' : browserProfileId
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}
