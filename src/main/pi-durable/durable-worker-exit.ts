import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  isProvenAliveProbe,
  type AgentSessionOwnerProbe
} from '../../shared/agent-session-lease-adjudication'
import { isDefinitiveAbsence } from '../../shared/definitive-filesystem-absence'
import { probeAgentSessionProcessIdentity } from '../runtime/agent-session-process-identity-probe'
import { areSelfNamedProcessesRunning } from '../runtime/self-named-process'
import type { PiDurableSessionStorage } from './durable-session-storage'

const PROCESS_FILE = 'worker-process.json'
const PROBE_INTERVAL_MS = 100
/** A worker has nothing to finish on SIGTERM: whatever it saved is saved. */
const PROBES = { SIGTERM: 20, SIGKILL: 20 } as const

const workerProcessSchema = z.object({
  pid: z.number().int().positive(),
  startedAt: z.number(),
  /** The host that started it; a worker from outside a host, or from before it did, names none. */
  host: z.object({ pid: z.number().int().positive(), startedBy: z.number() }).nullish()
})
type WorkerProcess = z.infer<typeof workerProcessSchema>

/** The last worker that opened this session; null when none that names itself has. */
export async function readPiDurableWorkerProcess({
  directory
}: Pick<PiDurableSessionStorage, 'directory'>): Promise<WorkerProcess | null> {
  try {
    return workerProcessSchema.parse(
      JSON.parse(await readFile(join(directory, PROCESS_FILE), 'utf8'))
    )
  } catch (error) {
    // A file a power loss cut short names nobody, and then only the session's lock decides.
    if (isDefinitiveAbsence(error) || error instanceof SyntaxError || error instanceof z.ZodError) {
      return null
    }
    throw error
  }
}

/** Whether another host that still runs has this session, so its work is not this one's to start. */
export async function isPiDurableSessionElsewhere(
  storage: Pick<PiDurableSessionStorage, 'directory'>
): Promise<boolean> {
  const { host } = (await readPiDurableWorkerProcess(storage)) ?? {}
  if (!host || host.pid === process.pid) {
    return false
  }
  const [isRunning] = await areSelfNamedProcessesRunning([host])
  return isRunning
}

const probeWorker = ({ pid, startedAt }: WorkerProcess): Promise<AgentSessionOwnerProbe> =>
  probeAgentSessionProcessIdentity({
    identity: { hostId: '', pid, processStartTimeMs: startedAt, spawnToken: '' }
  })

/**
 * Sees the last worker of a session gone before the next one starts. This host holds the session's
 * lease by now, so one that still runs belongs to nobody: its host died, or was asleep while
 * another took over. It is stopped by its identity, never by a process id alone. Answers false
 * when it outlives that. One that cannot be told apart is left to the lock it holds.
 */
export async function provePiDurableWorkerExited(
  storage: Pick<PiDurableSessionStorage, 'directory'>
): Promise<boolean> {
  const worker = await readPiDurableWorkerProcess(storage)
  if (!worker) {
    return true
  }
  for (const signal of ['SIGTERM', 'SIGKILL'] as const) {
    if (!isProvenAliveProbe(await probeWorker(worker))) {
      return true
    }
    signalProcess(worker.pid, signal)
    for (let attempt = 0; attempt < PROBES[signal]; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, PROBE_INTERVAL_MS))
      if (!isProvenAliveProbe(await probeWorker(worker))) {
        return true
      }
    }
  }
  return false
}

function signalProcess(pid: number, signal: keyof typeof PROBES): void {
  try {
    process.kill(pid, signal)
  } catch {
    // Already gone, or another user's; the next probe tells.
  }
}
