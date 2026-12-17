import { randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, lstatSync, mkdtempSync, rmSync, rmdirSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { join } from 'node:path'
import {
  LOCAL_MODULE_CLI_COMMAND_MS,
  LOCAL_MODULE_CLI_CONNECT_MS,
  LOCAL_MODULE_CLI_ENDPOINT_PREFIX,
  LOCAL_MODULE_CLI_PROTOCOL,
  LOCAL_MODULE_CLI_REQUEST_BYTES,
  LOCAL_MODULE_CLI_RESPONSE_BYTES,
  LocalModuleCliInstanceSchema,
  LocalModuleCliRequestSchema,
  localModuleCliPaths,
  localModuleCliProfileKey,
  localModuleCliRegistry,
  readLocalModuleCliFrame,
  readLocalModuleCliMetadata,
  type LocalModuleCliMetadata,
  type LocalModuleCliResponse
} from '../../shared/local-modules/cli-transport'
import type { LocalModuleCommand, LocalModuleResult } from '../../shared/local-modules/control'
import { stringifyJsonWithinByteLimit } from '../../shared/node-bounded-json-stringify'
import { writeSecureJsonFile } from '../../shared/secure-file'

const MAX_CONNECTIONS = 16
const MAX_PENDING_COMMANDS = 8

function hostIdentity(): { protocol: number; version?: string; isolated?: true } {
  const version = process.env.QUIRKY_APP_VERSION?.trim()
  return {
    protocol: LOCAL_MODULE_CLI_PROTOCOL,
    ...(version ? { version } : {}),
    ...(process.env.QUIRKY_LOCAL_BUILD_PLAN ? { isolated: true as const } : {})
  }
}

export function serveLocalModules(
  profileDirectory: string,
  instance: string,
  command: (cmd: LocalModuleCommand) => Promise<LocalModuleResult>
): () => void {
  const secret = randomBytes(32)
  const metadata: LocalModuleCliMetadata = {
    version: LOCAL_MODULE_CLI_PROTOCOL,
    instance: LocalModuleCliInstanceSchema.parse(instance),
    profile: localModuleCliProfileKey(profileDirectory),
    token: secret.toString('hex')
  }
  const registry = localModuleCliRegistry(true)
  if (!registry) {
    throw new Error('The local modules CLI registry is unavailable.')
  }
  const { uid } = registry
  // A fresh bind name for every server means libuv cannot unlink another instance's socket on close.
  const directory = mkdtempSync(join(registry.directory, LOCAL_MODULE_CLI_ENDPOINT_PREFIX))
  const owned = lstatSync(directory, { bigint: true })
  const paths = localModuleCliPaths(directory)
  const sockets = new Set<Socket>()
  let pending = 0
  let published = false
  let disposed = false

  const server = createServer((socket) => {
    socket.on('error', () => socket.destroy())
    if (disposed || !published) {
      socket.destroy()
      return
    }
    sockets.add(socket)
    socket.once('close', () => {
      sockets.delete(socket)
    })
    void handle(socket)
  })

  async function handle(socket: Socket): Promise<void> {
    const frame = await readLocalModuleCliFrame(
      socket,
      LOCAL_MODULE_CLI_REQUEST_BYTES,
      LOCAL_MODULE_CLI_CONNECT_MS
    ).catch(() => undefined)
    if (disposed || socket.destroyed || socket.readableEnded) {
      return
    }
    const request = LocalModuleCliRequestSchema.safeParse(frame)
    const authenticated =
      request.success && timingSafeEqual(secret, Buffer.from(request.data.token, 'hex'))
    const deadline = setTimeout(
      () => socket.destroy(),
      authenticated ? LOCAL_MODULE_CLI_COMMAND_MS : LOCAL_MODULE_CLI_CONNECT_MS
    )
    socket.once('close', () => clearTimeout(deadline))
    const reply = (message: LocalModuleCliResponse): void => {
      if (!disposed && !socket.destroyed && !socket.writableEnded) {
        const { serialized } = stringifyJsonWithinByteLimit(
          message,
          LOCAL_MODULE_CLI_RESPONSE_BYTES
        )
        socket.end(`${serialized}\n`)
        socket.destroySoon()
      }
    }
    if (!authenticated) {
      reply({ ok: false, error: 'Invalid or unauthorized local modules CLI request.' })
      return
    }
    if (pending >= MAX_PENDING_COMMANDS) {
      reply({ ok: false, error: 'The Quirky desktop is handling too many local module requests.' })
      return
    }
    // Dropping a connection does not cancel an approved command or free its dispatch slot.
    pending += 1
    const { handshake } = request.data
    if (handshake && handshake.protocol !== LOCAL_MODULE_CLI_PROTOCOL) {
      reply({
        ok: false,
        error: `This desktop speaks local modules protocol ${LOCAL_MODULE_CLI_PROTOCOL}; the CLI build speaks ${handshake.protocol}. Use the installed quirky CLI.`
      })
      return
    }
    if (handshake && handshake.instance !== metadata.instance) {
      reply({
        ok: false,
        error: `This desktop is ${metadata.instance}, but the CLI build targets ${handshake.instance}.`
      })
      return
    }
    try {
      if (localModuleCliProfileKey(profileDirectory) !== metadata.profile) {
        throw new Error(
          'The Quirky profile changed. Restart this desktop instance before retrying.'
        )
      }
      const result = await command(request.data.command)
      reply({ ok: true, result: { ...result, status: { ...result.status, ...hostIdentity() } } })
    } catch (error) {
      const message =
        error instanceof Error ? error.message.slice(0, 2048) : 'Local modules command failed.'
      reply({ ok: false, error: message })
    } finally {
      pending -= 1
    }
  }

  function dispose(): void {
    if (disposed) {
      return
    }
    disposed = true
    server.close(() => {
      try {
        const current = lstatSync(directory, { bigint: true, throwIfNoEntry: false })
        if (current?.dev === owned.dev && current.ino === owned.ino) {
          rmdirSync(directory)
        }
      } catch (error) {
        if (
          !(
            error instanceof Error &&
            'code' in error &&
            (error.code === 'ENOTEMPTY' || error.code === 'ENOENT')
          )
        ) {
          console.warn('[local-modules] Could not clean up the CLI socket directory:', error)
        }
      }
    })
    for (const socket of sockets) {
      socket.destroy()
    }
    try {
      if (readLocalModuleCliMetadata(paths.metadata, uid)?.token === metadata.token) {
        rmSync(paths.metadata, { force: true })
      }
    } catch (error) {
      console.warn('[local-modules] Could not clean up CLI socket metadata:', error)
    }
  }

  function fail(error: unknown): void {
    if (!disposed) {
      console.warn('[local-modules] Could not serve the CLI socket:', error)
      dispose()
    }
  }

  server.maxConnections = MAX_CONNECTIONS
  server.on('error', fail)
  try {
    server.listen(paths.socket, () => {
      if (disposed) {
        return
      }
      try {
        chmodSync(paths.socket, 0o600)
        if (!writeSecureJsonFile(paths.metadata, metadata)) {
          throw new Error('Could not restrict access to the local modules CLI metadata.')
        }
        published = true
      } catch (error) {
        fail(error)
      }
    })
    server.unref()
  } catch (error) {
    dispose()
    throw error
  }
  return dispose
}
