import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { afterAll, beforeAll, expect, it } from 'vitest'
import {
  LOCAL_MODULE_AGENT_TRUST_PLAN_WORKER_ID,
  LOCAL_MODULE_FOLDER_WORKSPACE_ORDER_WORKER_ID,
  LOCAL_MODULE_TERMINAL_STARTUP_POLICY_WORKER_ID
} from '../../../shared/local-modules/services'
import { createServiceRouter } from '../service-router'
import { run as runAgentTrustPlan } from './agent-trust-plan.worker'
import {
  agentTrustPlanService,
  planAgentTrustInstalled,
  type AgentTrustPlanInput
} from './agent-trust-plan-service'
import { run as runFolderWorkspaceOrder } from './folder-workspace-order.worker'
import {
  folderWorkspaceOrderService,
  orderFolderWorkspacesInstalled,
  type FolderWorkspaceOrderInput
} from './folder-workspace-order-service'
import { run as runTerminalStartupPolicy } from './terminal-startup-policy.worker'
import {
  applyTerminalStartupPolicyInstalled,
  terminalStartupPolicyService,
  type TerminalStartupPolicyInput
} from './terminal-startup-policy-service'

const ORDER_SAMPLES: Record<string, FolderWorkspaceOrderInput> = {
  'root moves first and the rest are newest first': {
    rootId: 'root',
    rows: [
      { id: 'old', createdAt: 10, lastActivityAt: 900 },
      { id: 'root', createdAt: 1, lastActivityAt: 1 },
      { id: 'new', createdAt: 50, lastActivityAt: 60 }
    ]
  },
  'missing createdAt falls back to last activity': {
    rootId: 'root',
    rows: [
      { id: 'a', createdAt: 40, lastActivityAt: 1 },
      { id: 'b', lastActivityAt: 70 },
      { id: 'c', createdAt: 0, lastActivityAt: 99 }
    ]
  },
  'equal timestamps keep their input order': {
    rootId: 'root',
    rows: [
      { id: 'a', createdAt: 5, lastActivityAt: 5 },
      { id: 'b', createdAt: 5, lastActivityAt: 5 },
      { id: 'c', createdAt: 5, lastActivityAt: 5 }
    ]
  },
  'no root row present': {
    rootId: 'root',
    rows: [
      { id: 'a', createdAt: 1, lastActivityAt: 1 },
      { id: 'b', createdAt: 2, lastActivityAt: 2 }
    ]
  },
  'empty listing': { rootId: 'root', rows: [] }
}

const TRUST_SAMPLES: Record<string, AgentTrustPlanInput> = {
  'appends an untrusted workspace after existing entries': {
    kind: 'append-folder',
    workspacePath: '/work/new',
    trusted: [
      { path: '/work/a', canonicalPath: '/work/a' },
      { path: '/tmp/b', canonicalPath: '/private/tmp/b' }
    ]
  },
  'a symlinked entry that resolves to the workspace is already trusted': {
    kind: 'append-folder',
    workspacePath: '/private/tmp/b',
    trusted: [{ path: '/tmp/b', canonicalPath: '/private/tmp/b' }]
  },
  'empty trusted list': { kind: 'append-folder', workspacePath: '/work/new', trusted: [] },
  'cursor slug collapses separators and trims dashes': {
    kind: 'cursor-slug',
    workspacePath: '/Users/me/dev/my_repo.git//x'
  },
  'cursor slug of a path with only separators': { kind: 'cursor-slug', workspacePath: '/-/' }
}

const POLICY_SAMPLES: Record<string, TerminalStartupPolicyInput> = {
  'zsh with a startup command seeds both prompt guards': {
    shellPath: '/bin/zsh',
    hasStartupCommand: true,
    env: { PATH: '/usr/bin' }
  },
  'plain shell seeds only the wizard guard': {
    shellPath: '/opt/homebrew/bin/fish',
    hasStartupCommand: false,
    env: {}
  },
  'an env key slated for deletion is not seeded': {
    shellPath: '/bin/bash',
    hasStartupCommand: true,
    envToDelete: ['DISABLE_AUTO_UPDATE'],
    env: {}
  },
  'a value the user already set is preserved': {
    shellPath: '/bin/zsh',
    hasStartupCommand: true,
    env: { DISABLE_AUTO_UPDATE: 'false', POWERLEVEL9K_DISABLE_CONFIGURATION_WIZARD: '' }
  },
  'unsupported shell': { shellPath: '/bin/sh', hasStartupCommand: true, env: {} },
  'shell name is case folded and trailing slashes ignored': {
    shellPath: '/usr/local/bin/ZSH/',
    hasStartupCommand: false,
    env: {}
  },
  'windows style paths use their last segment': {
    shellPath: 'C:\\Program Files\\Git\\bin\\bash.exe',
    hasStartupCommand: false,
    env: {}
  },
  'bare drive-relative name': { shellPath: 'C:fish', hasStartupCommand: false, env: {} },
  'empty path': { shellPath: '', hasStartupCommand: false, env: {} }
}

it.each(Object.entries(ORDER_SAMPLES))(
  'folder order worker equals the installed ordering: %s',
  (_name, input) => {
    expect(runFolderWorkspaceOrder(input)).toEqual(orderFolderWorkspacesInstalled(input))
    expect(
      folderWorkspaceOrderService.output.safeParse(runFolderWorkspaceOrder(input)).success
    ).toBe(true)
  }
)

it('folder order puts the root first and sorts the rest newest first', () => {
  const { order } = orderFolderWorkspacesInstalled(
    ORDER_SAMPLES['root moves first and the rest are newest first']
  )
  expect(order).toEqual([1, 2, 0])
})

it('folder order output schema rejects a repeated row index', () => {
  expect(folderWorkspaceOrderService.output.safeParse({ order: [0, 0] }).success).toBe(false)
})

it.each(Object.entries(TRUST_SAMPLES))(
  'agent trust worker equals the installed plan: %s',
  (_name, input) => {
    expect(runAgentTrustPlan(input)).toEqual(planAgentTrustInstalled(input))
    expect(agentTrustPlanService.output.safeParse(runAgentTrustPlan(input)).success).toBe(true)
  }
)

it('agent trust leaves the list alone when the canonical workspace is already trusted', () => {
  expect(
    planAgentTrustInstalled(
      TRUST_SAMPLES['a symlinked entry that resolves to the workspace is already trusted']
    )
  ).toEqual({ kind: 'append-folder', add: false, next: ['/tmp/b'] })
})

it.each(Object.entries(POLICY_SAMPLES))(
  'terminal policy worker equals the installed policy: %s',
  (_name, input) => {
    expect(runTerminalStartupPolicy(input)).toEqual(applyTerminalStartupPolicyInstalled(input))
    expect(
      terminalStartupPolicyService.output.safeParse(runTerminalStartupPolicy(input)).success
    ).toBe(true)
  }
)

it('terminal policy does not mutate the supplied env', () => {
  const input = { shellPath: '/bin/zsh', hasStartupCommand: true, env: { A: '1' } }
  applyTerminalStartupPolicyInstalled(input)
  expect(input.env).toEqual({ A: '1' })
})

let directory: string | undefined
let entryPath: string
const bodies = new Map<string, string>()

async function buildWorker(name: string): Promise<string> {
  const result = await build({
    entryPoints: [resolve(`src/main/local-modules/services/${name}.worker.ts`)],
    bundle: false,
    write: false,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent'
  })
  return result.outputFiles[0].text
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'quirky-more-services-test-'))
  entryPath = join(directory, 'worker-entry.cjs')
  await build({
    entryPoints: [resolve('src/main/local-modules/worker-entry.ts')],
    outfile: entryPath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent'
  })
  for (const name of ['folder-workspace-order', 'agent-trust-plan', 'terminal-startup-policy']) {
    bodies.set(name, await buildWorker(name))
  }
})

afterAll(async () => {
  if (directory) {
    await rm(directory, { recursive: true, force: true })
  }
})

function workerModule(id: string, name: string) {
  const body = bodies.get(name) ?? ''
  const hash = createHash('sha256').update(body).digest('hex')
  return {
    id,
    kind: 'worker' as const,
    imports: [],
    exports: ['run'],
    digest: hash,
    hash,
    body
  }
}

it('serves all three standalone workers through the router and matches the installed results', async () => {
  const subject = createServiceRouter({
    services: [folderWorkspaceOrderService, agentTrustPlanService, terminalStartupPolicyService],
    entryPath
  })
  try {
    const staged = await subject.stage([
      workerModule(LOCAL_MODULE_FOLDER_WORKSPACE_ORDER_WORKER_ID, 'folder-workspace-order'),
      workerModule(LOCAL_MODULE_AGENT_TRUST_PLAN_WORKER_ID, 'agent-trust-plan'),
      workerModule(LOCAL_MODULE_TERMINAL_STARTUP_POLICY_WORKER_ID, 'terminal-startup-policy')
    ])
    staged.commit()
    for (const input of Object.values(ORDER_SAMPLES)) {
      await expect(subject.route(folderWorkspaceOrderService, input)).resolves.toEqual(
        orderFolderWorkspacesInstalled(input)
      )
    }
    for (const input of Object.values(TRUST_SAMPLES)) {
      await expect(subject.route(agentTrustPlanService, input)).resolves.toEqual(
        planAgentTrustInstalled(input)
      )
    }
    for (const input of Object.values(POLICY_SAMPLES)) {
      await expect(subject.route(terminalStartupPolicyService, input)).resolves.toEqual(
        applyTerminalStartupPolicyInstalled(input)
      )
    }
  } finally {
    subject.reset()
  }
})
