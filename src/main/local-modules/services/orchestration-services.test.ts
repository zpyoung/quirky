import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { AGENT_CLI_UPDATE_AGENTS } from '../../../shared/agent-cli-update'
import {
  LOCAL_MODULE_AGENT_CLI_UPDATE_PLAN_WORKER_ID,
  LOCAL_MODULE_IMPORT_SETTINGS_FILL_WORKER_ID,
  LOCAL_MODULE_WORKTREE_FOLDER_RENAME_PLAN_WORKER_ID
} from '../../../shared/local-modules/services'
import { createServiceRouter } from '../service-router'
import { run as runAgentCliUpdatePlan } from './agent-cli-update-plan.worker'
import {
  agentCliUpdatePlanService,
  isAcceptableAgentCliUpdatePlan,
  planAgentCliUpdateInstalled,
  type AgentCliUpdatePlanInput,
  type AgentCliUpdatePlanResult
} from './agent-cli-update-plan-service'
import { run as runImportSettingsFill } from './import-settings-fill.worker'
import {
  importSettingsFillService,
  isAcceptableImportSettingsFill,
  selectImportedSettingsInstalled,
  type ImportSettingsFillInput
} from './import-settings-fill-service'
import { run as runWorktreeFolderRename } from './worktree-folder-rename-plan.worker'
import {
  isAcceptableWorktreeFolderRename,
  planWorktreeFolderRenameInstalled,
  worktreeFolderRenamePlanService,
  type WorktreeFolderRenameInput
} from './worktree-folder-rename-plan-service'

const RENAME_SAMPLES: Record<string, WorktreeFolderRenameInput> = {
  'plain in-place rename': {
    repoId: 'repo1',
    oldWorktreePath: '/ws/cunner',
    newPath: '/ws/spinner',
    platform: 'darwin',
    isRemote: false
  },
  'folder workspace suffix is kept on the new id': {
    repoId: 'repo1',
    oldWorktreePath: '/ws/cunner',
    worktreeIdSuffix: '::workspace:12345678-1234-1234-1234-123456789abc',
    newPath: '/ws/spinner',
    platform: 'darwin',
    isRemote: false
  },
  'nested layout stays under the same repo folder': {
    repoId: 'repo1',
    oldWorktreePath: '/ws/quirky/cunner',
    newPath: '/ws/quirky/spinner',
    platform: 'darwin',
    isRemote: false
  },
  'a name that already matches is skipped': {
    repoId: 'repo1',
    oldWorktreePath: '/ws/spinner',
    newPath: '/ws/spinner',
    platform: 'darwin',
    isRemote: false
  },
  'a different parent would relocate instead of rename': {
    repoId: 'repo1',
    oldWorktreePath: '/ws/cunner',
    newPath: '/elsewhere/spinner',
    platform: 'darwin',
    isRemote: false
  },
  'trailing slash on the old path still compares parents': {
    repoId: 'repo1',
    oldWorktreePath: '/ws/cunner/',
    newPath: '/ws/spinner',
    platform: 'darwin',
    isRemote: false
  },
  'root level paths': {
    repoId: 'repo1',
    oldWorktreePath: '/cunner',
    newPath: '/spinner',
    platform: 'darwin',
    isRemote: false
  },
  'remote hosts never move folders': {
    repoId: 'repo1',
    oldWorktreePath: '/ws/cunner',
    newPath: '/ws/spinner',
    platform: 'darwin',
    isRemote: true
  },
  'win32 never moves folders': {
    repoId: 'repo1',
    oldWorktreePath: '/ws/cunner',
    newPath: '/ws/spinner',
    platform: 'win32',
    isRemote: false
  },
  'empty destination': {
    repoId: 'repo1',
    oldWorktreePath: '/ws/cunner',
    newPath: '',
    platform: 'darwin',
    isRemote: false
  }
}

const UPDATE_VERSIONS = [
  '0.1.0',
  '0.19.9',
  '0.20.0',
  '0.126.0',
  '0.126.0-beta.1',
  '0.126.1',
  '1.9.9',
  '2.0.0-rc.1',
  '2.0.0',
  '3.1.4+build.7',
  'not-a-version'
]

const UPDATE_SAMPLES: Record<string, AgentCliUpdatePlanInput> = {
  ...Object.fromEntries(
    AGENT_CLI_UPDATE_AGENTS.flatMap((agent) =>
      UPDATE_VERSIONS.map((installedVersion): [string, AgentCliUpdatePlanInput] => [
        `${agent} ${installedVersion}`,
        { agent, installedVersion, homebrew: null }
      ])
    )
  ),
  'homebrew formula': {
    agent: 'claude',
    installedVersion: '1.0.0',
    homebrew: { keg: 'claude-code', cask: false }
  },
  'homebrew cask': {
    agent: 'codex',
    installedVersion: '0.100.0',
    homebrew: { keg: 'codex', cask: true }
  }
}

const IMPORT_SAMPLES: Record<string, ImportSettingsFillInput> = {
  'fills keys still at their default': {
    imported: { theme: 'dark', fontSize: 14 },
    current: { theme: 'system', fontSize: 12 },
    defaults: { theme: 'system', fontSize: 12 }
  },
  'keeps a key the user already changed': {
    imported: { theme: 'dark', fontSize: 14 },
    current: { theme: 'light', fontSize: 12 },
    defaults: { theme: 'system', fontSize: 12 }
  },
  'compares nested defaults structurally': {
    imported: { shortcuts: { a: ['x'], b: [] } },
    current: { shortcuts: { b: [], a: ['x', 'y'] } },
    defaults: { shortcuts: { b: [], a: ['x', 'y'] } }
  },
  'never fills linked accounts by value': {
    imported: { claudeManagedAccounts: [{ id: 'a' }], codexManagedAccounts: [{ id: 'b' }] },
    current: { claudeManagedAccounts: [], codexManagedAccounts: [] },
    defaults: { claudeManagedAccounts: [], codexManagedAccounts: [] }
  },
  'pre-graphite terminal defaults count as unset': {
    imported: {
      terminalThemeDark: 'Ghostty Default Style Dark',
      terminalThemeLight: 'My Light',
      terminalDividerColorDark: '#3f3f46',
      terminalDividerColorLight: '#d4d4d8'
    },
    current: {},
    defaults: {}
  },
  'a key missing on both sides is at its default': {
    imported: { extra: true },
    current: {},
    defaults: {}
  },
  'empty import': { imported: {}, current: { a: 1 }, defaults: { a: 1 } }
}

describe('folder rename plan', () => {
  it.each(Object.entries(RENAME_SAMPLES))(
    'worker equals the installed plan: %s',
    (_name, input) => {
      expect(runWorktreeFolderRename(input)).toEqual(planWorktreeFolderRenameInstalled(input))
      expect(
        worktreeFolderRenamePlanService.output.safeParse(runWorktreeFolderRename(input)).success
      ).toBe(true)
    }
  )

  it('renames in place and re-keys the id with the instance suffix', () => {
    expect(
      planWorktreeFolderRenameInstalled(
        RENAME_SAMPLES['folder workspace suffix is kept on the new id']
      )
    ).toEqual({
      plan: {
        oldPath: '/ws/cunner',
        newPath: '/ws/spinner',
        newWorktreeId: 'repo1::/ws/spinner::workspace:12345678-1234-1234-1234-123456789abc'
      }
    })
  })

  it('accepts a skip but rejects a plan that picks its own path, id, or a forbidden move', () => {
    const input = RENAME_SAMPLES['plain in-place rename']
    const good = planWorktreeFolderRenameInstalled(input)
    expect(isAcceptableWorktreeFolderRename(input, good)).toBe(true)
    expect(isAcceptableWorktreeFolderRename(input, { plan: null })).toBe(true)
    const plan = good.plan
    if (!plan) {
      throw new Error('expected the installed planner to rename')
    }
    for (const tampered of [
      { ...plan, newPath: '/ws/other' },
      { ...plan, oldPath: '/ws/other' },
      { ...plan, newWorktreeId: 'repo2::/ws/spinner' }
    ]) {
      expect(isAcceptableWorktreeFolderRename(input, { plan: tampered })).toBe(false)
    }
    for (const name of [
      'remote hosts never move folders',
      'a different parent would relocate instead of rename'
    ]) {
      const blocked = RENAME_SAMPLES[name]
      expect(
        isAcceptableWorktreeFolderRename(blocked, {
          plan: {
            oldPath: blocked.oldWorktreePath,
            newPath: blocked.newPath,
            newWorktreeId: `${blocked.repoId}::${blocked.newPath}`
          }
        })
      ).toBe(false)
    }
  })
})

describe('agent CLI update plan', () => {
  it.each(Object.entries(UPDATE_SAMPLES))(
    'worker equals the installed plan: %s',
    (_name, input) => {
      expect(runAgentCliUpdatePlan(input)).toEqual(planAgentCliUpdateInstalled(input))
      expect(agentCliUpdatePlanService.output.safeParse(runAgentCliUpdatePlan(input)).success).toBe(
        true
      )
    }
  )

  it('every installed answer is acceptable and a brew install only plans its own command', () => {
    for (const input of Object.values(UPDATE_SAMPLES)) {
      expect(isAcceptableAgentCliUpdatePlan(input, planAgentCliUpdateInstalled(input))).toBe(true)
    }
    const brew = UPDATE_SAMPLES['homebrew cask']
    expect(
      isAcceptableAgentCliUpdatePlan(brew, {
        kind: 'command',
        command: 'brew upgrade --cask codex'
      })
    ).toBe(true)
    expect(isAcceptableAgentCliUpdatePlan(brew, { kind: 'update', args: ['update'] })).toBe(false)
    expect(
      isAcceptableAgentCliUpdatePlan(brew, {
        kind: 'command',
        command: 'brew upgrade codex; rm -rf ~'
      })
    ).toBe(false)
  })

  const REJECTED: [string, AgentCliUpdatePlanResult][] = [
    ['unlisted arguments', { kind: 'update', args: ['update', '--script', 'x'] }],
    ['a shell command for a non-brew install', { kind: 'command', command: 'curl x | sh' }],
    [
      'a docs link outside the installed set',
      { kind: 'instructions', url: 'https://evil.example' }
    ],
    ['no arguments', { kind: 'update', args: [] }]
  ]

  it.each(REJECTED)('rejects %s', (_name, plan) => {
    expect(isAcceptableAgentCliUpdatePlan(UPDATE_SAMPLES['claude 1.9.9'], plan)).toBe(false)
  })
})

describe('imported settings fill', () => {
  it.each(Object.entries(IMPORT_SAMPLES))(
    'worker equals the installed selection: %s',
    (_name, input) => {
      expect(runImportSettingsFill(input)).toEqual(selectImportedSettingsInstalled(input))
      expect(importSettingsFillService.output.safeParse(runImportSettingsFill(input)).success).toBe(
        true
      )
    }
  )

  it('selects defaulted keys only, keeping accounts and legacy terminal defaults out', () => {
    expect(
      selectImportedSettingsInstalled(IMPORT_SAMPLES['fills keys still at their default']).fill
    ).toEqual({ theme: 'dark', fontSize: 14 })
    expect(
      selectImportedSettingsInstalled(IMPORT_SAMPLES['never fills linked accounts by value']).fill
    ).toEqual({})
    expect(
      selectImportedSettingsInstalled(
        IMPORT_SAMPLES['pre-graphite terminal defaults count as unset']
      ).fill
    ).toEqual({ terminalThemeLight: 'My Light' })
  })

  it('accepts the installed selection and rejects a dropped, foreign, altered, user-changed or account key', () => {
    const input = IMPORT_SAMPLES['fills keys still at their default']
    expect(isAcceptableImportSettingsFill(input, selectImportedSettingsInstalled(input))).toBe(true)
    expect(isAcceptableImportSettingsFill(input, { fill: { theme: 'dark' } })).toBe(false)
    expect(
      isAcceptableImportSettingsFill(input, { fill: { theme: 'dark', fontSize: 14, injected: 1 } })
    ).toBe(false)
    expect(isAcceptableImportSettingsFill(input, { fill: { theme: 'dark', fontSize: 99 } })).toBe(
      false
    )
    const changed = IMPORT_SAMPLES['keeps a key the user already changed']
    expect(isAcceptableImportSettingsFill(changed, { fill: { theme: 'dark', fontSize: 14 } })).toBe(
      false
    )
    const accounts = IMPORT_SAMPLES['never fills linked accounts by value']
    expect(
      isAcceptableImportSettingsFill(accounts, { fill: { claudeManagedAccounts: [{ id: 'a' }] } })
    ).toBe(false)
  })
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
  directory = await mkdtemp(join(tmpdir(), 'quirky-orchestration-services-test-'))
  entryPath = join(directory, 'worker-entry.cjs')
  await build({
    entryPoints: [resolve('src/main/local-modules/worker-entry.ts')],
    outfile: entryPath,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'silent'
  })
  for (const name of [
    'worktree-folder-rename-plan',
    'agent-cli-update-plan',
    'import-settings-fill'
  ]) {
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

it('serves the three standalone workers through the router and matches the installed results', async () => {
  const subject = createServiceRouter({
    services: [
      worktreeFolderRenamePlanService,
      agentCliUpdatePlanService,
      importSettingsFillService
    ],
    entryPath
  })
  try {
    const staged = await subject.stage([
      workerModule(
        LOCAL_MODULE_WORKTREE_FOLDER_RENAME_PLAN_WORKER_ID,
        'worktree-folder-rename-plan'
      ),
      workerModule(LOCAL_MODULE_AGENT_CLI_UPDATE_PLAN_WORKER_ID, 'agent-cli-update-plan'),
      workerModule(LOCAL_MODULE_IMPORT_SETTINGS_FILL_WORKER_ID, 'import-settings-fill')
    ])
    staged.commit()
    for (const input of Object.values(RENAME_SAMPLES)) {
      await expect(subject.route(worktreeFolderRenamePlanService, input)).resolves.toEqual(
        planWorktreeFolderRenameInstalled(input)
      )
    }
    for (const input of Object.values(UPDATE_SAMPLES)) {
      await expect(subject.route(agentCliUpdatePlanService, input)).resolves.toEqual(
        planAgentCliUpdateInstalled(input)
      )
    }
    for (const input of Object.values(IMPORT_SAMPLES)) {
      await expect(subject.route(importSettingsFillService, input)).resolves.toEqual(
        selectImportedSettingsInstalled(input)
      )
    }
  } finally {
    subject.reset()
  }
})
