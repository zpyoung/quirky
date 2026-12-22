import type { CommandHandler } from '../dispatch'
import { formatLogcat } from '../emulator-logcat-format'
import { parseEmulatorPermissionRequest } from '../emulator-permissions-args'
import { printResult } from '../format'
import { resolveRepoPathArgument } from '../repo-path-arguments'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getRequiredFiniteNumber,
  getRequiredStringFlag
} from '../flags'
import { getEmulatorCommandTarget } from '../selectors'
import { RuntimeClientError } from '../runtime-client'
import { EMULATOR_ATTACH_RPC_TIMEOUT_MS } from '../../shared/emulator-attach-timeouts'

type EmulatorAttachResult = {
  info?: {
    deviceUdid?: string
    streamUrl?: string
  }
  deviceUdid?: string
  streamUrl?: string
}

type EmulatorKillResult = {
  deviceUdid?: string
}

type EmulatorGesturePoint = {
  edge?: number
  type: 'begin' | 'move' | 'end'
  x: number
  y: number
}

type EmulatorDeviceRow = {
  backend?: 'ios' | 'android'
  id?: string
  name?: string
  state?: string
}

function formatEmulatorDevices(value: unknown): string {
  const devices = Array.isArray(value) ? (value as EmulatorDeviceRow[]) : []
  if (devices.length === 0) {
    return 'No emulator devices found.'
  }
  return devices
    .map((device) => {
      const platform = device.backend === 'android' ? 'Android' : 'iOS'
      return `${platform.padEnd(8)} ${(device.state ?? '').padEnd(9)} ${device.name ?? ''}  (${device.id ?? ''})`
    })
    .join('\n')
}

function assertNormalizedCoordinate(value: number, name: string): void {
  if (value < 0 || value > 1) {
    throw new RuntimeClientError('invalid_argument', `--${name} must be between 0 and 1`)
  }
}

function parseEmulatorGesturePoints(raw: string): EmulatorGesturePoint[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new RuntimeClientError('invalid_argument', '--points must be valid JSON')
  }
  const value =
    parsed && typeof parsed === 'object' && 'points' in parsed
      ? (parsed as { points?: unknown }).points
      : parsed
  if (!Array.isArray(value) || value.length < 2 || value.length > 64) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--points must be an array of 2 to 64 touch points'
    )
  }
  return value.map((point, index) => {
    if (!point || typeof point !== 'object') {
      throw new RuntimeClientError('invalid_argument', `gesture point ${index} must be an object`)
    }
    const candidate = point as Record<string, unknown>
    const type = candidate.type
    const edge = candidate.edge
    const x = candidate.x
    const y = candidate.y
    if (type !== 'begin' && type !== 'move' && type !== 'end') {
      throw new RuntimeClientError(
        'invalid_argument',
        `gesture point ${index} type must be begin, move, or end`
      )
    }
    if (typeof x !== 'number' || !Number.isFinite(x)) {
      throw new RuntimeClientError('invalid_argument', `gesture point ${index} x must be a number`)
    }
    if (typeof y !== 'number' || !Number.isFinite(y)) {
      throw new RuntimeClientError('invalid_argument', `gesture point ${index} y must be a number`)
    }
    assertNormalizedCoordinate(x, `points[${index}].x`)
    assertNormalizedCoordinate(y, `points[${index}].y`)
    if (
      edge !== undefined &&
      (typeof edge !== 'number' || !Number.isInteger(edge) || edge < 0 || edge > 4)
    ) {
      throw new RuntimeClientError(
        'invalid_argument',
        `gesture point ${index} edge must be an integer between 0 and 4`
      )
    }
    return edge === undefined ? { type, x, y } : { type, x, y, edge }
  })
}

type EmulatorTarget = Awaited<ReturnType<typeof getEmulatorCommandTarget>>

/** A command that acts on one device: resolves it, calls `method` with its own flags, prints. */
function deviceCommand(
  method: string,
  describe: (
    context: Parameters<CommandHandler>[0],
    target: EmulatorTarget
  ) => { params?: Record<string, unknown>; format: (result: unknown) => string }
): CommandHandler {
  return async (context) => {
    const { flags, client, cwd, json } = context
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const { params, format } = describe(context, target)
    const result = await client.call(method, {
      ...params,
      device: target.device,
      emulator: target.emulator,
      worktree: target.worktree
    })
    printResult(result, json, format)
  }
}

function formatJson(value: unknown): string {
  return JSON.stringify(value, null, 2)
}

function stoppedDevice(result: unknown, target: EmulatorTarget): string {
  return (result as EmulatorKillResult).deviceUdid || target.device || 'emulator'
}

export const EMULATOR_HANDLERS: Record<string, CommandHandler> = {
  'emulator list': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const res = await client.call('emulator.list', { worktree: target.worktree })
    printResult(res, json, formatJson)
  },
  'emulator devices': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const res = await client.call('emulator.listDevices', { worktree: target.worktree })
    printResult(res, json, formatEmulatorDevices)
  },
  'emulator attach': async ({ flags, client, cwd, json }) => {
    const target = await getEmulatorCommandTarget(flags, cwd, client)
    const device = getOptionalStringFlag(flags, 'device')
    const focus = flags.get('focus') === true
    // Why: attach may cold-boot or recycle a wedged simulator (shutdown + boot +
    // helper restart), which can legitimately exceed the 60s default budget.
    const res = await client.call(
      'emulator.attach',
      { device, worktree: target.worktree, focus },
      { timeoutMs: EMULATOR_ATTACH_RPC_TIMEOUT_MS }
    )
    printResult(res, json, (r: unknown) => {
      const result = r as EmulatorAttachResult
      const info = result.info ?? result
      const udid = info?.deviceUdid || device || 'default emulator'
      const stream = info?.streamUrl
      return `Attached to ${udid}${stream ? ` (preview: ${stream})` : ''}`
    })
  },
  'emulator tap': deviceCommand('emulator.tap', ({ flags }) => {
    const x = getRequiredFiniteNumber(flags, 'x')
    const y = getRequiredFiniteNumber(flags, 'y')
    assertNormalizedCoordinate(x, 'x')
    assertNormalizedCoordinate(y, 'y')
    return { params: { x, y }, format: () => `Tapped (${x}, ${y})` }
  }),
  'emulator type': deviceCommand('emulator.type', ({ flags }) => ({
    params: { text: getRequiredStringFlag(flags, 'text') },
    format: () => 'Typed text'
  })),
  'emulator gesture': deviceCommand('emulator.gesture', ({ flags }) => {
    const points = parseEmulatorGesturePoints(getRequiredStringFlag(flags, 'points'))
    return { params: { points }, format: () => `Sent gesture with ${points.length} points` }
  }),
  'emulator button': deviceCommand('emulator.button', ({ flags }) => {
    const name = getRequiredStringFlag(flags, 'name')
    return { params: { name }, format: () => `Pressed ${name}` }
  }),
  'emulator rotate': deviceCommand('emulator.rotate', ({ flags }) => {
    const orientation = getRequiredStringFlag(flags, 'orientation')
    return { params: { orientation }, format: () => `Rotated ${orientation}` }
  }),
  'emulator exec': deviceCommand('emulator.exec', ({ flags }) => ({
    params: { command: getRequiredStringFlag(flags, 'command') },
    format: (result) => (typeof result === 'string' ? result : formatJson(result))
  })),
  'emulator kill': deviceCommand('emulator.kill', (_context, target) => ({
    format: (result) => `Killed ${stoppedDevice(result, target)}`
  })),
  'emulator shutdown': deviceCommand('emulator.shutdown', (_context, target) => ({
    format: (result) => `Shut down ${stoppedDevice(result, target)}`
  })),
  'emulator install': deviceCommand('emulator.install', ({ flags, client, cwd }) => {
    const path = resolveRepoPathArgument(
      getRequiredStringFlag(flags, 'path'),
      cwd,
      client.isRemote,
      'Remote emulator install'
    )
    return {
      params: { path, reinstall: flags.get('reinstall') === true },
      format: () => `Installed ${path}`
    }
  }),
  'emulator launch': deviceCommand('emulator.launch', ({ flags }) => {
    const packageName = getRequiredStringFlag(flags, 'package')
    return {
      params: { package: packageName, activity: getOptionalStringFlag(flags, 'activity') },
      format: () => `Launched ${packageName}`
    }
  }),
  'emulator permissions': deviceCommand('emulator.permissions', ({ flags }) => {
    const { op, packageName, permission } = parseEmulatorPermissionRequest(flags)
    return {
      params: { op, package: packageName, permission },
      format: () => (op === 'reset' ? 'Reset runtime permissions' : `${op} ${packageName}`)
    }
  }),
  'emulator ax': deviceCommand('emulator.ax', () => ({ format: formatJson })),
  'emulator logcat': deviceCommand('emulator.logcat', ({ flags }) => ({
    params: { lines: getOptionalPositiveIntegerFlag(flags, 'lines') },
    format: formatLogcat
  }))
}
