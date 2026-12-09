import { rm } from 'node:fs/promises'
import { runProcess } from '@quirky/process-host'
import { durableWriteTempPath, renameDurable, writeTempFileDurable } from '../durable-file-write'

const MAX_SAMPLE_BYTES = 2 * 1024 * 1024

export async function captureNativeHangSample(
  pid: number,
  markerPath: string,
  signal: AbortSignal
): Promise<void> {
  // Never combine raw process samples with shared breadcrumbs or crash reports.
  const samplePath = `${markerPath}.sample.txt`
  const result = await runProcess({
    program: '/usr/bin/sample',
    args: [String(pid), '1', '10', '-file', '/dev/stdout'],
    timeoutMs: 10_000,
    maxOutputBytes: MAX_SAMPLE_BYTES,
    killOnOutputLimit: true,
    signal
  })
  if (
    result.code !== 0 ||
    result.timedOut ||
    result.outputTruncated ||
    signal.aborted ||
    !result.stdout
  ) {
    return
  }
  const tempPath = durableWriteTempPath(samplePath)
  try {
    await writeTempFileDurable(tempPath, result.stdout, 0o600)
    if (!signal.aborted) {
      await renameDurable(tempPath, samplePath)
    }
  } finally {
    await rm(tempPath, { force: true }).catch(() => {})
  }
}
