import type {
  BrowserTabAnnotationsResult,
  BrowserTabCurrentResult,
  BrowserTabListResult,
  BrowserTabShowResult,
  BrowserTabSwitchResult,
  RuntimeStatus
} from '../../shared/runtime-types'
import type { CommandHandler } from '../dispatch'
import { formatTabAnnotations, formatTabList, formatTabShow, printResult } from '../format'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalStringFlag,
  getPresentStringFlag,
  getRequiredStringFlag
} from '../flags'
import {
  RuntimeClientError,
  RuntimeRpcFailureError,
  type RuntimeRpcSuccess
} from '../runtime-client'
import { escapeTerminalControlCharacters } from '../../shared/terminal-control-character-escape'
import { isBrowserTabSplitDirection } from '../../shared/browser-tab-split-direction'
import { BROWSER_HEADLESS_RUNTIME_CAPABILITY } from '../../shared/browser-runtime-capabilities'
import { getBrowserWorktreeSelector } from '../selectors'
import { getBrowserCommandTarget } from './browser-command-target'
import { withNonBrowserTabTypes } from './tab-all-types'

const BROWSER_ONLY_TAB_HANDLERS: Record<string, CommandHandler> = {
  'open-url': async ({ flags, client, cwd, json }) => {
    const url = getRequiredStringFlag(flags, 'url')
    let result: RuntimeRpcSuccess<{ browserPageId: string }>
    try {
      const worktree = await getBrowserWorktreeSelector(flags, cwd, client)
      const fromTabId = process.env.QUIRKY_TAB_ID
      result = await client.call<{ browserPageId: string }>(
        'browser.openUrl',
        { url, worktree, ...(fromTabId ? { fromTabId } : {}) },
        { timeoutMs: 60_000 }
      )
    } catch (error) {
      const line = `\nOpen it in a browser yourself: ${escapeTerminalControlCharacters(url, true)}`
      if (!(error instanceof Error)) {
        throw new RuntimeClientError('runtime_error', `${String(error)}${line}`)
      }
      error.message += line
      if (error instanceof RuntimeRpcFailureError) {
        error.response.error.message = error.message
      }
      throw error
    }
    printResult(result, json, (v) => `Opened URL in tab ${v.browserPageId}`)
  },
  'tab list': async ({ flags, client, cwd, json }) => {
    const worktree = await getBrowserWorktreeSelector(flags, cwd, client)
    const result = await client.call<BrowserTabListResult>('browser.tabList', { worktree })
    printResult(result, json, (value) =>
      formatTabList(value, {
        showProfile: flags.has('show-profile'),
        // without a selector the runtime lists every worktree
        scopedToWorktree: worktree !== undefined
      })
    )
  },
  'tab show': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserTabShowResult>('browser.tabShow', target)
    printResult(result, json, formatTabShow)
  },
  'tab annotations': async ({ flags, client, cwd, json }) => {
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<BrowserTabAnnotationsResult>('browser.tabAnnotations', target)
    printResult(result, json, formatTabAnnotations)
  },
  'tab current': async ({ flags, client, cwd, json }) => {
    const worktree = await getBrowserWorktreeSelector(flags, cwd, client)
    const result = await client.call<BrowserTabCurrentResult>('browser.tabCurrent', { worktree })
    printResult(result, json, formatTabShow)
  },
  'tab switch': async ({ flags, client, cwd, json }) => {
    const index = getOptionalNonNegativeIntegerFlag(flags, 'index')
    const page = getOptionalStringFlag(flags, 'page')
    if (index === undefined && !page) {
      throw new RuntimeClientError('invalid_argument', 'Missing required --index or --page')
    }
    // Why: a stable browser page id is globally unique across Quirky, so page-
    // targeted tab switches should match the rest of the --page command model:
    // global by default, with --worktree only acting as explicit validation.
    const target = await getBrowserCommandTarget(flags, cwd, client)
    // Why: --focus is an opt-in side effect. The renderer's handler is
    // worktree-scoped: it surfaces the browser pane only when the user is
    // already on the targeted worktree, otherwise it pre-stages silently.
    // Spread conditionally so the RPC payload stays shape-identical to the
    // pre-flag form when --focus is absent.
    const result = await client.call<BrowserTabSwitchResult>('browser.tabSwitch', {
      index,
      page,
      ...(flags.has('focus') ? { focus: true } : {}),
      ...target
    })
    printResult(result, json, (v) => `Switched to tab ${v.switched} (${v.browserPageId})`)
  },
  'tab create': async ({ flags, client, cwd, json }) => {
    const url = getOptionalStringFlag(flags, 'url')
    const profileId = getOptionalStringFlag(flags, 'profile')
    const headless = flags.has('headless')
    const focus = flags.has('focus')
    if (headless && focus) {
      throw new RuntimeClientError('invalid_argument', '--headless and --focus cannot be combined')
    }
    const split = getPresentStringFlag(flags, 'split')
    if (headless && split !== undefined) {
      throw new RuntimeClientError('invalid_argument', '--headless and --split cannot be combined')
    }
    if (split !== undefined && !isBrowserTabSplitDirection(split)) {
      throw new RuntimeClientError('invalid_argument', '--split must be right, left, down, or up')
    }
    if (headless) {
      const { result } = await client.call<RuntimeStatus>('status.get')
      if (!result.capabilities?.includes(BROWSER_HEADLESS_RUNTIME_CAPABILITY)) {
        throw new RuntimeClientError(
          'browser_unavailable',
          'This Quirky host does not have a headless browser.'
        )
      }
    }
    const worktree = await getBrowserWorktreeSelector(flags, cwd, client)
    // Why the caller's tab: the split should sit beside the terminal that ran the command, not
    // wherever the user last clicked. Spread conditionally so a plain create keeps its old payload.
    const callerTabId = process.env.QUIRKY_TAB_ID
    const result = await client.call<{ browserPageId: string }>(
      'browser.tabCreate',
      {
        url,
        worktree,
        profileId,
        ...(split ? { split, ...(callerTabId ? { splitFromTabId: callerTabId } : {}) } : {}),
        ...(headless ? { placement: { kind: 'server' } } : {}),
        // A CLI has no screen, so a paired caller's default 'caller' audience would show it nowhere.
        ...(focus ? { activate: true, navigation: 'all' } : {})
      },
      { timeoutMs: 60_000 }
    )
    printResult(result, json, (v) => `Created tab ${v.browserPageId}`)
  },
  'tab close': async ({ flags, client, cwd, json }) => {
    const index = getOptionalNonNegativeIntegerFlag(flags, 'index')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<{ closed: boolean }>('browser.tabClose', {
      index,
      ...target
    })
    printResult(result, json, () => 'Tab closed')
  },
  exec: async ({ flags, client, cwd, json }) => {
    const command = getRequiredStringFlag(flags, 'command')
    const target = await getBrowserCommandTarget(flags, cwd, client)
    const result = await client.call<unknown>('browser.exec', {
      command,
      ...(client.isRemote ? {} : { cwd }),
      ...target
    })
    printResult(result, json, (v) => JSON.stringify(v, null, 2))
  }
}

export const BROWSER_TAB_HANDLERS = withNonBrowserTabTypes(BROWSER_ONLY_TAB_HANDLERS)
