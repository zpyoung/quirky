import { runProcess } from '@quirky/process-host'

/** The machine-wide allocation limit, not the number of free PTYs. */
export async function probeSystemPtyLimit(): Promise<number | null> {
  if (process.platform !== 'darwin') {
    return null
  }
  try {
    const result = await runProcess({
      program: '/usr/sbin/sysctl',
      args: ['-n', 'kern.tty.ptmx_max'],
      timeoutMs: 1_000,
      maxOutputBytes: 1024
    })
    const text = result.stdout.trim()
    const value = Number(text)
    return result.code === 0 &&
      !result.timedOut &&
      !result.outputTruncated &&
      /^\d+$/.test(text) &&
      Number.isSafeInteger(value) &&
      value > 0
      ? value
      : null
  } catch {
    return null
  }
}
