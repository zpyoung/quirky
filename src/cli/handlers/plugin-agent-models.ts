import { readInjectedAgentSessionId } from '../../shared/agent-session-caller-env'
import { mercuryProvider, MercuryProviderSchema } from '../../shared/mercury-connections'
import {
  PLUGIN_AGENT_EFFORTS,
  PLUGIN_AGENT_MAX_OUTPUT_TOKENS,
  pluginAgentEffortSchema,
  pluginAgentModelApprovalSchema,
  type PluginAgentModelApproval,
  type PluginAgentModelOutcome,
  type PluginAgentModelProblem,
  type PluginAgentModelRow,
  type PluginAgentModels
} from '../../shared/plugins/plugin-agent-model'
import { visiblePluginText as visible } from '../../shared/plugins/plugin-command-text'
import type { CommandHandler, HandlerContext } from '../dispatch'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredPositiveNumber,
  getRequiredStringFlag
} from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime/types'
import { confirmAtTerminal, processTerminal, type SecretTerminal } from './plugin-approval-terminal'

const PROBLEMS: Record<PluginAgentModelProblem, string> = {
  'missing-credential': 'no usable key',
  'unavailable-model': 'not available',
  'unsupported-effort': 'effort not approved',
  'unsupported-subscription': 'needs a subscription sign-in, which is not supported',
  'missing-price': 'no price'
}

const dollars = (micros: number): string => `$${(micros / 1_000_000).toFixed(2)}`

function requirePersonOnHost(ctx: HandlerContext, command: string): void {
  if (readInjectedAgentSessionId()) {
    throw new RuntimeClientError(
      'scope_denied',
      'Only a person can manage the models an agent may use. Run this in your own terminal.'
    )
  }
  if (ctx.client.isRemote) {
    throw new RuntimeClientError(
      'invalid_argument',
      `Run quirky plugin ${command} on the host that runs the agent. A key is saved only where it is used.`
    )
  }
}

function target(ctx: HandlerContext): { pluginKey: string; agent?: string } {
  const agent = getOptionalStringFlag(ctx.flags, 'agent')
  return { pluginKey: getRequiredStringFlag(ctx.flags, 'key'), ...(agent ? { agent } : {}) }
}

async function call<T>(ctx: HandlerContext, method: string, params: unknown) {
  try {
    return await ctx.client.call<T>(method, params)
  } catch (error) {
    if (!(error instanceof RuntimeClientError || error instanceof Error)) {
      throw error
    }
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Quirky host cannot approve models. Update Quirky on the host and retry.'
      )
    }
    if (error.message.includes('plugin_agent_takes_no_models')) {
      throw new RuntimeClientError(
        'not_found',
        'No agent of that plugin takes its models from this host.'
      )
    }
    if (error.message.includes('plugin_agent_ambiguous')) {
      throw new RuntimeClientError(
        'invalid_argument',
        'The plugin has more than one agent. Name one with --agent <id>.'
      )
    }
    throw error
  }
}

function describePrice({ price }: PluginAgentModelRow): string {
  switch (price.source) {
    case 'your-rates': {
      const { input, output, cacheRead, cacheWrite } = price.rates
      return `your rates, $${input} in, $${output} out, $${cacheRead} cache read, $${cacheWrite} cache write per million tokens`
    }
    case 'price-book':
      return `list prices, ${price.version}`
    case 'flat':
      return 'flat, not counted'
    case 'unknown':
      return 'none'
  }
}

function describeModels({ title, models, unattended, spending }: PluginAgentModels): string {
  return [
    `${visible(title)}`,
    ...(models.length === 0 ? ['  No AI model is approved. It answers with fixed text.'] : []),
    ...models.flatMap((row) => [
      `  ${visible(row.id)}${row.problem ? `  (${PROBLEMS[row.problem]})` : ''}`,
      `    Sent to: ${visible(row.destination)}`,
      `    Price:   ${describePrice(row)}`,
      `    Limits:  ${row.contextWindow} tokens of context, ${row.maxOutputTokens} of output`,
      `    Efforts: ${row.efforts.join(', ') || 'none'}`
    ]),
    ...spending
      .filter(({ limitMicros, usedMicros }) => limitMicros !== null || usedMicros > 0)
      .map(
        ({ period, limitMicros, usedMicros }) =>
          `  Spent this ${period}: ${dollars(usedMicros)}${limitMicros === null ? '' : ` of ${dollars(limitMicros)}`}`
      ),
    `  Without a person asking: ${unattended ? 'allowed, within a limit unless its price is flat' : 'not allowed'}`
  ].join('\n')
}

function printOutcome(
  ctx: HandlerContext,
  response: Awaited<ReturnType<typeof call<PluginAgentModelOutcome>>>
): void {
  const { result } = response
  if (result.kind === 'needs-headless-host') {
    throw new RuntimeClientError(
      'invalid_argument',
      'The desktop app runs this host and can’t approve models yet. Nothing changed.'
    )
  }
  if (result.kind === 'refused') {
    throw new RuntimeClientError('invalid_argument', result.message, { problem: result.problem })
  }
  printResult(response, ctx.json, () => describeModels(result.models))
}

function readRates(ctx: HandlerContext): PluginAgentModelApproval['rates'] {
  const text = getOptionalStringFlag(ctx.flags, 'rates')
  if (text === undefined) {
    return undefined
  }
  const [input, output, cacheRead = input, cacheWrite = input, ...extra] = text
    .split(',')
    .map((part) => (part.trim() === '' ? Number.NaN : Number(part)))
  const rates = [input, output, cacheRead, cacheWrite]
  if (extra.length > 0 || rates.some((rate) => rate === undefined || !(rate >= 0))) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--rates takes dollars per million tokens: input,output[,cache read,cache write].'
    )
  }
  const [inputRate = 0, outputRate = 0, readRate = 0, writeRate = 0] = rates.map(
    (rate) => rate ?? 0
  )
  return { input: inputRate, output: outputRate, cacheRead: readRate, cacheWrite: writeRate }
}

function readApproval(ctx: HandlerContext): PluginAgentModelApproval {
  const id = getRequiredStringFlag(ctx.flags, 'model')
  const slash = id.indexOf('/')
  if (slash < 1 || slash === id.length - 1) {
    throw new RuntimeClientError('invalid_argument', 'Name the model as provider/model.')
  }
  if (ctx.flags.has('allow-unattended') && ctx.flags.has('no-unattended')) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass one of --allow-unattended and --no-unattended.'
    )
  }
  const rates = readRates(ctx)
  const endpoint = getOptionalStringFlag(ctx.flags, 'endpoint')
  const protocol = getOptionalStringFlag(ctx.flags, 'protocol')
  const efforts = getRepeatedStringFlag(ctx.flags, 'effort')
  const unknown = efforts.find((effort) => !pluginAgentEffortSchema.safeParse(effort).success)
  if (unknown !== undefined) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--effort takes ${PLUGIN_AGENT_EFFORTS.join(', ')}.`
    )
  }
  const contextWindow = getOptionalPositiveIntegerFlag(ctx.flags, 'context-window')
  if (contextWindow === undefined) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Pass --context-window with the model’s size in tokens.'
    )
  }
  const parsed = pluginAgentModelApprovalSchema.safeParse({
    ...target(ctx),
    provider: id.slice(0, slash),
    model: id.slice(slash + 1),
    ...(protocol ? { protocol } : {}),
    ...(endpoint ? { endpoint } : {}),
    ...(ctx.flags.has('flat') ? { billing: 'flat' } : {}),
    ...(rates ? { rates } : {}),
    efforts,
    contextWindow,
    maxOutputTokens:
      getOptionalPositiveIntegerFlag(ctx.flags, 'max-output') ??
      Math.min(8_192, PLUGIN_AGENT_MAX_OUTPUT_TOKENS),
    ...(ctx.flags.has('daily-limit')
      ? {
          dailyLimitMicros: Math.round(
            getRequiredPositiveNumber(ctx.flags, 'daily-limit') * 1_000_000
          )
        }
      : {}),
    ...(ctx.flags.has('allow-unattended') ? { unattended: true } : {}),
    ...(ctx.flags.has('no-unattended') ? { unattended: false } : {})
  })
  if (!parsed.success) {
    const [issue] = parsed.error.issues
    throw new RuntimeClientError(
      'invalid_argument',
      `${issue?.path.join('.') ?? 'approval'}: ${issue?.message ?? 'not valid'}`
    )
  }
  return parsed.data
}

function describeApproval(request: PluginAgentModelApproval): string {
  return [
    `\n${visible(`${request.provider}/${request.model}`)}`,
    '  Your messages, the agent’s work and what its tools read are sent to this provider.',
    request.billing === 'flat'
      ? '  Its requests are not counted against a limit.'
      : '  Each request is charged to your account with the provider.',
    request.dailyLimitMicros === undefined
      ? null
      : `  Quirky stops at an estimated ${dollars(request.dailyLimitMicros)} a day for this agent.`,
    request.unattended
      ? '  It may also be called when no person has just asked, such as after a restart.'
      : null
  ]
    .filter((line) => line !== null)
    .join('\n')
}

export const pluginModels: CommandHandler = async (ctx) => {
  requirePersonOnHost(ctx, 'models')
  const response = await call<PluginAgentModels>(ctx, 'plugins.agentModels', target(ctx))
  printResult(response, ctx.json, describeModels)
}

/** Asks for the key at the terminal, so it is in no argument, shell history or environment. */
export function pluginApproveModel(terminal: SecretTerminal = processTerminal): CommandHandler {
  return async (ctx) => {
    requirePersonOnHost(ctx, 'approve-model')
    const request = readApproval(ctx)
    const provider = MercuryProviderSchema.safeParse(request.provider)
    const kind = provider.success ? mercuryProvider(provider.data).kind : null
    if (kind === 'key' || kind === 'endpoint') {
      console.log(describeApproval(request))
      if (!(await confirmAtTerminal(terminal, 'this model'))) {
        console.log('Not approved. Nothing changed.')
        return
      }
      const key = await terminal.askSecret(
        kind === 'key' ? 'API key: ' : 'API key, or nothing if it needs none: '
      )
      if (key === null) {
        console.log('Not approved. Nothing changed.')
        return
      }
      if (key.trim()) {
        request.apiKey = key.trim()
      }
    }
    printOutcome(
      ctx,
      await call<PluginAgentModelOutcome>(ctx, 'plugins.approveAgentModel', request)
    )
  }
}

export const pluginRemoveModel: CommandHandler = async (ctx) => {
  requirePersonOnHost(ctx, 'remove-model')
  printOutcome(
    ctx,
    await call<PluginAgentModelOutcome>(ctx, 'plugins.removeAgentModel', {
      ...target(ctx),
      model: getRequiredStringFlag(ctx.flags, 'model')
    })
  )
}
