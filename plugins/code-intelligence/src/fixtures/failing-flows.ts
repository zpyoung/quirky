/** A checkout with telemetry nobody waits for, and a charge that is undone when it fails. */
export const CHECKOUT = {
  'src/checkout.ts': `import { loadCart } from './cart'
import { charge, releaseStock, reserveStock } from './payments'
import { sendReceipt } from './receipt'
import { track } from './telemetry'

export async function checkout(userId: string) {
  void track('checkout')
  const cart = await loadCart(userId)
  await reserveStock(cart.id)
  try {
    await charge(cart.id)
  } catch {
    await releaseStock(cart.id)
    return { paid: false }
  }
  await sendReceipt(userId)
  return { paid: true }
}
`,
  'src/cart.ts': `import { carts } from 'cart-service'
export async function loadCart(userId: string) {
  return carts.load(userId)
}
`,
  'src/payments.ts': `import { gateway } from 'payment-gateway'
export async function reserveStock(id: string) {
  await gateway.reserve(id)
}
export async function charge(id: string) {
  await gateway.charge(id)
}
export async function releaseStock(id: string) {
  await gateway.release(id)
}
`,
  'src/receipt.ts': `import { mail } from 'mail'
export async function sendReceipt(userId: string) {
  await mail.send(userId)
}
`,
  'src/telemetry.ts': `import { events } from 'telemetry'
export async function track(name: string) {
  await events.send(name)
}
`
}

const WORKER_HOST = `import { relay } from 'ssh-relay'
export const workers = {
  async connect(hostId: string) {
    return relay.connect(hostId)
  },
  async start(input: { runId: string; operationId: string }) {
    return relay.request('worker.start', input)
  },
  async observe(runId: string) {
    return relay.request('worker.status', runId)
  }
}
`
const RUN_STORE = `const rows = new Map<string, string>()
export const runs = {
  markStarting(runId: string) {
    rows.set(runId, 'starting')
  },
  commit(runId: string, sessionId: string) {
    rows.set(runId, sessionId)
  },
  markUnverifiable(runId: string) {
    rows.set(runId, 'unverifiable')
  }
}
`

/** A Pipeline stage in the shape of stage-launch.ts, on a host that is reached over SSH. */
export const PIPELINE_STAGE = {
  'src/worker-host.ts': WORKER_HOST,
  'src/run-store.ts': RUN_STORE,
  'src/stage-launch.ts': `import { runs } from './run-store'
import { workers } from './worker-host'

export async function launchStage(run: { runId: string; hostId: string; operationId: string }) {
  runs.markStarting(run.runId)
  await workers.connect(run.hostId).catch(() => {
    throw new Error('scope_unreachable')
  })
  const worker = await workers.start(run)
  runs.commit(run.runId, worker.sessionId)
}
`,
  'src/engine.ts': `import { runs } from './run-store'
import { launchStage } from './stage-launch'
import { workers } from './worker-host'

export async function advance(run: { runId: string; hostId: string; operationId: string }) {
  try {
    await launchStage(run)
  } catch {
    runs.markUnverifiable(run.runId)
    return
  }
  await workers.observe(run.runId)
}
`
}

/** A launch that is asked for again when no answer came, with two limits that mean two things. */
export const RETRIED_LAUNCH = {
  'src/worker-host.ts': WORKER_HOST,
  'src/run-store.ts': RUN_STORE,
  'src/launch.ts': `import { runs } from './run-store'
import { workers } from './worker-host'

const MAX_ATTEMPTS = 3
const MAX_DELAY_MS = 5000

export async function launch(runId: string, operationId: string) {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    runs.markStarting(runId)
    try {
      const worker = await workers.start({ runId, operationId })
      runs.commit(runId, worker.sessionId)
      return
    } catch {
      await sleep(Math.min(250 * 2 ** attempt, MAX_DELAY_MS))
    }
  }
  runs.markUnverifiable(runId)
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
`
}

/** The same launch behind a channel, so that the explorer can lead to it. */
export const LAUNCH_APP = {
  ...RETRIED_LAUNCH,
  'src/main/ipc/runs.ts': `import { ipcMain } from 'electron'
import { launch } from '../../launch'

export function registerRuns() {
  ipcMain.handle('runs:launch', (_event, runId: string, operationId: string) =>
    launch(runId, operationId)
  )
}
`
}
