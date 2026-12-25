import { resolve } from 'node:path'
import type { TrajectoryStoreConfiguration } from '../../shared/rpc-contract/trajectory-store-params'
import {
  TRAJECTORY_STORE_HOST_TOO_OLD,
  TrajectoryStoreStatusSchema,
  type TrajectoryStoreReason,
  type TrajectoryStoreStatus
} from '../../shared/trajectory-store-status'
import type { CommandHandler, HandlerContext } from '../dispatch'
import { getOptionalPositiveIntegerFlag, getPresentStringFlag } from '../flags'
import { printResult } from '../format'
import { RuntimeClientError } from '../runtime-client'

// A check may start the server first, and the host already limits every step.
const CHECK_TIMEOUT_MS = 120_000

const REASONS: Record<TrajectoryStoreReason, string> = {
  executable_missing: 'The TrajectDB program is not at the configured path.',
  version_unsupported: 'Quirky is not tested with this TrajectDB version.',
  authentication_off: 'TrajectDB runs without a key. Start it with the `api-keys` file.',
  credentials_rejected: 'TrajectDB refused the key in the data folder.',
  port_conflict: 'Another program uses the configured port.',
  owned_elsewhere: 'Another Quirky process on this host uses the data folder.',
  not_running: 'No TrajectDB runs on the configured port.',
  start_failed: 'TrajectDB did not start.',
  server_stopped: 'TrajectDB stopped.',
  capability_failed: 'TrajectDB runs, but part of the capability test failed.',
  request_failed: 'The last request to TrajectDB failed.',
  request_timeout: 'TrajectDB did not answer in time.',
  host_too_old: 'Quirky on this host has no trajectory store. Update it there.',
  unknown: 'This host gave a reason this version of Quirky does not know.'
}

export function formatTrajectoryStoreStatus(status: TrajectoryStoreStatus): string {
  const engine = [status.engine, status.version].filter(Boolean).join(' ')
  return [
    `Trajectory store: ${status.state}${engine ? ` (${engine})` : ''}`,
    ...(status.reason ? [REASONS[status.reason]] : []),
    ...(status.capabilities.length > 0 ? [`Tested: ${status.capabilities.join(', ')}`] : [])
  ].join('\n')
}

async function print(
  { client, json }: HandlerContext,
  method: 'trajectoryStore.status' | 'trajectoryStore.check'
): Promise<void> {
  try {
    const response = await client.call<unknown>(method, undefined, { timeoutMs: CHECK_TIMEOUT_MS })
    const result = TrajectoryStoreStatusSchema.parse(response.result)
    printResult({ ...response, result }, json, formatTrajectoryStoreStatus)
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      const response = await client.call<unknown>('status.get')
      const result = TRAJECTORY_STORE_HOST_TOO_OLD
      printResult({ ...response, result }, json, formatTrajectoryStoreStatus)
      return
    }
    throw error
  }
}

async function configure(
  { client, json }: HandlerContext,
  configuration: TrajectoryStoreConfiguration
): Promise<void> {
  try {
    const response = await client.call<unknown>('trajectoryStore.configure', configuration)
    const result = TrajectoryStoreStatusSchema.parse(response.result)
    printResult({ ...response, result }, json, formatTrajectoryStoreStatus)
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError('incompatible_runtime', REASONS.host_too_old)
    }
    throw error
  }
}

function configurationFrom({ flags }: HandlerContext): TrajectoryStoreConfiguration {
  const port = getOptionalPositiveIntegerFlag(flags, 'port')
  const program = getPresentStringFlag(flags, 'program')
  const dataFolder = getPresentStringFlag(flags, 'data-folder')
  const memory = flags.get('memory') === true
  if (memory && port === undefined && program === undefined && dataFolder === undefined) {
    return { engine: 'memory' }
  }
  if (memory || port === undefined) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Give --port with the optional --program and --data-folder, or --memory alone.'
    )
  }
  return {
    engine: 'trajectdb',
    port,
    program: program === undefined ? null : resolve(program),
    dataFolder: dataFolder === undefined ? null : resolve(dataFolder)
  }
}

export const TRAJECTORY_STORE_HANDLERS: Record<string, CommandHandler> = {
  'trajectory-store status': (context) => print(context, 'trajectoryStore.status'),
  'trajectory-store check': (context) => print(context, 'trajectoryStore.check'),
  'trajectory-store enable': (context) => configure(context, configurationFrom(context)),
  'trajectory-store disable': (context) => configure(context, { engine: 'none' })
}
