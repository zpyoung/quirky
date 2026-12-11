import { spawnProcess } from '@quirky/process-host'
import { execFileSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { expect } from 'vitest'
import { z } from 'zod'
import { hostStatusSchema } from '../../mobile/src/transport/host-status-reply-schema'
import type { RpcResponse } from '../../mobile/src/transport/types'
import { fixtureFolder, fixtureGroup } from '../../src/main/issues/issues-fixtures'
import { killChildAndWait } from '../../src/main/quirkyd/quirkyd-daemon-teardown-fixture'
import { getDefaultPersistedState } from '../../src/shared/constants'
import { MOBILE_ISSUES_RUNTIME_CAPABILITY } from '../../src/shared/mobile-runtime-capabilities'
import { decodePairingOffer, type PairingOffer } from '../../src/shared/pairing'
import { QUIRKYD_SERVER_ENTRY_FILENAME } from '../../src/shared/quirkyd-artifacts'
import type { RuntimeRpcResponse } from '../../src/shared/runtime-rpc-envelope'
import { isHeadlessPairedRuntimeServeReadyLine } from '../../tests/e2e/helpers/headless-paired-runtime-serve-readiness'
import { packagedNodeRuntimePath } from './build-quirkyd-node.mjs'
import { currentTarget } from './server-build-target.mjs'

const FOLDER = 'paired-notes'
const OUTSIDE = 'outside-notes'
export const TARGET = { project: `folder:${FOLDER}` }
export const OUTSIDE_TARGET = { project: `folder:${OUTSIDE}` }
export const slot = resolve('out/quirkyd')

const readySchema = z.object({
  runtimeId: z.string().min(1),
  boundEndpoint: z.string(),
  advertisedEndpoint: z.string(),
  pairing: z.object({
    available: z.literal(true),
    scope: z.literal('mobile'),
    endpoint: z.string(),
    url: z.string(),
    deviceId: z.string().min(1),
    webClientUrl: z.null()
  })
})

async function readStartupOffer(child: ChildProcessWithoutNullStreams) {
  child.stderr.resume()
  await once(child, 'spawn')
  const lines = createInterface({ input: child.stdout })
  const timer = setTimeout(() => lines.close(), 45_000)
  try {
    for await (const line of lines) {
      if (isHeadlessPairedRuntimeServeReadyLine(line)) {
        const ready = readySchema.safeParse(JSON.parse(line))
        if (!ready.success) {
          throw new Error(
            `Startup readiness did not carry a mobile offer: ${ready.error.issues.map(({ path }) => path.join('.')).join(', ')}`
          )
        }
        return ready.data
      }
    }
    throw new Error(`No quirkyd readiness (exit=${child.exitCode}, signal=${child.signalCode})`)
  } finally {
    lines.close()
    clearTimeout(timer)
    child.stdout.resume()
  }
}

type Phase = 'preboot' | 'before-pairing' | 'paired' | 'before-render' | 'rendered'
type Checkpoint = Phase | `replacement-${'preboot' | 'before-pairing' | 'paired'}`

async function namespaceCheck() {
  const runnerNetns = process.env.QUIRKY_ISSUES_OUTER_NETNS
  const directory = process.env.QUIRKY_ISSUES_CHECKPOINT_DIR
  if (
    process.platform !== 'linux' ||
    !runnerNetns ||
    !directory ||
    !process.getuid?.() ||
    (await readlink('/proc/self/ns/net')) === runnerNetns
  ) {
    throw new Error('Paired Issues requires the fixed hosted loopback-only namespace')
  }
  return (phase: Checkpoint, pid = 0, port = '0') => {
    execFileSync(
      '/usr/bin/timeout',
      [
        '20s',
        '/bin/bash',
        'config/scripts/mobile-issues-contained-netns.sh',
        'checkpoint',
        phase,
        directory,
        runnerNetns,
        String(pid),
        port
      ],
      { stdio: ['ignore', 'inherit', 'inherit'] }
    )
  }
}

async function seedCatalog(profile: string, scratch: string) {
  const state = getDefaultPersistedState(homedir())
  const group = fixtureGroup('paired-test-group', 'Paired fixture', null)
  state.projectGroups = [group]
  state.folderWorkspaces = await Promise.all(
    [
      fixtureFolder(FOLDER, 'A Paired Notes', group.id),
      fixtureFolder(OUTSIDE, 'Z Outside Notes', group.id)
    ].map(async (folder) => {
      const folderPath = join(scratch, folder.id)
      await mkdir(folderPath)
      return { ...folder, folderPath }
    })
  )
  state.settings = { ...state.settings, agentStatusHooksEnabled: false }
  await mkdir(profile, { mode: 0o700 })
  await writeFile(join(profile, 'quirky-data.json'), JSON.stringify(state), { mode: 0o600 })
}

export function requirePairedStatus(
  reply: RpcResponse | RuntimeRpcResponse<unknown>,
  runtimeId: string
) {
  if (!reply.ok) {
    throw new Error('Paired status.get failed')
  }
  expect(reply._meta?.runtimeId).toBe(runtimeId)
  const status = hostStatusSchema.parse(reply.result)
  expect(status.deviceScope).toBe('mobile')
  expect(status.capabilities).toContain(MOBILE_ISSUES_RUNTIME_CAPABILITY)
  return status
}

type Owner = {
  profile: string
  runtimeId: string
  deviceId: string
  pairingUrl: string
  offer: PairingOffer
  checkpoint: (phase: 'paired' | 'before-render' | 'rendered') => void
}

export async function withPairedIssuesOwner<T>(
  kind: 'initial' | 'replacement',
  run: (owner: Owner) => Promise<T>
): Promise<T> {
  const checkNamespace = await namespaceCheck()
  const scratch = await mkdtemp(join(tmpdir(), 'issues-'))
  const profile = join(scratch, 'profile')
  await seedCatalog(profile, scratch)
  const replacement = kind === 'replacement'
  checkNamespace(replacement ? 'replacement-preboot' : 'preboot')
  const child = spawnProcess({
    program: packagedNodeRuntimePath(slot, currentTarget()),
    args: [
      join(slot, QUIRKYD_SERVER_ENTRY_FILENAME),
      '--bind',
      '0.0.0.0',
      '--port',
      '0',
      '--pairing-address',
      '127.0.0.1',
      '--mobile-pairing',
      '--refuse-public',
      '--require-e2ee-v2',
      '--json'
    ],
    cwd: scratch,
    env: {
      NODE_ENV: 'production',
      PATH: process.env.PATH,
      LANG: process.env.LANG,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
      XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
      GIT_CONFIG_NOSYSTEM: '1',
      QUIRKY_USER_DATA: profile,
      QUIRKY_BACKGROUND_LAUNCH: '1'
    },
    timeoutMs: null
  })
  try {
    const ready = await readStartupOffer(child)
    const port = /^ws:\/\/0\.0\.0\.0:([1-9]\d{0,4})$/.exec(ready.boundEndpoint)?.[1]
    const pid = child.pid
    if (!port || Number(port) > 65535 || !pid) {
      throw new Error('Source-built quirkyd did not publish the expected bound endpoint and PID')
    }
    const advertised = `ws://127.0.0.1:${port}`
    if (ready.advertisedEndpoint !== advertised || ready.pairing.endpoint !== advertised) {
      throw new Error('Readiness did not advertise only the observed port on loopback')
    }
    checkNamespace(replacement ? 'replacement-before-pairing' : 'before-pairing', pid, port)
    const offer = (() => {
      try {
        return decodePairingOffer(ready.pairing.url)
      } catch {
        throw new Error('Invalid startup pairing offer')
      }
    })()
    if (
      offer.scope !== 'mobile' ||
      offer.endpoint !== advertised ||
      offer.pairedDeviceId !== ready.pairing.deviceId ||
      offer.relay !== undefined
    ) {
      throw new Error('Startup offer is not a direct loopback mobile offer for this owner')
    }
    return await run({
      profile,
      runtimeId: ready.runtimeId,
      deviceId: ready.pairing.deviceId,
      pairingUrl: ready.pairing.url,
      offer,
      checkpoint: (phase) =>
        checkNamespace(replacement && phase === 'paired' ? 'replacement-paired' : phase, pid, port)
    })
  } finally {
    if (child.pid) {
      await killChildAndWait(child)
    }
  }
}
