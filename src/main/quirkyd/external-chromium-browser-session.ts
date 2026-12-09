import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { BrowserError } from '../browser/browser-error'
import {
  AGENT_BROWSER_BATCH_ARGS,
  agentBrowserBatchInput,
  agentBrowserBatchStepsInput,
  isAgentBrowserStaleRefError,
  parseAgentBrowserJsonOutput
} from '../browser/agent-browser-batch-command'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../shared/runtime-types'
import { Screenshot } from '../../shared/rpc-contract/browser-observation-params'
import {
  agentBrowserScreenshotArgs,
  readAgentBrowserScreenshot
} from '../browser/agent-browser-screenshot-arguments'
import { runProcess } from '@quirky/process-host'

const COMMAND_TIMEOUT_MS = 90_000
const MAX_OUTPUT_BYTES = 50 * 1024 * 1024
const CLOSE_TIMEOUT_MS = 5_000

export type ExternalChromiumLaunch = {
  executablePath: string
  browserArgs?: readonly string[]
  provider: 'electron' | 'chromium'
}

const AgentBrowserTab = z.object({
  active: z.boolean(),
  tabId: z.string(),
  targetId: z.string().optional(),
  title: z.string(),
  url: z.string()
})
const AgentBrowserTabsResult = z.object({ tabs: z.array(AgentBrowserTab).optional() })
const AgentBrowserEnvelope = z.object({
  success: z.boolean(),
  data: z.unknown().optional(),
  error: z.string().nullable().optional()
})

const AgentBrowserSteps = z.array(
  z.object({
    success: z.boolean(),
    result: z.unknown().optional(),
    error: z.string().nullable().optional()
  })
)
export type AgentBrowserStep = z.infer<typeof AgentBrowserSteps>[number]

export function agentBrowserError(error: string | null | undefined): BrowserError {
  const message = error || 'Unknown browser error.'
  return new BrowserError(classifyAgentBrowserError(message), message)
}

export function parseAgentBrowserTabs(raw: unknown): AgentBrowserTab[] {
  return AgentBrowserTabsResult.parse(raw).tabs ?? []
}

export function agentBrowserEvalCommand(script: string): string[] {
  return ['eval', '-b', Buffer.from(script).toString('base64')]
}

export type AgentBrowserTab = z.infer<typeof AgentBrowserTab>

function classifyAgentBrowserError(message: string): string {
  if (isAgentBrowserStaleRefError(message)) {
    return 'browser_stale_ref'
  }
  if (/evaluation error/i.test(message)) {
    return 'browser_eval_error'
  }
  if (/navigation|net::err/i.test(message)) {
    return 'browser_navigation_failed'
  }
  if (/timed out|timeout/i.test(message)) {
    return 'browser_timeout'
  }
  if (/tab.*not found|unknown tab/i.test(message)) {
    return 'browser_tab_not_found'
  }
  return 'browser_error'
}

// Why no idle timeout: unlike a per-tab helper daemon, this one owns the user's remote Chromium tree,
// so idling it out would close their live browser. agent-browser 0.33+ reads an unset timeout as one
// hour, so only "0" keeps it unbounded. The stable session name plus the `close` in start() is what
// reclaims a killed quirkyd's tree (#16367).
export function externalChromiumAgentBrowserEnvironment(options: {
  inheritedEnv: NodeJS.ProcessEnv
  executablePath: string
  profilePath: string
  sessionName: string
  browserArgs?: readonly string[]
}): NodeJS.ProcessEnv {
  return {
    ...options.inheritedEnv,
    AGENT_BROWSER_IDLE_TIMEOUT_MS:
      options.inheritedEnv.AGENT_BROWSER_IDLE_TIMEOUT_MS?.trim() || '0',
    AGENT_BROWSER_EXECUTABLE_PATH: options.executablePath,
    AGENT_BROWSER_PROFILE: options.profilePath,
    AGENT_BROWSER_SESSION: options.sessionName,
    AGENT_BROWSER_ARGS: options.browserArgs?.join('\n') ?? ''
  }
}

export class ExternalChromiumBrowserSession {
  private readonly profilePath: string
  private readonly sessionName: string

  constructor(
    private readonly agentBrowserPath: string,
    private readonly launch: ExternalChromiumLaunch,
    statePath: string
  ) {
    const identity = createHash('sha256')
      .update(`${statePath}:${launch.provider}`)
      .digest('hex')
      .slice(0, 16)
    this.sessionName = `quirky-quirkyd-${identity}`
    this.profilePath = join(statePath, `browser-${launch.provider}`)
  }

  async start(signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted()
    await mkdir(this.profilePath, { recursive: true })
    signal?.throwIfAborted()
    // Why: the session name is stable across runs, so a daemon an earlier quirkyd left behind is
    // still driving the user's Chromium. Unlike the pane bridge this session never passes --cdp,
    // so nothing binds it to the old process — a surviving one is reusable as-is, and closing it
    // would take the remote user's browser and every tab with it (#16367).
    const reusable = await this.readActiveTabId(signal)
    signal?.throwIfAborted()
    if (reusable) {
      return reusable
    }
    // Nothing answered, so anything under this name is wedged or half-dead; reclaim it.
    await this.stop()
    signal?.throwIfAborted()
    await this.run(['open', 'about:blank'], { signal })
    const opened = await this.readActiveTabId(signal)
    signal?.throwIfAborted()
    if (!opened) {
      throw new BrowserError(
        BROWSER_UNAVAILABLE_ERROR_CODE,
        'The browser launched without an automation target.'
      )
    }
    return opened
  }

  private async readActiveTabId(signal?: AbortSignal): Promise<string | null> {
    try {
      const tabs = await this.readTabs(signal)
      return (tabs.find((tab) => tab.active) ?? tabs[0])?.tabId ?? null
    } catch {
      signal?.throwIfAborted()
      return null
    }
  }

  async stop(): Promise<void> {
    try {
      await this.run(['close'], { timeoutMs: CLOSE_TIMEOUT_MS })
    } catch {
      // Closing an already-dead browser is complete cleanup.
    }
  }

  async selectPage(agentPageId: string): Promise<boolean> {
    if ((await this.readTabs()).some((tab) => tab.tabId === agentPageId && tab.active)) {
      return false
    }
    await this.run(['tab', agentPageId])
    return true
  }

  async readTabs(signal?: AbortSignal): Promise<AgentBrowserTab[]> {
    return parseAgentBrowserTabs(await this.run(['tab'], { signal }))
  }

  async screenshot(params: Record<string, unknown>, full: boolean): Promise<unknown> {
    const options = Screenshot.parse(params)
    const raw = await this.run(
      agentBrowserScreenshotArgs(options, { outputDir: this.profilePath, fullPage: full }),
      { cliArgv: true }
    )
    return readAgentBrowserScreenshot(raw, options.format ?? 'png', (bytes) =>
      bytes.toString('base64')
    )
  }

  async pdf(): Promise<unknown> {
    const outputPath = join(this.profilePath, `capture-${randomUUID()}.pdf`)
    await this.run(['pdf', outputPath])
    const data = (await readFile(outputPath)).toString('base64')
    await rm(outputPath, { force: true }).catch(() => undefined)
    return { data }
  }

  async run(
    command: readonly string[],
    options: {
      timeoutMs?: number
      signal?: AbortSignal
      /** Raw CLI tokens: global options apply, so only for Quirky-authored or passthrough lines. */
      cliArgv?: boolean
    } = {}
  ): Promise<unknown> {
    return this.runCommand(
      options.cliArgv ? [...command, '--json'] : AGENT_BROWSER_BATCH_ARGS,
      options.cliArgv ? undefined : agentBrowserBatchInput(command),
      options
    )
  }

  async runSteps(
    commands: readonly (readonly string[])[],
    { bail = false, timeoutMs }: { bail?: boolean; timeoutMs?: number } = {}
  ): Promise<AgentBrowserStep[]> {
    const result = await this.runCommand(
      bail ? [...AGENT_BROWSER_BATCH_ARGS, '--bail'] : AGENT_BROWSER_BATCH_ARGS,
      agentBrowserBatchStepsInput(commands),
      { cliArgv: true, timeoutMs }
    )
    return AgentBrowserSteps.parse(result)
  }

  private async runCommand(
    commandArgs: readonly string[],
    input: string | undefined,
    options: { timeoutMs?: number; signal?: AbortSignal; cliArgv?: boolean }
  ): Promise<unknown> {
    const { timeoutMs = COMMAND_TIMEOUT_MS, signal } = options
    signal?.throwIfAborted()
    const args = ['--session', this.sessionName, '--profile', this.profilePath]
    if (this.launch.browserArgs?.length) {
      args.push('--args', this.launch.browserArgs.join('\n'))
    }
    args.push(...commandArgs)
    const env = externalChromiumAgentBrowserEnvironment({
      inheritedEnv: process.env,
      executablePath: this.launch.executablePath,
      profilePath: this.profilePath,
      sessionName: this.sessionName,
      browserArgs: this.launch.browserArgs
    })
    const result = await runProcess({
      program: this.agentBrowserPath,
      args,
      input,
      env,
      timeoutMs,
      signal,
      maxOutputBytes: MAX_OUTPUT_BYTES
    })
    signal?.throwIfAborted()
    if (result.timedOut) {
      throw new BrowserError('browser_timeout', 'Browser command timed out.')
    }
    let envelope: z.infer<typeof AgentBrowserEnvelope>
    try {
      envelope = AgentBrowserEnvelope.parse(parseAgentBrowserJsonOutput(result.stdout, options))
    } catch {
      const detail = result.stderr.trim() || `exit ${String(result.code)}`
      throw new BrowserError('browser_error', `Browser command failed: ${detail.slice(0, 1000)}`)
    }
    if (!envelope.success) {
      throw agentBrowserError(envelope.error ?? result.stderr.trim())
    }
    return envelope.data
  }
}
