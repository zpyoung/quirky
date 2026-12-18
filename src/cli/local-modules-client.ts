import { once } from 'node:events'
import { createConnection, type Socket } from 'node:net'
import {
  getQuirkyProfileDirectory,
  getQuirkyProfileIndexPath,
  readProfileIndex
} from '../main/quirky-profiles/profile-index-store'
import type { LocalCliBuildManifest, LocalCliHandshake } from '../shared/local-modules/cli-build'
import {
  LOCAL_MODULE_CLI_COMMAND_MS,
  LOCAL_MODULE_CLI_CONNECT_MS,
  LOCAL_MODULE_CLI_PROTOCOL,
  LOCAL_MODULE_CLI_REQUEST_BYTES,
  LOCAL_MODULE_CLI_RESPONSE_BYTES,
  LocalModuleCliInstanceSchema,
  LocalModuleCliResponseSchema,
  discoverLocalModuleCliEndpoints,
  localModuleCliProfileKey,
  readLocalModuleCliFrame,
  type LocalModuleCliEndpoint
} from '../shared/local-modules/cli-transport'
import type { LocalModuleCommand, LocalModuleResult } from '../shared/local-modules/control'
import { encodeNdjson } from '../shared/main-process-ndjson-framer'
import { checkLocalCliHandshake, resolveLocalCliTarget } from './local-build/handshake-guard'
import { getDefaultUserDataPath } from './runtime/metadata'

function activeProfileKey(): string {
  const userDataPath = getDefaultUserDataPath()
  const index = readProfileIndex(getQuirkyProfileIndexPath(userDataPath))
  if (!index) {
    throw new Error(
      'No active Quirky profile found. Start the installed app or specify --instance.'
    )
  }
  return localModuleCliProfileKey(getQuirkyProfileDirectory(index.activeProfileId, userDataPath))
}

async function connect(endpoint: LocalModuleCliEndpoint): Promise<Socket | null> {
  const socket = createConnection(endpoint.socket)
  socket.on('error', () => socket.destroy())
  try {
    await once(socket, 'connect', { signal: AbortSignal.timeout(LOCAL_MODULE_CLI_CONNECT_MS) })
    return socket
  } catch (error) {
    socket.destroy()
    if (
      error instanceof Error &&
      'code' in error &&
      (error.code === 'ECONNREFUSED' || error.code === 'ENOENT')
    ) {
      return null
    }
    throw new Error(`Could not connect to Quirky desktop ${endpoint.instance}.`, { cause: error })
  }
}

async function resolveEndpoint(instance?: string): Promise<LocalModuleCliEndpoint> {
  if (instance !== undefined && !LocalModuleCliInstanceSchema.safeParse(instance).success) {
    throw new Error('--instance must be a desktop instance ID, such as desktop-1234.')
  }
  const candidates = discoverLocalModuleCliEndpoints(
    instance === undefined ? { profile: activeProfileKey() } : { instance }
  )
  const [only] = candidates
  if (only && candidates.length === 1) {
    return only
  }
  const running: LocalModuleCliEndpoint[] = []
  for (const endpoint of candidates) {
    const socket = await connect(endpoint)
    if (socket) {
      socket.destroy()
      running.push(endpoint)
    }
  }
  if (running.length > 1) {
    const ids = [...new Set(running.map((endpoint) => endpoint.instance))].sort()
    if (instance === undefined && ids.length > 1) {
      throw new Error(
        `Multiple Quirky desktops match this profile: ${ids.join(', ')}. Specify --instance.`
      )
    }
    throw new Error(
      `Multiple Quirky desktops report instance ${ids[0]}. Close the duplicate desktop and retry.`
    )
  }
  if (!running[0]) {
    throw new Error(
      instance === undefined
        ? 'No running Quirky desktop with local module controls for the active profile. Start the installed app first.'
        : `No running Quirky desktop with local module controls for instance ${instance}.`
    )
  }
  return running[0]
}

async function exchange(
  endpoint: LocalModuleCliEndpoint,
  command: LocalModuleCommand,
  handshake?: LocalCliHandshake
): Promise<LocalModuleResult> {
  const frame = encodeNdjson(
    {
      version: LOCAL_MODULE_CLI_PROTOCOL,
      token: endpoint.token,
      command,
      ...(handshake ? { handshake } : {})
    },
    LOCAL_MODULE_CLI_REQUEST_BYTES
  )
  const socket = await connect(endpoint)
  if (!socket) {
    throw new Error(
      `Quirky desktop ${endpoint.instance} is no longer listening. No command was sent.`
    )
  }
  let raw: unknown
  try {
    const response = readLocalModuleCliFrame(
      socket,
      LOCAL_MODULE_CLI_RESPONSE_BYTES,
      LOCAL_MODULE_CLI_COMMAND_MS
    )
    socket.write(frame)
    raw = await response
  } catch (error) {
    throw new Error(
      `Lost the response from Quirky desktop ${endpoint.instance}. Check dev status before retrying.`,
      { cause: error }
    )
  } finally {
    socket.destroy()
  }
  const parsed = LocalModuleCliResponseSchema.safeParse(raw)
  if (
    !parsed.success ||
    (parsed.data.ok && parsed.data.result.status.instance !== endpoint.instance)
  ) {
    throw new Error(
      `Invalid local modules response from Quirky desktop ${endpoint.instance}. Check dev status before retrying.`
    )
  }
  if (!parsed.data.ok) {
    throw new Error(parsed.data.error)
  }
  return parsed.data.result
}

function requireLocalBuildHost(
  result: LocalModuleResult,
  instanceFlag: string | undefined,
  manifest: LocalCliBuildManifest
): void {
  const { instance, protocol, version, isolated } = result.status
  const decision = checkLocalCliHandshake(
    { instanceFlag, manifest },
    { instance, protocol, version, isolated },
    LOCAL_MODULE_CLI_PROTOCOL
  )
  if (!decision.ok) {
    throw new Error(decision.reason)
  }
}

/**
 * Local dev commands never use RuntimeClient, even when a paired runtime is configured.
 *
 * With a local build manifest the call is pinned to the build's target instance and sends a
 * handshake. A read-only status exchange verifies the host before any other command is sent, so
 * a refused host never executes it. Without a manifest nothing about the wire format changes.
 */
export async function callLocalModules(
  command: LocalModuleCommand,
  instance?: string,
  manifest?: LocalCliBuildManifest
): Promise<LocalModuleResult> {
  if (!manifest) {
    return exchange(await resolveEndpoint(instance), command)
  }
  const target = resolveLocalCliTarget({ instanceFlag: instance, manifest })
  if (!target.ok) {
    throw new Error(target.reason)
  }
  const endpoint = await resolveEndpoint(target.instance)
  const handshake = {
    buildId: manifest.buildId,
    protocol: LOCAL_MODULE_CLI_PROTOCOL,
    instance: target.instance
  }
  if (command.action !== 'status') {
    requireLocalBuildHost(
      await exchange(endpoint, { action: 'status' }, handshake),
      instance,
      manifest
    )
  }
  const result = await exchange(endpoint, command, handshake)
  requireLocalBuildHost(result, instance, manifest)
  return result
}
