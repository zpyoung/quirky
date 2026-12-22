/**
 * The host side of the stdio tunnel to managed quirkyd: run on the host's pinned Node over one SSH
 * exec channel, it dials quirkyd's loopback port and pipes that socket to its own stdin/stdout.
 * Hosts whose sshd refuses port forwarding (`AllowTcpForwarding no`) still allow exec, which is
 * how every quirkyd host op already runs.
 *
 * A sentinel line comes first, so the client can skip whatever a login profile prints and tell a
 * running bridge from a host where it could not start.
 */
import {
  QUIRKYD_NODE_RUNTIME_DIR_PREFIX,
  QUIRKYD_NODE_RUNTIME_POSIX_EXECUTABLE,
  QUIRKYD_RUNTIMES_DIRNAME
} from '../../../shared/quirkyd-artifacts'
import { quotePosixShell } from '../../../shared/shell-argument-quoting'
import { RELAY_REMOTE_DIR } from '../../ssh/remote-exec/remote-frame-protocol'
import { QUIRKYD_MACHINE_HOMES_DIRNAME } from '../host-state/quirkyd-machine-home'

export const QUIRKYD_STDIO_BRIDGE_READY = 'QUIRKY-STDIO-BRIDGE READY'
/** The bridge ran but quirkyd's port refused it: a dead server, not a missing bridge. */
export const QUIRKYD_STDIO_BRIDGE_REFUSED = 'QUIRKY-STDIO-BRIDGE REFUSED'
/** No pinned Node in the host's runtime store. */
export const QUIRKYD_STDIO_BRIDGE_NO_NODE = 'QUIRKY-STDIO-BRIDGE NO_NODE'
/** Bounds a half-closed bridge whose quirkyd side never closes after the client's EOF. */
const HALF_CLOSE_GRACE_MS = 30_000

const text = JSON.stringify

const QUIRKYD_STDIO_BRIDGE_FUNCTION = `function quirkydStdioBridge(port) {
  const net = require('net')
  const out = process.stdout
  const exit = () => out.write('', () => process.exit(0))
  out.on('error', () => process.exit(0))
  let connected = false
  const socket = net.connect({ host: '127.0.0.1', port, noDelay: true })
  socket.on('error', (error) => {
    if (!connected) out.write(${text(`${QUIRKYD_STDIO_BRIDGE_REFUSED} `)} + String(error.code || 'ERROR') + '\\n', () => process.exit(0))
  })
  socket.on('close', () => { if (connected) exit() })
  socket.on('connect', () => {
    connected = true
    out.write(${text(`${QUIRKYD_STDIO_BRIDGE_READY}\n`)})
    const input = process.stdin
    input.on('end', () => {
      socket.end()
      setTimeout(() => socket.destroy(), ${HALF_CLOSE_GRACE_MS}).unref()
    })
    input.pipe(socket, { end: false })
    socket.pipe(out, { end: false })
  })
}`

/**
 * Any verified runtime serves; quirkyd is running on one of them. Machine homes on a shared `$HOME`
 * (`quirkyd-machine-home.ts`) hold stores too, possibly for another architecture, so a runtime must
 * start before the bridge execs it.
 */
export function quirkydPosixStdioBridgeCommand(port: number): string {
  const script = `${QUIRKYD_STDIO_BRIDGE_FUNCTION}\nquirkydStdioBridge(Number(process.argv[1]))`
  const store = `${RELAY_REMOTE_DIR}/${QUIRKYD_RUNTIMES_DIRNAME}/${QUIRKYD_NODE_RUNTIME_DIR_PREFIX}`
  const executable = `/${QUIRKYD_NODE_RUNTIME_POSIX_EXECUTABLE}`
  const machineStores = `${RELAY_REMOTE_DIR}/${QUIRKYD_MACHINE_HOMES_DIRNAME}/`
  return [
    `for runtime in "$HOME"/${quotePosixShell(store)}*${quotePosixShell(executable)}`,
    `"$HOME"/${quotePosixShell(machineStores)}*/${quotePosixShell(store)}*${quotePosixShell(executable)}; do`,
    `if [ -x "$runtime" ] && "$runtime" -e 0 >/dev/null 2>&1; then`,
    `exec "$runtime" -e ${quotePosixShell(script)} ${String(port)}; fi;`,
    `done; echo ${quotePosixShell(QUIRKYD_STDIO_BRIDGE_NO_NODE)}; exit 127`
  ].join(' ')
}
