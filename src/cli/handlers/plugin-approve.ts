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
import { cardModeSchema, CARD_MODES, type CardMode } from '../../shared/harness-bridge/card-mode'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { getRepeatedStringFlag, getRequiredStringFlag } from '../flags'
import { RuntimeClientError } from '../runtime/types'
import {
  confirmAtTerminal,
  processTerminal,
  type ApprovalTerminal
} from './plugin-approval-terminal'
import { readPluginSystem } from './plugin-system'

const OPENED_IN_APP = 'Finish approving this in Quirky, Settings, Plugins.'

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

const CARDS_SHOWN: Record<CardMode, string> = {
  text: 'never shown, answers stay text',
  'on-request': 'shown when you ask for one',
  automatic: 'also shown by the agent itself, one at most for each message'
}

function describeExtension({ extension, subject, ...row }: PluginApprovalRow): string {
  const { modules = [], testedVersions = [], allowUntested, cards } = extension ?? {}
  return [
    `\nPi extension of "${visible(row.title)}" (${subject.id}), ${visible(row.pluginName)} ${visible(row.pluginVersion)}`,
    '  Access:  Runs inside the agent: it can read, change and run anything you can',
    '  Modules:',
    ...modules.map(
      ({ id, name, access, on }) =>
        `    ${visible(id)}  ${visible(name)}, ${access === 'read' ? 'only reads' : 'can make changes'}, ${on ? 'on' : 'off'}`
    ),
    `  Tested on this computer: ${testedVersions.length > 0 ? `Pi-Bolt ${testedVersions.map(visible).join(', ')}` : 'no version of Pi-Bolt'}`,
    ...(cards ? [`  Reports: ${CARDS_SHOWN[cards]} (--cards ${cards})`] : []),
    ...(allowUntested ? ['  Modules that only read may run on versions Quirky hasn’t tested.'] : [])
  ].join('\n')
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
  if (!entry.consentFingerprint || !(await confirmAtTerminal(terminal, 'the plugin'))) {
    return false
  }
  await ctx.client.call('plugins.consent', {
    pluginKey: entry.pluginKey,
    reviewedFingerprint: entry.consentFingerprint,
    decision: 'approve'
  })
  return true
}

const SUBJECT_FLAGS = ['agent', 'view', 'extension'] as const

function selectRows(ctx: HandlerContext, rows: PluginApprovalRow[]): PluginApprovalRow[] {
  const passed = SUBJECT_FLAGS.filter((kind) => ctx.flags.has(kind))
  const [kind] = passed
  if (passed.length > 1 || (kind && ctx.flags.get(kind) === true)) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass one of --agent <id>, --view <id> or --extension <agent id>.'
    )
  }
  return kind
    ? rows.filter(({ subject }) => subject.kind === kind && subject.id === ctx.flags.get(kind))
    : rows
}

type ModuleChoice = {
  modules: string[]
  allowUntested: boolean
  off: boolean
  cards: CardMode | undefined
}

function readCardMode(ctx: HandlerContext): CardMode | undefined {
  if (!ctx.flags.has('cards')) {
    return undefined
  }
  const asked = cardModeSchema.safeParse(ctx.flags.get('cards'))
  if (!asked.success) {
    throw new RuntimeClientError('invalid_argument', `Pass --cards ${CARD_MODES.join(', ')}.`)
  }
  return asked.data
}

function readModuleChoice(ctx: HandlerContext): ModuleChoice | null {
  const modules = getRepeatedStringFlag(ctx.flags, 'module')
  const allowUntested = ctx.flags.has('allow-untested')
  const off = ctx.flags.has('off')
  const cards = readCardMode(ctx)
  if (!off && modules.length === 0 && !allowUntested && !cards) {
    return null
  }
  const onlyCards = cards !== undefined && modules.length === 0 && !allowUntested && !off
  if (
    !ctx.flags.has('extension') ||
    (!onlyCards && off === modules.length > 0) ||
    (off && (allowUntested || cards))
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      'With --extension <agent id>, pass --module <id> for each module to turn on, or --off for none.'
    )
  }
  return { modules, allowUntested, off, cards }
}

/** Keeps the modules as they are. It gives the extension nothing new, so nothing is asked. */
async function setCards(
  ctx: HandlerContext,
  { pluginKey, subject, state, extension }: PluginApprovalRow,
  reviewedFingerprint: string,
  cards: CardMode
): Promise<void> {
  const modules = extension?.modules.filter(({ on }) => on).map(({ id }) => id) ?? []
  if (state !== 'approved' || modules.length === 0) {
    throw new RuntimeClientError(
      'invalid_argument',
      'No module is on. Pass --module <id> for each module to turn on beside --cards.'
    )
  }
  const outcome = await decide(ctx, {
    pluginKey,
    subject,
    reviewedFingerprint,
    decision: 'approve',
    modules,
    allowUntested: extension?.allowUntested ?? false,
    cards
  })
  const done = `Reports are ${CARDS_SHOWN[cards]}. Open chats follow at once.`
  console.log(outcome.kind === 'decided' ? done : OPENED_IN_APP)
}

/** Modules are named by the person each time; nothing here turns one on by itself. */
async function reviewExtension(
  ctx: HandlerContext,
  terminal: ApprovalTerminal,
  row: PluginApprovalRow,
  choice: ModuleChoice | null
): Promise<void> {
  const { pluginKey, subject, fingerprint, extension, problem } = row
  console.log(describeExtension(row))
  if (problem || !fingerprint) {
    console.log(`Can't be approved: ${problem ?? 'unavailable'}.`)
    return
  }
  if (!choice) {
    console.log(
      `Turn modules on with quirky plugin approve ${pluginKey} --extension ${subject.id} --module <id>.`
    )
    return
  }
  const { modules, off, cards } = choice
  if (cards && !extension?.cards) {
    throw new RuntimeClientError(
      'invalid_argument',
      'This extension shows no reports, or this host is too old to be told when.'
    )
  }
  if (cards && modules.length === 0) {
    await setCards(ctx, row, fingerprint, cards)
    return
  }
  const { allowUntested } = choice
  const unknown = modules.filter((id) => !extension?.modules.some((module) => module.id === id))
  if (unknown.length > 0) {
    throw new RuntimeClientError('not_found', `No such module: ${unknown.map(visible).join(', ')}.`)
  }
  const what = `its code to run with ${modules.join(', ')} on${allowUntested ? ', untested versions included' : ''}`
  if (!off && !(await confirmAtTerminal(terminal, what))) {
    console.log('Not approved. Nothing changed.')
    return
  }
  const outcome = await decide(ctx, {
    pluginKey,
    subject,
    reviewedFingerprint: fingerprint,
    ...(off
      ? { decision: 'decline' }
      : { decision: 'approve', modules, allowUntested, ...(cards ? { cards } : {}) })
  })
  const done = off
    ? 'Modules are off. Chats go on without them.'
    : 'Approved. Chats use it from their next start.'
  console.log(outcome.kind === 'decided' ? done : OPENED_IN_APP)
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
    const choice = readModuleChoice(ctx)
    const { result } = await ctx.client.call<PluginApprovalRow[]>('plugins.approvals', {
      extensions: true
    })
    const rows = selectRows(
      ctx,
      result.filter((row) => row.pluginKey === pluginKey)
    )
    const wholePlugin = !SUBJECT_FLAGS.some((kind) => ctx.flags.has(kind))
    const first = rows.find((row) => row.state !== 'approved') ?? rows[0]
    if (!first && wholePlugin) {
      await approveBaseOnly(ctx, terminal, pluginKey)
      return
    }
    if (!first) {
      throw new RuntimeClientError(
        'not_found',
        `No such agent, extension or chat view in an enabled plugin ${pluginKey}.`
      )
    }
    if (await openedInApp(ctx, pluginKey, first.subject)) {
      console.log(ctx.json ? JSON.stringify({ kind: 'opened-in-app' }) : OPENED_IN_APP)
      return
    }
    const base = await pendingBaseReview(ctx, pluginKey)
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
      if (row.subject.kind === 'extension') {
        await reviewExtension(ctx, terminal, row, choice)
        continue
      }
      console.log(describeAgent(row))
      if (row.problem || !row.fingerprint) {
        console.log(`Can't be approved: ${row.problem ?? 'unavailable'}.`)
      } else if (row.state === 'approved') {
        console.log('Already approved.')
      } else if (await confirmAtTerminal(terminal, 'this agent')) {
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
