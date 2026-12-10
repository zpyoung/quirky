import { STT_UTILITY_PROCESS_NAME } from '../speech/stt-worker-process'
import { USAGE_UTILITY_PROCESS_NAME } from '../usage/usage-service-protocol'

export type ProcessGoneSource = 'renderer' | 'child'
export type ExpectedTeardownScope = 'none' | 'renderer-reload' | 'app-shutdown'

const WINDOWS_CONTROL_TERMINATION_EXIT_CODES = new Set([0xc000013a, 0x40010004])
// Chromium's PID-namespace SIGTERM handler exits 241; waitpid reports 241 << 8.
const LINUX_NAMESPACE_SIGTERM_WAIT_STATUS = 0xf100
const RECOVERABLE_CHILD_PROCESS_TYPES = new Set(['gpu'])
const RECOVERABLE_UTILITY_SERVICE_NAMES = new Set([
  'audio.mojom.AudioService',
  'network.mojom.NetworkService',
  // Why: Windows media/screen capture can churn this Chromium utility without
  // taking down Quirky; prompting users for those child exits is noise.
  'video_capture.mojom.VideoCaptureService'
])
// Quirky's own utility processes whose exits the app already handles and reports in place.
const RECOVERABLE_QUIRKY_UTILITY_NAMES = new Set([
  STT_UTILITY_PROCESS_NAME,
  USAGE_UTILITY_PROCESS_NAME
])
const RECOVERABLE_CHILD_PROCESS_REASONS = new Set(['abnormal-exit', 'crashed', 'killed'])
const NON_RECOVERABLE_RENDERER_REASONS = new Set(['integrity-failure'])

/** Electron's child-process-gone names: a utility's mojo service, and its fork serviceName. */
export function childProcessNames(details: Record<string, unknown>): {
  serviceName?: string
  name?: string
} {
  return {
    serviceName: typeof details.serviceName === 'string' ? details.serviceName : undefined,
    name: typeof details.name === 'string' ? details.name : undefined
  }
}

function isWindowsControlTerminationExitCode(exitCode: number | null): boolean {
  if (exitCode === null) {
    return false
  }
  return WINDOWS_CONTROL_TERMINATION_EXIT_CODES.has(exitCode >>> 0)
}

function isRecoverableChildProcess({
  source,
  processType,
  serviceName,
  name,
  reason
}: {
  source: ProcessGoneSource
  processType?: string
  serviceName?: string
  name?: string
  reason: string
}): boolean {
  if (source !== 'child') {
    return false
  }
  const normalizedProcessType = processType?.toLowerCase()
  // Quirky handles every exit of its own utilities, including OOM and failed launches.
  if (
    normalizedProcessType === 'utility' &&
    name !== undefined &&
    RECOVERABLE_QUIRKY_UTILITY_NAMES.has(name)
  ) {
    return true
  }
  if (!RECOVERABLE_CHILD_PROCESS_REASONS.has(reason)) {
    return false
  }
  if (normalizedProcessType && RECOVERABLE_CHILD_PROCESS_TYPES.has(normalizedProcessType)) {
    return true
  }
  return (
    normalizedProcessType === 'utility' &&
    serviceName !== undefined &&
    RECOVERABLE_UTILITY_SERVICE_NAMES.has(serviceName)
  )
}

export function shouldRecordProcessGoneCrash({
  platform,
  source,
  processType,
  serviceName,
  name,
  reason,
  exitCode,
  expectedTeardown
}: {
  platform: NodeJS.Platform
  source: ProcessGoneSource
  processType?: string
  serviceName?: string
  name?: string
  reason: string
  exitCode: number | null
  expectedTeardown: ExpectedTeardownScope
}): boolean {
  // Why: GPU, Network Service, and Audio Service exits are recoverable Chromium
  // child-process churn; treating them as app crashes creates noisy user prompts.
  if (isRecoverableChildProcess({ source, processType, serviceName, name, reason })) {
    return false
  }
  // Why: Electron reports intentional reload/update/quit teardown as `killed`.
  // Real renderer OOMs and Chromium crashes should still reach crash reporting.
  if (reason !== 'killed') {
    return true
  }
  // Why: Electron reports expected Chromium teardown during reload/update as
  // `killed` + SIGTERM or Windows control termination statuses. Treat real
  // crash reasons as reportable, but skip these normal termination shapes.
  if (
    exitCode === 15 ||
    isWindowsControlTerminationExitCode(exitCode) ||
    (platform === 'linux' && exitCode === LINUX_NAMESPACE_SIGTERM_WAIT_STATUS)
  ) {
    return false
  }
  if (expectedTeardown === 'app-shutdown') {
    return false
  }
  return !(source === 'renderer' && expectedTeardown === 'renderer-reload')
}

export function shouldRecoverRendererAfterProcessGone({
  reason,
  expectedTeardown
}: {
  reason: string
  expectedTeardown: ExpectedTeardownScope
}): boolean {
  if (expectedTeardown === 'app-shutdown') {
    return false
  }
  // Why: an integrity failure means Chromium cannot trust the renderer, so a
  // reload cannot safely recover it. Launch failures can be transient and are
  // bounded by the caller's renderer-recovery circuit breaker.
  if (NON_RECOVERABLE_RENDERER_REASONS.has(reason)) {
    return false
  }
  return !(reason === 'killed' && expectedTeardown === 'renderer-reload')
}
