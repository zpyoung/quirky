import type { CommandHandler } from '../../dispatch'
import { readTextOrFileFlag } from '../../command-body-input'
import { printResult } from '../../format'
import { getOptionalStringFlag, getPresentStringFlag } from '../../flags'
import { RuntimeClientError } from '../../runtime-client'
import type { RuntimeStatus } from '../../../shared/runtime-types'
import {
  ORCHESTRATION_WORKER_KEEP_OPEN_RUNTIME_CAPABILITY,
  ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
} from '../../../shared/protocol-version'
import { AGENT_LAUNCH_CHAT_PROVIDER_RUNTIME_CAPABILITY } from '../../../shared/agent-session-runtime-capabilities'
import { isChatProviderAgent } from '../../../shared/chat-provider'
import { PI_BOLT_AGENT_ID } from '../../../shared/plugins/pi-bolt-agent-id'
import { isPiBoltCliAgent } from '../../agent-launch-request'
import { callOrchestrationMutation } from './mutation-request'
import { getOptionalPositiveIntegerValueFlag } from './numeric-flags'
import { isDevCliInvocation } from './runtime-compatibility'
import { resolveCoordinatorTerminalHandle } from './terminal-identity'
import { formatWorkerStart } from './worker-output'
import { compactOrchestrationText } from './compact-output'
import { renderResolvedOrchestrationCommand } from '../../orchestration-mutation-recovery'
import { reconcileWorkerStartTimeout, type WorkerLaunchReceipt } from './worker-start-timeout'

export const ORCHESTRATION_WORKER_LAUNCH_HANDLER: Record<string, CommandHandler> = {
  'orchestration worker-start': async ({ flags, client, cwd, json }) => {
    const targetTerminal = getPresentStringFlag(flags, 'terminal')
    const task = getOptionalStringFlag(flags, 'task')
    if (task && (flags.has('spec') || flags.has('spec-file'))) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Use --task, --spec, or --spec-file, not more than one.'
      )
    }
    const spec = await readTextOrFileFlag(flags, cwd, 'spec', false)
    if (spec !== undefined && !spec.trim()) {
      throw new RuntimeClientError('invalid_argument', 'Task spec cannot be empty.')
    }
    const model = getOptionalStringFlag(flags, 'model')
    const effort = getOptionalStringFlag(flags, 'effort')
    const keepOpen = flags.has('keep-open')
    if (keepOpen || model || effort) {
      const status = await client.call<RuntimeStatus>('status.get')
      if (
        keepOpen &&
        !status.result.capabilities?.includes(ORCHESTRATION_WORKER_KEEP_OPEN_RUNTIME_CAPABILITY)
      ) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'The connected Quirky runtime does not support --keep-open.'
        )
      }
      if (
        (model || effort) &&
        !status.result.capabilities?.includes(
          ORCHESTRATION_WORKER_LAUNCH_PREFERENCES_RUNTIME_CAPABILITY
        )
      ) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'The connected Quirky runtime does not support worker model or effort overrides. Update or restart Quirky and try again.'
        )
      }
    }
    const agent = getOptionalStringFlag(flags, 'agent')
    const engine = getOptionalStringFlag(flags, 'engine')
    if (engine && !isChatProviderAgent(agent)) {
      throw new RuntimeClientError('invalid_argument', '--engine requires --agent chat')
    }
    // Canonical Pi-Bolt (`pi-bolt` or its registered id) names a chat directly, as
    // `--agent chat --engine pi-bolt` does: it rides the chat wire with itself as the
    // engine and never falls back to a terminal. Stock Pi and third-party plugin agents
    // are not Pi-Bolt and keep their existing meaning.
    const piBoltDirect = agent !== undefined && isPiBoltCliAgent(agent)
    const piBoltEngine = engine !== undefined && isPiBoltCliAgent(engine)
    const wireAgent = piBoltDirect || piBoltEngine ? 'chat' : agent
    const wireEngine = piBoltDirect || piBoltEngine ? PI_BOLT_AGENT_ID : engine
    if (isChatProviderAgent(agent) || piBoltDirect) {
      const status = await client.call<RuntimeStatus>('status.get')
      if (!status.result.capabilities?.includes(AGENT_LAUNCH_CHAT_PROVIDER_RUNTIME_CAPABILITY)) {
        throw new RuntimeClientError(
          'incompatible_runtime',
          'The connected Quirky runtime cannot start a chat worker. Update or restart Quirky and try again.'
        )
      }
    }
    const taskTitle = getOptionalStringFlag(flags, 'task-title')
    const deps = getOptionalStringFlag(flags, 'deps')
    const parent = getOptionalStringFlag(flags, 'parent')
    const result = await callOrchestrationMutation<WorkerLaunchReceipt>(
      client,
      flags,
      'orchestration.workerStart',
      {
        task,
        ...(spec ? { spec } : {}),
        ...(taskTitle ? { taskTitle } : {}),
        ...(deps ? { deps } : {}),
        ...(parent ? { parent } : {}),
        on: getOptionalStringFlag(flags, 'on'),
        worktree: getOptionalStringFlag(flags, 'worktree'),
        name: getOptionalStringFlag(flags, 'name'),
        repo: getOptionalStringFlag(flags, 'repo'),
        baseBranch: getOptionalStringFlag(flags, 'base-branch'),
        displayName: getOptionalStringFlag(flags, 'display-name'),
        comment: getOptionalStringFlag(flags, 'comment'),
        setup: getOptionalStringFlag(flags, 'setup'),
        ...(keepOpen ? { keepOpen: true } : {}),
        agent: wireAgent,
        ...(wireEngine ? { engine: wireEngine } : {}),
        model,
        effort,
        terminal: targetTerminal,
        retryOf: getOptionalStringFlag(flags, 'retry-of'),
        timeoutMs: getOptionalPositiveIntegerValueFlag(flags, 'timeout-ms'),
        run: getOptionalStringFlag(flags, 'run'),
        from: await resolveCoordinatorTerminalHandle(flags, cwd, client),
        devMode: isDevCliInvocation()
      }
    ).catch(async (error: unknown) => {
      if (!flags.has('retry-request')) {
        const recovered = await reconcileWorkerStartTimeout(client, error)
        if (recovered) {
          return recovered
        }
      }
      throw error
    })
    if (result.result.state !== 'ready') {
      process.exitCode = 1
    }
    const renderedResult = result.result.nextCommands
      ? {
          ...result,
          result: {
            ...result.result,
            nextCommands: result.result.nextCommands.map((command) =>
              renderResolvedOrchestrationCommand(command)
            )
          }
        }
      : result
    const value = renderedResult.result
    if (flags.has('full') || value.state !== 'ready') {
      printResult(renderedResult, json, formatWorkerStart)
      return
    }
    const effects = value.effects ?? []
    const terminal = effects.find(
      (effect): effect is { id: string } =>
        typeof effect === 'object' &&
        effect !== null &&
        'kind' in effect &&
        effect.kind === 'terminal' &&
        'role' in effect &&
        effect.role === 'agent' &&
        'id' in effect &&
        typeof effect.id === 'string'
    )
    const workspace = effects.find(
      (effect): effect is { id: string } =>
        typeof effect === 'object' &&
        effect !== null &&
        'kind' in effect &&
        effect.kind === 'worktree' &&
        'id' in effect &&
        typeof effect.id === 'string'
    )
    const compact = {
      dispatchId: value.dispatchId,
      taskId: value.taskId,
      runId: value.runId,
      state: value.state,
      terminal: terminal?.id,
      workspace: workspace?.id,
      mode: value.mode,
      warning: value.warning,
      mutation: value.mutation,
      next: value.next
    }
    printResult({ ...renderedResult, result: compact }, json, (row) => {
      const message = formatWorkerStart(row)
      return [
        message,
        typeof row.terminal === 'string'
          ? `Terminal: ${compactOrchestrationText(row.terminal)}`
          : '',
        row.next
      ]
        .filter(Boolean)
        .join('\n')
    })
  }
}
