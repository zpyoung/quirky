import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, extname, resolve } from 'node:path'
import { readInjectedAgentSessionId } from '../../shared/agent-session-caller-env'
import { parseAgentSessionOperationTimestamp } from '../../shared/agent-session-host-authority'
import { AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY } from '../../shared/agent-session-runtime-capabilities'
import {
  viewInteractionSupport,
  type ViewInteractionSupport
} from '../../shared/agent-session-view-reply-capabilities'
import { PLUGIN_RESOURCE_VIEWS_CAPABILITY } from '../../shared/host-runtime-capabilities'
import type { AgentSessionViewReport } from '../../shared/rpc-contract/agent-session-view-results'
import {
  createStructuredAgentSessionOperationId,
  structuredAgentSessionPayloadFingerprint
} from '../../shared/structured-agent-session-mutation'
import { readOnlyViewSummary } from '../../shared/view-spec/read-only-view-summary'
import { splitViewSpec } from '../../shared/view-spec/stored-view-spec'
import { listViewErrors } from '../../shared/view-spec/view-error-listing'
import {
  VIEW_GUIDE_EXAMPLE_NAMES,
  viewGuideExample
} from '../../shared/view-spec/view-producer-examples'
import { viewProducerGuide } from '../../shared/view-spec/view-producer-guide'
import { MAX_TITLE_LENGTH, type ViewSpec } from '../../shared/view-spec/view-spec-types'
import { parseViewPatch, validateViewSpec } from '../../shared/view-spec/view-spec-validation'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { printResult } from '../format'
import {
  getOptionalJsonFlag,
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredStringFlag
} from '../flags'
import { isRequestUnsent } from '../runtime/client-error-recovery'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime-client'

const NOT_IN_CHAT = 'quirky view runs inside a Quirky chat'
const HOST_TOO_OLD = "This Quirky host doesn't support quirky view yet."
const ANSWER_IN_CHAT =
  'This host cannot take an answer from the card, so also ask in your message to the user.'
const PLACEMENTS = ['inline', 'pane'] as const

function requireChatSessionId(): string {
  const sessionId = readInjectedAgentSessionId()
  if (!sessionId) {
    throw new RuntimeClientError('invalid_environment', NOT_IN_CHAT)
  }
  return sessionId
}

async function readTextFile(ctx: HandlerContext, flag: string, path: string): Promise<string> {
  try {
    return await readFile(resolve(ctx.cwd, path), 'utf8')
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new RuntimeClientError('invalid_argument', `--${flag}: cannot read ${path}: ${reason}`)
  }
}

/** Inline JSON, or `@path` naming a JSON file. */
async function readJsonFlag(ctx: HandlerContext, flag: string): Promise<unknown> {
  const value = getOptionalJsonFlag(ctx.flags, flag)
  if (value === undefined) {
    throw new RuntimeClientError('invalid_argument', `Missing required --${flag}`)
  }
  const text = value.startsWith('@') ? await readTextFile(ctx, flag, value.slice(1)) : value
  try {
    return JSON.parse(text)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new RuntimeClientError('invalid_argument', `--${flag} is not valid JSON: ${reason}`)
  }
}

function wrappedTitle(ctx: HandlerContext, path: string): string {
  const title = getOptionalStringFlag(ctx.flags, 'title') ?? basename(path, extname(path))
  return (title || 'View').slice(0, MAX_TITLE_LENGTH)
}

/** The spec the caller gave, from exactly one of `--spec`, `--html` or `--mermaid`. */
async function readSpecInput(ctx: HandlerContext): Promise<unknown> {
  const html = getOptionalStringFlag(ctx.flags, 'html')
  const mermaid = getOptionalStringFlag(ctx.flags, 'mermaid')
  const hasSpec = ctx.flags.has('spec')
  if (
    [html, mermaid, hasSpec ? 'spec' : undefined].filter((each) => each !== undefined).length !== 1
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Give exactly one of --spec, --html or --mermaid.'
    )
  }
  if (html !== undefined) {
    return {
      title: wrappedTitle(ctx, html),
      root: {
        type: 'html',
        props: { html: await readTextFile(ctx, 'html', html), interactive: true }
      }
    }
  }
  if (mermaid !== undefined) {
    return {
      title: wrappedTitle(ctx, mermaid),
      root: {
        type: 'diagram',
        props: { source: await readTextFile(ctx, 'mermaid', mermaid) }
      }
    }
  }
  return readJsonFlag(ctx, 'spec')
}

async function readCheckedSpec(ctx: HandlerContext): Promise<ViewSpec> {
  const checked = validateViewSpec(await readSpecInput(ctx), { interaction: true })
  if (!checked.ok) {
    throw new RuntimeClientError(
      'invalid_spec',
      `The view spec is invalid:\n${indentedErrors(checked.errors)}`
    )
  }
  return checked.spec
}

function indentedErrors(errors: readonly string[]): string {
  return listViewErrors(errors)
    .map((error) => `  ${error}`)
    .join('\n')
}

async function readCheckedPatch(ctx: HandlerContext): Promise<unknown> {
  const raw = await readJsonFlag(ctx, 'patch')
  const parsed = parseViewPatch(Array.isArray(raw) ? { ops: raw } : raw)
  if (!parsed.ok) {
    throw new RuntimeClientError(
      'invalid_patch',
      `The view patch is invalid:\n${indentedErrors(parsed.errors)}`
    )
  }
  return parsed.patch
}

function readPlacement(ctx: HandlerContext): 'inline' | 'pane' | undefined {
  const placement = getOptionalStringFlag(ctx.flags, 'placement')
  if (placement === undefined) {
    return undefined
  }
  const known = PLACEMENTS.find((each) => each === placement)
  if (!known) {
    throw new RuntimeClientError('invalid_argument', '--placement must be inline or pane')
  }
  return known
}

async function readHostCapabilities(ctx: HandlerContext): Promise<readonly string[]> {
  const { capabilities } = (await ctx.client.call<{ capabilities?: string[] }>('status.get')).result
  if (!capabilities?.includes(AGENT_SESSION_V1_CHAT_METHODS_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError('incompatible_runtime', HOST_TOO_OLD)
  }
  return capabilities
}

async function readHostSupport(ctx: HandlerContext): Promise<ViewInteractionSupport> {
  return viewInteractionSupport(await readHostCapabilities(ctx))
}

/** Flags an older host would refuse as unknown fields, or silently not honor. */
type RevisionFlags = { operationId?: string; expectedVersion?: number }

function readRevisionFlags(ctx: HandlerContext): RevisionFlags {
  const operationId = getOptionalStringFlag(ctx.flags, 'operation-id')
  if (operationId !== undefined && parseAgentSessionOperationTimestamp(operationId) === null) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--operation-id must be the operationId an earlier quirky view command printed'
    )
  }
  const expectedVersion = getOptionalPositiveIntegerFlag(ctx.flags, 'expected-version')
  return {
    ...(operationId === undefined ? {} : { operationId }),
    ...(expectedVersion === undefined ? {} : { expectedVersion })
  }
}

function requireInteractiveViews(support: ViewInteractionSupport, what: string): void {
  if (support === 'none') {
    throw new RuntimeClientError(
      'incompatible_runtime',
      `This Quirky host doesn't support ${what} yet. Nothing was sent.`,
      { reason: 'interactive_views_unsupported', effectsApplied: false }
    )
  }
}

async function callView<TResult>(
  ctx: HandlerContext,
  method: string,
  params: Record<string, unknown>
) {
  try {
    return await ctx.client.call<TResult>(method, params)
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError('incompatible_runtime', HOST_TOO_OLD)
    }
    throw error
  }
}

/** True when the host answered with a refusal, or the request never left this process. */
function provesNothingWasWritten(error: unknown): boolean {
  if (error instanceof RuntimeRpcFailureError) {
    return error.code !== 'runtime_error'
  }
  return (
    (error instanceof RuntimeClientError && error.code === 'incompatible_runtime') ||
    isRequestUnsent(error)
  )
}

/** One view write. What it prints adds the operation id, which is how a retry finds this run. */
async function mutate<TResult extends object>(
  ctx: HandlerContext,
  support: ViewInteractionSupport,
  method: string,
  fields: Record<string, unknown>,
  { operationId: given, expectedVersion }: RevisionFlags
) {
  const sessionId = requireChatSessionId()
  if (given !== undefined) {
    requireInteractiveViews(support, 'retrying with --operation-id')
  }
  if (expectedVersion !== undefined) {
    requireInteractiveViews(support, '--expected-version')
  }
  const operationId = given ?? createStructuredAgentSessionOperationId(randomUUID)
  const sent = { ...fields, ...(expectedVersion === undefined ? {} : { expectedVersion }) }
  try {
    const response = await callView<TResult>(ctx, method, {
      envelope: {
        sessionId,
        clientOperationId: operationId,
        // the host admits view writes by caller session, not by fence, so no real fence is read
        expectedRuntimeFence: 1,
        payloadFingerprint: structuredAgentSessionPayloadFingerprint({
          method,
          sessionId,
          fields: sent
        })
      },
      ...sent
    })
    // an older host keeps no receipt, so it is not offered a retry it would run twice
    return support === 'none'
      ? response
      : { ...response, result: { ...response.result, operationId } }
  } catch (error) {
    if (support === 'none' || provesNothingWasWritten(error)) {
      throw error
    }
    throw new RuntimeClientError(
      'agent_session_operation_unknown',
      'Quirky did not confirm the change to the view, so it may or may not have been made.',
      {
        operationId,
        retrySafe: true,
        nextSteps: [
          `Run the same command again with --operation-id ${operationId}. If the change was made, that prints its first result instead of making it twice.`
        ],
        cause: error instanceof Error ? error.message : String(error)
      }
    )
  }
}

/** What to send for a spec that asks for a decision, on a host that may only show views. */
function specForHost(
  spec: ViewSpec,
  support: ViewInteractionSupport
): { spec: ViewSpec; nextSteps?: string[]; readOnlySummary?: true } {
  if (!spec.interaction || support === 'reply') {
    return { spec }
  }
  if (support === 'publish') {
    return { spec, nextSteps: [ANSWER_IN_CHAT] }
  }
  const { content, interaction } = splitViewSpec(spec)
  return interaction
    ? {
        spec: readOnlyViewSummary({ content, interaction }),
        nextSteps: [ANSWER_IN_CHAT],
        readOnlySummary: true
      }
    : { spec }
}

type ViewStanding = Partial<AgentSessionViewReport> & { version: number }

function standingWords({ version, closed, interaction }: ViewStanding): string {
  const status = interaction && !closed ? `, ${interaction.status}` : ''
  return `v${version}${closed ? ', closed' : ''}${status}`
}

function readExample(name: string): object {
  const example = viewGuideExample(name)
  if (!example) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--example must be one of ${VIEW_GUIDE_EXAMPLE_NAMES.join(', ')}`
    )
  }
  return example
}

export const VIEW_HANDLERS: Record<string, CommandHandler> = {
  'view guide': async (ctx) => {
    if (ctx.flags.has('example')) {
      // The bare example even with --json, which agent shells set by default: it is piped to a file.
      const example = readExample(getRequiredStringFlag(ctx.flags, 'example'))
      console.log(JSON.stringify(example, null, 2))
      return
    }
    const capabilities = await readHostCapabilities(ctx)
    const support = viewInteractionSupport(capabilities)
    const guide = viewProducerGuide(
      support,
      capabilities.includes(PLUGIN_RESOURCE_VIEWS_CAPABILITY)
    )
    console.log(ctx.json ? JSON.stringify({ support, guide }, null, 2) : guide)
  },
  'view open': async (ctx) => {
    requireChatSessionId()
    const checked = await readCheckedSpec(ctx)
    const placement = readPlacement(ctx)
    const title = getOptionalStringFlag(ctx.flags, 'title')
    const flags = readRevisionFlags(ctx)
    const support = await readHostSupport(ctx)
    const { spec, ...published } = specForHost(checked, support)
    const response = await mutate<ViewStanding & { viewId: string }>(
      ctx,
      support,
      'agentSession.view.open',
      { spec, ...(title ? { title } : {}), ...(placement ? { placement } : {}) },
      flags
    )
    printResult(
      { ...response, result: { ...response.result, ...published } },
      ctx.json,
      (r) =>
        `Opened view ${r.viewId} (${standingWords(r)})${r.nextSteps ? `\n${r.nextSteps.join('\n')}` : ''}`
    )
  },
  'view update': async (ctx) => {
    requireChatSessionId()
    const viewId = getRequiredStringFlag(ctx.flags, 'id')
    const spec = await readCheckedSpec(ctx)
    const flags = readRevisionFlags(ctx)
    const support = await readHostSupport(ctx)
    if (spec.interaction) {
      requireInteractiveViews(support, 'views that ask for a decision')
    }
    const response = await mutate<ViewStanding>(
      ctx,
      support,
      'agentSession.view.update',
      { viewId, spec },
      flags
    )
    printResult(response, ctx.json, (r) => `Updated view ${viewId} (${standingWords(r)})`)
  },
  'view patch': async (ctx) => {
    requireChatSessionId()
    const viewId = getRequiredStringFlag(ctx.flags, 'id')
    const patch = await readCheckedPatch(ctx)
    const flags = readRevisionFlags(ctx)
    const response = await mutate<ViewStanding>(
      ctx,
      await readHostSupport(ctx),
      'agentSession.view.patch',
      { viewId, patch },
      flags
    )
    printResult(response, ctx.json, (r) => `Patched view ${viewId} (${standingWords(r)})`)
  },
  'view get': async (ctx) => {
    const sessionId = requireChatSessionId()
    const viewId = getRequiredStringFlag(ctx.flags, 'id')
    await readHostSupport(ctx)
    const response = await callView<ViewStanding & { spec: unknown }>(
      ctx,
      'agentSession.view.get',
      { sessionId, viewId }
    )
    printResult(
      response,
      ctx.json,
      (r) => `View ${viewId} (${standingWords(r)})\n${JSON.stringify(r.spec, null, 2)}`
    )
  },
  'view close': async (ctx) => {
    requireChatSessionId()
    const viewId = getRequiredStringFlag(ctx.flags, 'id')
    const flags = readRevisionFlags(ctx)
    const response = await mutate<{ ok: true }>(
      ctx,
      await readHostSupport(ctx),
      'agentSession.view.close',
      { viewId },
      flags
    )
    printResult(response, ctx.json, () => `Closed view ${viewId}`)
  }
}
