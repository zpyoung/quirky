import { z } from 'zod'
import type { RuntimeBrowserCommandHost } from '../runtime/browser/browser-command-contracts'
import type { RuntimeBrowserCommands } from '../runtime/browser/browser-commands'
import { BrowserError } from '../browser/browser-error'
import { assertUploadFilesExist } from '../browser/browser-upload-files'
import {
  ExternalChromiumBrowserSession,
  agentBrowserEvalCommand,
  type ExternalChromiumLaunch
} from './external-chromium-browser-session'
import { normalizeBrowserNavigationUrl } from '../../shared/browser-url'
import {
  externalChromiumCommandArguments,
  externalChromiumWaitCommand,
  normalizeExternalChromiumCommandResult
} from './external-chromium-command-arguments'
import type { ExternalChromiumPageRecord as PageRecord } from './external-chromium-tab-projection'
import { ExternalChromiumTabRegistry } from './external-chromium-tab-registry'
import { withExternalChromiumPageCdp } from './external-chromium-page-cdp'
import { deleteBrowserCookiesByName } from '../browser/browser-cookie-delete-by-name'
import { captureExternalChromiumSnapshot } from './external-chromium-snapshot-fallback'
import { ExternalChromiumSnapshotDiff } from './external-chromium-snapshot-diff'
import { updatePointerFromPassthroughExec } from './external-chromium-mouse-input'
import { createCdpPointerState } from '../browser/cdp-pointer-input'
import { runExternalChromiumPageInput } from './external-chromium-page-input'
import { resolvePassthroughFrameScopeEffect } from '../browser/agent-browser-passthrough-frame-scope'
import { maskExternalChromiumExecSnapshotResult } from './external-chromium-password-mask'
import { ExpectedPageUrlGuard } from '../browser/browser-expected-page-url'

const AgentBrowserCurrentUrl = z.object({ url: z.string() })
const ELEMENT_PARAMS = ['element', 'selector', 'from', 'to'] as const

export class ExternalChromiumBrowserProcess {
  private readonly session: ExternalChromiumBrowserSession
  private readonly tabs: ExternalChromiumTabRegistry
  private readonly pointer = createCdpPointerState()
  private readonly snapshotDiff = new ExternalChromiumSnapshotDiff()
  private childFrameScopedPage: string | null = null
  private snapshotNeedsFullTree = false
  private queue: Promise<void> = Promise.resolve()
  private available = false

  constructor(agentBrowserPath: string, launch: ExternalChromiumLaunch, statePath: string) {
    this.session = new ExternalChromiumBrowserSession(agentBrowserPath, launch, statePath)
    this.tabs = new ExternalChromiumTabRegistry(this.session)
  }

  async start(signal?: AbortSignal): Promise<void> {
    const activeTabId = await this.session.start(signal)
    signal?.throwIfAborted()
    this.tabs.initialize(activeTabId)
    this.available = true
  }

  createCommands(host: RuntimeBrowserCommandHost): RuntimeBrowserCommands {
    return new Proxy({} as RuntimeBrowserCommands, {
      // Why: startup checks membership before invoking dynamically resolved commands.
      has: (_target, property) => typeof property === 'string' && property !== 'then',
      get: (_target, property) => {
        if (property === 'then') {
          return undefined
        }
        if (typeof property !== 'string') {
          return undefined
        }
        return (...args: unknown[]) => this.enqueue(() => this.invoke(host, property, args))
      }
    })
  }
  isAvailable(): boolean {
    return this.available
  }

  async stop(): Promise<void> {
    this.available = false
    await this.enqueue(async () => {
      await this.session.stop()
      this.tabs.clear()
      this.snapshotDiff.clear()
    })
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation)
    this.queue = result.then(
      () => undefined,
      () => undefined
    )
    return result
  }

  private async invoke(
    host: RuntimeBrowserCommandHost,
    method: string,
    args: unknown[]
  ): Promise<unknown> {
    const params = (args[0] ?? {}) as Record<string, unknown>
    if (method === 'browserTabCreate') {
      return this.tabs.createTab(host, params)
    }
    if (method === 'browserTabList') {
      return this.tabs.listTabs(host, params)
    }
    if (method === 'browserTabShow') {
      return { tab: await this.tabs.describeTab(host, params) }
    }
    if (method === 'browserTabCurrent') {
      return { tab: await this.tabs.currentTab(host, params) }
    }
    if (method === 'browserTabSwitch') {
      return this.tabs.switchTab(host, params)
    }
    if (method === 'browserTabClose') {
      return this.tabs.closeTab(host, params)
    }
    if (method === 'browserTabSetProfile' && params.profileId === 'default') {
      const tab = await this.tabs.describeTab(host, params)
      return { browserPageId: tab.browserPageId, profileId: 'default', profileLabel: 'Default' }
    }
    if (
      method.startsWith('browserProfile') ||
      method === 'browserTabSetProfile' ||
      method === 'browserTabProfileClone'
    ) {
      throw new BrowserError(
        'browser_profile_unavailable',
        'Browser profile import and switching require the desktop Electron provider.'
      )
    }
    if (method === 'browserTabProfileShow') {
      const tab = await this.tabs.describeTab(host, params)
      return {
        browserPageId: tab.browserPageId,
        worktreeId: tab.worktreeId,
        profileId: 'default',
        profileLabel: 'Default'
      }
    }
    if (method === 'browserScreencast') {
      throw new BrowserError(
        'browser_screencast_unavailable',
        'This browser provider does not offer screencast.'
      )
    }
    if (method === 'browserProceedCertificate') {
      throw new BrowserError(
        'browser_certificate_trust_unavailable',
        'This browser provider cannot override certificate failures.'
      )
    }

    const page = await this.tabs.resolveTargetPage(host, params)
    if (await this.session.selectPage(page.agentPageId)) {
      this.childFrameScopedPage = null
    }
    if (
      method !== 'browserExec' &&
      ELEMENT_PARAMS.some((key) => {
        const value = params[key]
        return typeof value === 'string' && value.startsWith('-')
      })
    ) {
      throw new BrowserError('invalid_argument', 'Element selector cannot start with "-".')
    }
    if (typeof params.expectUrl !== 'string') {
      return this.runOnPage(this.session, page, method, params)
    }
    const guard = new ExpectedPageUrlGuard(params.expectUrl, page.publicPageId)
    const verify = async (): Promise<void> => {
      const { url } = AgentBrowserCurrentUrl.parse(
        method === 'browserDialogAccept' || method === 'browserDialogDismiss'
          ? await this.tabs.describePage(page)
          : await this.session.run(['get', 'url'])
      )
      guard.verifyStep([url])
    }
    return guard.withReceipt(
      await this.runOnPage(
        {
          run: async (...args) => {
            await verify()
            return this.session.run(...args)
          },
          runSteps: async (...args) => {
            await verify()
            return this.session.runSteps(...args)
          }
        },
        page,
        method,
        params,
        verify
      )
    )
  }

  private async runOnPage(
    session: Pick<ExternalChromiumBrowserSession, 'run' | 'runSteps'>,
    page: PageRecord,
    method: string,
    params: Record<string, unknown>,
    verifyExpectedUrl?: () => Promise<void>
  ): Promise<unknown> {
    if (method === 'browserSnapshot') {
      try {
        const result = await captureExternalChromiumSnapshot({
          session: this.session,
          page,
          params,
          forceFullTree: this.snapshotNeedsFullTree,
          describePageFromTabs: (tabs) => this.tabs.describePageFromTabs(page, tabs),
          skipDomFallback: this.childFrameScopedPage === page.agentPageId
        })
        if (params.delta || params.full) {
          this.snapshotNeedsFullTree = false
        }
        return result
      } catch (error) {
        this.snapshotNeedsFullTree = true
        throw error
      }
    }
    if (method === 'browserScreenshot') {
      return this.session.screenshot(params, false)
    }
    if (method === 'browserFullScreenshot') {
      return this.session.screenshot(params, true)
    }
    if (method === 'browserPdf') {
      return this.session.pdf()
    }
    if (method === 'browserGoto') {
      const url = normalizeBrowserNavigationUrl(String(params.url ?? ''))
      if (!url) {
        throw new BrowserError(
          'invalid_argument',
          `Unsupported browser URL: ${String(params.url ?? '')}`
        )
      }
      const result = await session.run(['open', url])
      this.childFrameScopedPage = null
      return result
    }
    if (method === 'browserEval') {
      return session.run(agentBrowserEvalCommand(String(params.expression ?? '')))
    }
    if (method === 'browserWait') {
      const { args, processTimeoutMs } = externalChromiumWaitCommand(params)
      await this.session.run(args, { timeoutMs: processTimeoutMs })
      return { waited: true }
    }
    if (method === 'browserSelectAll') {
      await session.run(['focus', String(params.element ?? '')])
      await session.run(['press', 'Meta+a'])
      return { selected: String(params.element ?? '') }
    }
    if (method === 'browserCookieDelete') {
      return withExternalChromiumPageCdp(session, this.session, page.agentPageId, (send, tab) =>
        deleteBrowserCookiesByName(send, String(params.name ?? ''), {
          domain: typeof params.domain === 'string' ? params.domain : undefined,
          url: typeof params.url === 'string' ? params.url : undefined,
          pageUrl: tab.url
        })
      )
    }
    if (method === 'browserReload' && params.ignoreCache === true) {
      throw new BrowserError(
        'browser_command_unavailable',
        'This browser provider cannot reload without the cache.'
      )
    }
    if (method === 'browserBack' || method === 'browserForward' || method === 'browserReload') {
      await session.run([method.slice('browser'.length).toLowerCase()])
      const tab = await this.tabs.describePage(page)
      return { url: tab.url, title: tab.title }
    }

    const input = await runExternalChromiumPageInput(session, method, params, {
      withPageCdp: (run) =>
        withExternalChromiumPageCdp(session, this.session, page.agentPageId, (send) => run(send)),
      verifyExpectedUrl,
      pointer: this.pointer,
      childFrameScoped: this.childFrameScopedPage === page.agentPageId
    })
    if (input !== null) {
      return input
    }
    if (method === 'browserUpload') {
      const files: unknown[] = Array.isArray(params.files) ? params.files : []
      await assertUploadFilesExist(files.map(String))
    }
    const command = externalChromiumCommandArguments(method, params)
    if (!command) {
      throw new BrowserError(
        'browser_command_unavailable',
        `${method} is not supported by this browser provider.`
      )
    }
    if (method === 'browserExec') {
      if (!verifyExpectedUrl && this.childFrameScopedPage !== page.agentPageId) {
        const comparison = await this.snapshotDiff.exec(this.session, page, command)
        if (comparison !== null) {
          return comparison
        }
      }
      let raw: unknown
      let failed = true
      try {
        raw = await session.run(command, { cliArgv: true })
        failed = false
        updatePointerFromPassthroughExec(this.pointer, command, raw)
        return await maskExternalChromiumExecSnapshotResult(this.session, raw)
      } finally {
        const effect = resolvePassthroughFrameScopeEffect(command, raw, failed)
        if (effect !== 'unchanged') {
          this.childFrameScopedPage = effect === 'child' ? page.agentPageId : null
        }
      }
    }
    const result = await session.run(command)
    return normalizeExternalChromiumCommandResult(method, params, result)
  }
}
