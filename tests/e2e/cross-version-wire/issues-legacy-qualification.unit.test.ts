import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../../../src/cli/dispatch'
import { RuntimeRpcFailureError } from '../../../src/cli/runtime/types'
import { fixtureCatalog, QUIRKY_KEY, QUIRKY_TARGET } from '../../../src/main/issues/issues-fixtures'
import { QuirkyRuntimeService } from '../../../src/main/runtime/quirky-runtime'
import type { ResolvedWorktree } from '../../../src/main/runtime/runtime-worktree-path-identity'
import type { RuntimeStore } from '../../../src/main/runtime/runtime-store-contract'
import { RpcDispatcher } from '../../../src/main/runtime/rpc/dispatcher'
import { issueLedgerUiAttestation } from '../../../src/main/runtime/rpc/ledger-ui-attestation'
import {
  clearIssuesHostModeCache,
  issuesCreate,
  issuesGet,
  issuesList,
  issuesUpdate
} from '../../../src/renderer/src/runtime/runtime-issues-client'
import { clearRuntimeCompatibilityCache } from '../../../src/renderer/src/runtime/runtime-rpc-client'
import { unwrapRuntimeRpcResult } from '../../../src/renderer/src/runtime/runtime-rpc-result'
import type { LedgerRequest, LedgerResponse } from '../../../src/shared/ledger'
import type { RuntimeRpcResponse } from '../../../src/shared/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../src/shared/runtime-types'
import {
  importReleaseCheckoutModule,
  materializeReleaseCheckout,
  REPO_ROOT
} from './release-checkout'

// v2026.1129.1, last published ledger-only Quirky desktop release before Issues.
const LEGACY_COMMIT = '33c142ee246cc9e7a8e7be2c46e24d38a66d048c'
const TOKEN = 'issues-qualification-fixture-token'
const WORKSPACE = { workspaceId: QUIRKY_TARGET.workspace }
const TARGET = { project: QUIRKY_KEY }
const DIRS: string[] = []

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  clearIssuesHostModeCache()
  clearRuntimeCompatibilityCache()
  for (const directory of DIRS.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function scratch(prefix: string): string {
  const directory = mkdtempSync(prefix)
  DIRS.push(directory)
  return directory
}

async function loadLegacy() {
  const gitOptions = { cwd: REPO_ROOT, timeout: 60_000, stdio: 'pipe' as const }
  if (spawnSync('git', ['cat-file', '-e', `${LEGACY_COMMIT}^{commit}`], gitOptions).status !== 0) {
    execFileSync(
      'git',
      ['fetch', '--no-tags', '--depth=1', 'https://github.com/zpyoung/quirky.git', LEGACY_COMMIT],
      {
        ...gitOptions,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }
      }
    )
  }
  const cache = join(REPO_ROOT, 'tests/e2e/.cross-version-checkouts')
  mkdirSync(cache, { recursive: true })
  const checkout = await materializeReleaseCheckout(LEGACY_COMMIT, {
    cacheRoot: scratch(join(cache, 'issues-'))
  })
  // The shared source fixture normally excludes CLI source. Add it only in this private checkout.
  const archive = join(checkout.root, 'cli.tar')
  execFileSync('git', ['archive', `--output=${archive}`, LEGACY_COMMIT, 'src/cli'], gitOptions)
  execFileSync('tar', ['-xf', archive, '-C', checkout.root], gitOptions)
  rmSync(archive)
  const [runtimeModule, dispatcherModule, cliModule] = await Promise.all([
    importReleaseCheckoutModule(checkout, 'src/main/runtime/quirky-runtime.ts'),
    importReleaseCheckoutModule(checkout, 'src/main/runtime/rpc/dispatcher.ts'),
    importReleaseCheckoutModule(checkout, 'src/cli/handlers/ledger.ts')
  ])
  const runtime = runtimeModule.QuirkyRuntimeService
  const dispatcher = dispatcherModule.RpcDispatcher
  const cli = cliModule.LEDGER_HANDLERS
  if (
    typeof runtime !== 'function' ||
    typeof dispatcher !== 'function' ||
    !cli ||
    typeof cli !== 'object' ||
    !('ledger show' in cli) ||
    typeof cli['ledger show'] !== 'function'
  ) {
    throw new Error(`${LEGACY_COMMIT} is missing the runtime, dispatcher or ledger show caller`)
  }
  return {
    // SAFETY: Checked the pinned export above; this fixture uses the compatible runtime surface only.
    Runtime: runtime as typeof QuirkyRuntimeService,
    // SAFETY: Checked the pinned export above; the dispatcher uses the same request/response envelope.
    Dispatcher: dispatcher as typeof RpcDispatcher,
    show: cli['ledger show']
  }
}

function startOwner(
  Runtime: typeof QuirkyRuntimeService,
  Dispatcher: typeof RpcDispatcher,
  root: string
) {
  const catalog = fixtureCatalog()
  for (const repo of catalog.repos) {
    repo.path = join(root, repo.id)
    mkdirSync(repo.path, { recursive: true })
  }
  for (const worktree of catalog.worktrees) {
    worktree.path = join(root, worktree.repoId)
  }
  for (const folder of catalog.folders) {
    folder.folderPath = join(root, folder.id)
    mkdirSync(folder.folderPath, { recursive: true })
  }
  class Owner extends Runtime {
    protected override async listResolvedWorktrees(): Promise<ResolvedWorktree[]> {
      return catalog.worktrees.map((worktree) => ({
        ...worktree,
        git: { ...worktree },
        parentWorktreeId: null,
        childWorktreeIds: [],
        lineage: null
      }))
    }

    guardRemoval(revisions: { ledgerId: string; revision: number }[], mutate: () => void) {
      return this.withLedgerCatalogRemoval({ repoId: 'repo-quirky' }, revisions, mutate)
    }
  }
  const unexpectedWrite = () => {
    throw new Error('Qualification must not mutate the workspace catalog')
  }
  const store: RuntimeStore = {
    getDataFile: () => join(root, 'quirky-data.json'),
    getProjects: () => catalog.projects,
    getProjectGroups: () => catalog.groups,
    getFolderWorkspaces: () => catalog.folders,
    getRepos: () => catalog.repos,
    getRepo: (id) => catalog.repos.find((repo) => repo.id === id),
    addRepo: unexpectedWrite,
    updateRepo: unexpectedWrite,
    deleteProjectGroup: unexpectedWrite,
    removeProjectForHost: unexpectedWrite,
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined,
    setWorktreeMeta: unexpectedWrite,
    removeWorktreeMeta: unexpectedWrite,
    getGitHubCache: () => ({ pr: {}, issue: {} }),
    getSettings: () => ({
      workspaceDir: root,
      nestWorkspaces: false,
      refreshLocalBaseRefOnWorktreeCreate: false,
      branchPrefix: 'none',
      branchPrefixCustom: ''
    })
  }
  const runtime = new Owner(store)
  const rpc = new Dispatcher({ runtime })
  const methods: string[] = []
  const call = async <T = unknown>(
    method: string,
    params?: unknown,
    options?: object
  ): Promise<RuntimeRpcResponse<T>> => {
    methods.push(method)
    const request = JSON.parse(
      JSON.stringify({ ...options, id: randomUUID(), authToken: TOKEN, method, params })
    )
    const response = await rpc.dispatch(request, { authenticatedCredential: TOKEN })
    return JSON.parse(JSON.stringify(response))
  }
  const ledgerUi = (request: LedgerRequest) =>
    call<LedgerResponse>('ledger.ui', {
      request,
      attestation: issueLedgerUiAttestation(request, TOKEN)
    }).then(unwrapRuntimeRpcResult<LedgerResponse>)
  return { runtime, call, ledgerUi, methods }
}

function legacyBytes(directory: string) {
  return readdirSync(directory)
    .sort()
    .map((name) => [name, readFileSync(join(directory, name))])
}

it('keeps the released ledger owner readable and its old callers working after conversion', async () => {
  const legacy = await loadLegacy()
  // The legacy store is bound to its profile basename, even when its parent directory changes.
  const oldRoot = join(scratch(join(tmpdir(), 'issues-old-')), 'profile')
  const currentRoot = join(scratch(join(tmpdir(), 'issues-new-')), 'profile')
  const oldDir = join(oldRoot, 'ledgers')
  const currentDir = join(currentRoot, 'ledgers')
  const oldOwner = startOwner(legacy.Runtime, legacy.Dispatcher, oldRoot)
  const filed = await oldOwner.ledgerUi({
    operation: 'file',
    target: WORKSPACE,
    type: 'deferred',
    content: { title: 'Synthetic upgrade record', why_deferred: 'scratch only', priority: 'low' }
  })
  if (!filed.entry || !filed.ledger) {
    throw new Error('The historical owner did not write a ledger entry')
  }
  const id = filed.entry.id
  const edited = await oldOwner.ledgerUi({
    operation: 'edit',
    target: WORKSPACE,
    id,
    ifRevision: filed.entry.revision,
    content: { title: 'Historical owner edit' }
  })
  const historicalBytes = legacyBytes(oldDir)
  cpSync(oldDir, currentDir, { recursive: true })
  const current = startOwner(QuirkyRuntimeService, RpcDispatcher, currentRoot)
  const legacyStatus = unwrapRuntimeRpcResult(await oldOwner.call<RuntimeStatus>('status.get'))
  const currentStatus = unwrapRuntimeRpcResult(await current.call<RuntimeStatus>('status.get'))
  expect(legacyStatus.capabilities).toContain('ledger.v1')
  expect(legacyStatus.capabilities).not.toContain('issues.v1')
  expect(currentStatus.capabilities).toEqual(expect.arrayContaining(['issues.v1', 'ledger.v1']))

  function environment(environmentId: string) {
    return { kind: 'environment', environmentId } as const
  }
  vi.stubGlobal('window', {
    api: {
      runtime: {
        call: ({ method, params }: { method: string; params: unknown }) =>
          current.call(method, params)
      },
      runtimeEnvironments: {
        call: ({
          selector,
          method,
          params
        }: {
          selector: string
          method: string
          params: unknown
        }) => {
          if (selector === 'legacy') {
            return oldOwner.call(method, params)
          }
          if (selector === 'current') {
            return current.call(method, params)
          }
          if (selector === 'offline') {
            return Promise.reject(new Error('Unreachable fixture owner'))
          }
          if (selector === 'unsupported' && method === 'status.get') {
            return {
              id: 'status',
              ok: true,
              result: { ...legacyStatus, capabilities: [] },
              _meta: { runtimeId: 'unsupported' }
            }
          }
          throw new Error(`Unexpected runtime destination ${selector}: ${method}`)
        }
      },
      ledger: {
        request: (request: LedgerRequest, selector: string) => {
          if (selector !== 'legacy') {
            throw new Error(`Unexpected ledger destination ${selector}`)
          }
          return oldOwner.ledgerUi(request)
        }
      }
    }
  })
  const input = { target: TARGET, kind: 'task', title: 'Current owner only' } as const
  await expect(issuesCreate(environment('current'), input)).resolves.toMatchObject({
    issue: { title: input.title }
  })
  const detail = await issuesGet(environment('current'), { target: TARGET, id })
  expect(detail.issue).toMatchObject({ title: 'Historical owner edit', aliases: [id] })
  expect(detail.activity).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: 'converted' }),
      expect.objectContaining({
        type: 'edit',
        to: expect.objectContaining({ title: 'Historical owner edit' })
      })
    ])
  )
  await expect(current.runtime.requireIssuesService().convertLedgers()).resolves.toMatchObject({
    converted: 0,
    skipped: 1
  })
  await expect(issuesList(environment('legacy'), { target: TARGET })).resolves.toMatchObject({
    issues: [{ id, title: 'Historical owner edit', revision: edited.entry?.revision }]
  })
  await expect(issuesCreate(environment('legacy'), input)).rejects.toMatchObject({
    code: 'read_only_host'
  })
  expect(oldOwner.methods.filter((method) => method.startsWith('issues.'))).toEqual([])

  const currentCallCount = current.methods.length
  await expect(issuesList(environment('unsupported'), { target: TARGET })).rejects.toMatchObject({
    code: 'unavailable'
  })
  await expect(issuesCreate(environment('offline'), input)).rejects.toThrow(
    'Unreachable fixture owner'
  )
  expect(current.methods).toHaveLength(currentCallCount)

  await issuesUpdate(environment('current'), {
    target: TARGET,
    id,
    ifRevision: detail.issue.revision,
    title: 'Updated in Issues'
  })
  await expect(
    issuesUpdate(environment('current'), {
      target: TARGET,
      id,
      ifRevision: detail.issue.revision,
      title: 'Stale write'
    })
  ).rejects.toMatchObject({ code: 'conflict', data: { current: { title: 'Updated in Issues' } } })
  const preview = await current.ledgerUi({
    operation: 'removal-preview',
    removal: { repoId: 'repo-quirky' }
  })
  expect(preview.removalPreview).toEqual([
    {
      ledgerId: filed.ledger.ledgerId,
      owner: { tier: 'project', id: 'p-quirky' },
      revision: edited.ledger?.revision,
      entryCount: 1
    }
  ])
  const mutate = vi.fn(() => {
    throw new Error('Stale preview must not remove the workspace')
  })
  await expect(current.runtime.guardRemoval([filed.ledger], mutate)).rejects.toMatchObject({
    code: 'conflict'
  })
  expect(mutate).not.toHaveBeenCalled()

  const groupRemoval = { projectGroupId: 'g-platform' }
  const groupOnlyPreview = await current.ledgerUi({
    operation: 'removal-preview',
    removal: groupRemoval
  })
  expect(groupOnlyPreview.removalPreview).toEqual([])
  const withProjectsPreview = await current.ledgerUi({
    operation: 'removal-preview',
    removal: { ...groupRemoval, removeContainedProjects: true }
  })
  expect(withProjectsPreview.removalPreview).toEqual(preview.removalPreview)
  await expect(
    current.call('projectGroup.delete', {
      groupId: groupRemoval.projectGroupId,
      removeContainedProjects: true,
      expectedLedgers: []
    })
  ).resolves.toMatchObject({
    ok: false,
    error: { code: 'conflict', data: { currentPreview: preview.removalPreview } }
  })
  expect(legacyBytes(oldDir)).toEqual(historicalBytes)
  expect(legacyBytes(currentDir)).toEqual(historicalBytes)

  const blockedRoot = join(scratch(join(tmpdir(), 'issues-blocked-')), 'profile')
  const blockedDir = join(blockedRoot, 'ledgers')
  cpSync(oldDir, blockedDir, { recursive: true })
  writeFileSync(join(blockedRoot, 'issues'), 'Blocks opening the scratch Issues database')
  const blocked = startOwner(QuirkyRuntimeService, RpcDispatcher, blockedRoot)
  await expect(blocked.call('issues.list', { target: TARGET })).resolves.toMatchObject({
    ok: false,
    error: { code: 'unavailable' }
  })

  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  const legacyShow = (owner: typeof current) =>
    legacy.show({
      flags: new Map([
        ['workspace', WORKSPACE.workspaceId],
        ['id', id]
      ]),
      cwd: currentRoot,
      json: true,
      // SAFETY: The pinned CLI handler only uses client.call, backed by the real dispatchers.
      client: {
        call: async (method: string, params?: unknown, options?: object) => {
          const response = await owner.call(method, params, options)
          if (!response.ok) {
            throw new RuntimeRpcFailureError(response)
          }
          return response
        }
      } as HandlerContext['client']
    })
  await legacyShow(startOwner(legacy.Runtime, legacy.Dispatcher, currentRoot))
  await legacyShow(current)
  await legacyShow(blocked)
  const historical = expect.objectContaining({
    result: expect.objectContaining({
      schemaVersion: 1,
      entry: expect.objectContaining({
        id,
        content: expect.objectContaining({ title: 'Historical owner edit' }),
        history: expect.arrayContaining([
          expect.objectContaining({ revision: edited.entry?.revision })
        ])
      })
    })
  })
  expect(output.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
    historical,
    expect.objectContaining({
      result: expect.objectContaining({
        schemaVersion: 1,
        entry: expect.objectContaining({
          content: expect.objectContaining({ title: 'Updated in Issues' })
        })
      })
    }),
    historical
  ])
  expect(legacyBytes(currentDir)).toEqual(historicalBytes)
  expect(legacyBytes(blockedDir)).toEqual(historicalBytes)
}, 180_000)
