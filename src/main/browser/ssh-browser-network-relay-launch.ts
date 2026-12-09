import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import type { ClientChannel } from 'ssh2'
import {
  QUIRKYD_NODE_RUNTIME_DIR_PREFIX,
  QUIRKYD_NODE_RUNTIME_POSIX_EXECUTABLE,
  QUIRKYD_RUNTIMES_DIRNAME
} from '../../shared/quirkyd-artifacts'
import type { SshConnection } from '../ssh/connection/ssh-connection'
import { execCommand } from '../ssh/remote-exec/remote-exec-command'
import { RELAY_REMOTE_DIR } from '../ssh/remote-exec/remote-frame-protocol'
import { currentWorkerEntryLayout, resolveWorkerThreadEntryPath } from '../worker-thread-entry-path'
import {
  SSH_BROWSER_NETWORK_RELAY_FILE,
  SSH_BROWSER_NETWORK_RELAY_READY
} from './ssh-browser-network-relay-protocol'

const READY = Buffer.from(SSH_BROWSER_NETWORK_RELAY_READY)
const MAX_LOGIN_OUTPUT_BYTES = 64 * 1024
const MISSING_BUNDLE_EXIT = 73
const RELAY_HOME = `${RELAY_REMOTE_DIR}/browser-network`
const PINNED_NODE_GLOB = `"$HOME/${RELAY_REMOTE_DIR}/${QUIRKYD_RUNTIMES_DIRNAME}"/${QUIRKYD_NODE_RUNTIME_DIR_PREFIX}*/${QUIRKYD_NODE_RUNTIME_POSIX_EXECUTABLE}`

type RelayStart = { channel: ClientChannel } | { exitCode: number | null }

export async function launchSshBrowserNetworkRelay(
  connection: SshConnection,
  signal: AbortSignal
): Promise<ClientChannel> {
  const bundle = await readFile(
    resolveWorkerThreadEntryPath(
      currentWorkerEntryLayout(__dirname),
      SSH_BROWSER_NETWORK_RELAY_FILE
    ),
    { signal }
  )
  const version = createHash('sha256').update(bundle).digest('hex')
  const directory = `"$HOME/${RELAY_HOME}/${version}"`
  const file = `${directory}/${SSH_BROWSER_NETWORK_RELAY_FILE}`
  const command = [
    `[ -f ${file} ] || exit ${MISSING_BUNDLE_EXIT}`,
    `for node in "$(command -v node 2>/dev/null)" "$HOME/.nvm/versions/node"/*/bin/node /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node ${PINNED_NODE_GLOB}; do`,
    `  [ -x "$node" ] && "$node" -e 'process.exit(+process.versions.node.split(".")[0] < 18 ? 1 : 0)' && exec "$node" ${file}`,
    'done',
    'exit 74'
  ].join('\n')
  let started = await startRelay(connection, command, signal)
  if ('exitCode' in started && started.exitCode === MISSING_BUNDLE_EXIT) {
    await execCommand(
      connection,
      [
        'set -e',
        'umask 077',
        `mkdir -p ${directory}`,
        `tmp="$(mktemp ${directory}/relay.XXXXXXXX)"`,
        `trap 'rm -f "$tmp"' EXIT`,
        'cat > "$tmp"',
        `mv -f "$tmp" ${file}`
      ].join('\n'),
      { stdin: Readable.from([bundle]), signal }
    )
    started = await startRelay(connection, command, signal)
  }
  if ('channel' in started) {
    return started.channel
  }
  throw new Error('browser_tunnel_execution_host_unavailable')
}

async function startRelay(
  connection: SshConnection,
  command: string,
  signal: AbortSignal
): Promise<RelayStart> {
  const channel = await connection.exec(command, { signal })
  return new Promise((resolve, reject) => {
    let prelude: Buffer = Buffer.alloc(0)
    const cleanup = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      channel.off('data', read)
      channel.off('error', abort)
      channel.off('exit', onExit)
      channel.off('close', onClose)
    }
    const finish = (exitCode: number | null): void => {
      cleanup()
      channel.resume()
      resolve({ exitCode })
    }
    const onExit = (exitCode: unknown): void =>
      finish(typeof exitCode === 'number' ? exitCode : null)
    const onClose = (): void => finish(null)
    const abort = (): void => {
      cleanup()
      channel.resume()
      channel.close()
      reject(new Error('browser_tunnel_execution_host_unavailable'))
    }
    const read = (bytes: Buffer): void => {
      const buffered = prelude.length === 0 ? bytes : Buffer.concat([prelude, bytes])
      const offset = buffered.indexOf(READY)
      if (offset !== -1 && offset <= MAX_LOGIN_OUTPUT_BYTES) {
        channel.pause()
        cleanup()
        const frames = buffered.subarray(offset + READY.length)
        if (frames.length > 0) {
          channel.unshift(frames)
        }
        resolve({ channel })
      } else if (buffered.length >= MAX_LOGIN_OUTPUT_BYTES + READY.length) {
        abort()
      } else {
        prelude = buffered
      }
    }
    const timer = setTimeout(abort, 15_000)
    timer.unref()
    channel.on('error', abort)
    channel.once('exit', onExit)
    channel.once('close', onClose)
    channel.stderr.resume()
    channel.on('data', read)
    signal.addEventListener('abort', abort, { once: true })
    if (signal.aborted) {
      abort()
    }
  })
}
