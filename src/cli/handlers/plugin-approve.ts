import { createInterface } from 'node:readline'
import { readInjectedAgentSessionId } from '../../shared/agent-session-caller-env'
import {
  pluginCommandText as commandText,
  visiblePluginText as visible
} from '../../shared/plugins/plugin-command-text'
import type {
  PluginApprovalDecision,
  PluginApprovalOutcome,
  PluginApprovalRow,
  PluginApprovalSubject
} from '../../shared/plugins/plugin-approval'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { getRequiredStringFlag } from '../flags'
import { RuntimeClientError } from '../runtime/types'
import { readPluginSystem } from './plugin-system'

const OPENED_IN_APP = 'Finish approving this in Quirky, Settings, Plugins.'

type ApprovalTerminal = {
  /** True when both stdin and stdout are a person's terminal. */
  interactive: () => boolean
  ask: (question: string) => Promise<string>
}

const processTerminal: ApprovalTerminal = {
  interactive: () => Boolean(process.stdin.isTTY && process.stdout.isTTY),
  ask: (question) =>
    new Promise((resolve) => {
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      // Without a SIGINT listener readline only pauses on Ctrl-C, leaving the prompt hanging.
      rl.on('SIGINT', () => rl.close())
      rl.on('close', () => resolve(''))
      rl.question(question, (answer) => {
        resolve(answer)
        rl.close()
      })
    })
}

type BaseReview = {
  pluginKey: string
  name?: string
  version?: string
  status: string
  needsReconsent: boolean
  consentFingerprint: string | null
  error?: string
  needsProjectGrants?: boolean
  capabilities: { description: string }[]
  hasWorker: boolean
  services: {
    command: string
    args: string[]
    resolvedCommand: string | null
    env: { name: string; pattern: string }[]
  }[]
}

function describeAgent(row: PluginApprovalRow): string {
  const { agent } = row
  if (!agent) {
    return ''
  }
  return [
    `\nAgent "${visible(row.title)}" (${row.subject.id}), ${visible(row.pluginName)} ${visible(row.pluginVersion)}`,
    agent.previousCommandLine ? `  Before:  ${commandText(agent.previousCommandLine)}` : null,
    `  Command: ${commandText(agent.commandLine)}`,
    agent.previousVersionCommandLine
      ? `  Version check before: ${commandText(agent.previousVersionCommandLine)}`
      : null,
    agent.versionCommandLine
      ? `  Version check:        ${commandText(agent.versionCommandLine)}`
      : null,
    `  File:    ${agent.resolvedPath ? visible(agent.resolvedPath) : 'not found'}`,
    `  Access:  ${agent.fullAccess ? 'Full access: it can read, change and run anything you can' : 'Asks as its permission mode says'}`,
    agent.sharedFolder ? `  Shares:  ${visible(agent.sharedFolder)} with Pi` : null,
    agent.install ? `  Install: ${visible(agent.install)}` : null
  ]
    .filter((line) => line !== null)
    .join('\n')
}

/** One service the way the desktop dialog shows it: its command, then the variables it receives. */
function describeService({
  command,
  args,
  resolvedCommand,
  env
}: BaseReview['services'][number]): string[] {
  const run = `  - Run ${commandText([resolvedCommand ?? command, ...args])}`
  const variables = [...new Set(env.map(({ pattern }) => pattern))].map((pattern) => {
    const matched = env
      .filter((entry) => entry.pattern === pattern && entry.name !== pattern)
      .map(({ name }) => name)
    return visible(
      pattern.endsWith('*') && matched.length > 0 ? `${pattern} → ${matched.join(', ')}` : pattern
    )
  })
  return variables.length > 0
    ? [run, `    Receives these environment variables: ${variables.join('; ')}`]
    : [run]
}

async function decide(
  ctx: HandlerContext,
  decision: PluginApprovalDecision
): Promise<PluginApprovalOutcome> {
  return (await ctx.client.call<PluginApprovalOutcome>('plugins.decideApproval', decision)).result
}

/** Asks the host to open its dialog with nothing reviewed: a host with a window opens it, one without
 *  refuses the fingerprint and stores nothing. */
async function openedInApp(
  ctx: HandlerContext,
  pluginKey: string,
  subject: PluginApprovalSubject
): Promise<boolean> {
  try {
    const outcome = await decide(ctx, {
      pluginKey,
      subject,
      reviewedFingerprint: 'unreviewed',
      decision: 'decline'
    })
    return outcome.kind === 'opened-in-app'
  } catch (error) {
    if (error instanceof Error && /plugin_approval_(stale|unavailable)/.test(error.message)) {
      return false
    }
    throw error
  }
}

async function confirm(terminal: ApprovalTerminal, what: string): Promise<boolean> {
  if (!terminal.interactive()) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Approving needs an interactive terminal on stdin and stdout.'
    )
  }
  const answer = await terminal.ask(`Type yes to allow ${what}: `)
  return answer.trim().toLowerCase() === 'yes'
}

async function pendingBaseReview(
  ctx: HandlerContext,
  pluginKey: string
): Promise<BaseReview | undefined> {
  const { result } = await ctx.client.call<BaseReview[]>('plugins.list', null)
  return result.find(
    (entry) => entry.pluginKey === pluginKey && (entry.status === 'pending' || entry.needsReconsent)
  )
}

/** False when the person didn't give it. */
async function reviewBaseConsent(
  ctx: HandlerContext,
  terminal: ApprovalTerminal,
  entry: BaseReview
): Promise<boolean> {
  console.log(
    [
      `\nPlugin ${visible(entry.name ?? entry.pluginKey)} ${visible(entry.version ?? '')} also asks to:`,
      ...entry.capabilities.map(({ description }) => `  - ${visible(description)}`),
      ...entry.services.flatMap(describeService),
      ...(entry.hasWorker
        ? [
            "These permissions limit how the plugin uses Quirky's API. Its worker still runs as a normal process on this computer with full access to your files, network, and other processes."
          ]
        : [])
    ].join('\n')
  )
  if (!entry.consentFingerprint || !(await confirm(terminal, 'the plugin'))) {
    return false
  }
  await ctx.client.call('plugins.consent', {
    pluginKey: entry.pluginKey,
    reviewedFingerprint: entry.consentFingerprint,
    decision: 'approve'
  })
  return true
}

function selectRows(ctx: HandlerContext, rows: PluginApprovalRow[]): PluginApprovalRow[] {
  const agent = ctx.flags.get('agent')
  const view = ctx.flags.get('view')
  if ((agent !== undefined && view !== undefined) || agent === true || view === true) {
    throw new RuntimeClientError('invalid_argument', 'Pass one of --agent <id> or --view <id>.')
  }
  if (agent === undefined && view === undefined) {
    return rows
  }
  const kind = agent === undefined ? 'view' : 'agent'
  return rows.filter(({ subject }) => subject.kind === kind && subject.id === (agent ?? view))
}

/** A plugin with no agents or chat views has only its base consent to give. */
async function approveBaseOnly(
  ctx: HandlerContext,
  terminal: ApprovalTerminal,
  pluginKey: string
): Promise<void> {
  const system = await readPluginSystem(ctx)
  if (system && !system.enabled) {
    throw new RuntimeClientError(
      'invalid_argument',
      system.headless
        ? 'Plugins are off on this host. Run quirky plugin turn-on first.'
        : 'Plugins are off. Turn them on in Quirky, Settings, Plugins.'
    )
  }
  const { result } = await ctx.client.call<BaseReview[]>('plugins.list', null)
  const entry = result.find((plugin) => plugin.pluginKey === pluginKey)
  if (!system || !entry) {
    throw new RuntimeClientError('not_found', `No enabled plugin ${pluginKey}.`)
  }
  if (entry.needsProjectGrants) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Choose its projects first: quirky plugin grant ${pluginKey} --project <projectKey>`
    )
  }
  if (entry.status !== 'pending' && !entry.needsReconsent) {
    console.log(entry.error ? visible(entry.error) : 'Already approved.')
    return
  }
  if (!system.headless) {
    console.log(ctx.json ? JSON.stringify({ kind: 'opened-in-app' }) : OPENED_IN_APP)
    return
  }
  console.log(
    (await reviewBaseConsent(ctx, terminal, entry)) ? 'Approved.' : 'Not approved. Nothing changed.'
  )
}

/** `quirky plugin approve`: leaves the decision to a desktop app's dialog, else asks at the
 *  terminal. */
export function pluginApprove(terminal: ApprovalTerminal = processTerminal): CommandHandler {
  return async (ctx) => {
    if (readInjectedAgentSessionId()) {
      throw new RuntimeClientError(
        'scope_denied',
        'Only a person can approve a plugin. Run this in your own terminal.'
      )
    }
    if (ctx.client.isRemote) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Run quirky plugin approve on the host that runs the plugin.'
      )
    }
    const pluginKey = getRequiredStringFlag(ctx.flags, 'key')
    const { result } = await ctx.client.call<PluginApprovalRow[]>('plugins.approvals')
    const rows = selectRows(
      ctx,
      result.filter((row) => row.pluginKey === pluginKey)
    )
    const first = rows.find((row) => row.state !== 'approved') ?? rows[0]
    if (!first && !ctx.flags.has('agent') && !ctx.flags.has('view')) {
      await approveBaseOnly(ctx, terminal, pluginKey)
      return
    }
    if (!first) {
      throw new RuntimeClientError(
        'not_found',
        `No such agent or chat view in an enabled plugin ${pluginKey}.`
      )
    }
    if (await openedInApp(ctx, pluginKey, first.subject)) {
      console.log(ctx.json ? JSON.stringify({ kind: 'opened-in-app' }) : OPENED_IN_APP)
      return
    }
    const base = await pendingBaseReview(ctx, pluginKey)
    const wholePlugin = !ctx.flags.has('agent') && !ctx.flags.has('view')
    if (base && wholePlugin && !(await reviewBaseConsent(ctx, terminal, base))) {
      console.log('Not approved. Nothing changed.')
      return
    }
    for (const row of rows) {
      if (row.subject.kind === 'view') {
        console.log(
          `\nChat view "${visible(row.title)}": approve it on the desktop that shows it, in Settings, Plugins.`
        )
        continue
      }
      console.log(describeAgent(row))
      if (row.problem || !row.fingerprint) {
        console.log(`Can't be approved: ${row.problem ?? 'unavailable'}.`)
      } else if (row.state === 'approved') {
        console.log('Already approved.')
      } else if (await confirm(terminal, 'this agent')) {
        const outcome = await decide(ctx, {
          pluginKey,
          subject: row.subject,
          reviewedFingerprint: row.fingerprint,
          decision: 'approve'
        })
        console.log(outcome.kind === 'decided' ? 'Approved.' : OPENED_IN_APP)
      } else {
        console.log('Not approved. Nothing changed.')
      }
    }
    if (base && !wholePlugin) {
      console.log(`\nThe plugin also needs its own approval: quirky plugin approve ${pluginKey}`)
    }
  }
}
