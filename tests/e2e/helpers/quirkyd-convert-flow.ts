/** Connecting a managed SSH host and calling its server, shared by the managed-host specs. */
import type { Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import { expect } from './quirky-app'

const CONNECT_TIMEOUT_MS = 8 * 60_000

export const MANAGED_FOLDER_NAME = 'managed E2E folder'

const RECONNECT_STEP_TIMEOUT_MS = 6 * 60_000

/** Returns what the connect itself resolved to; a step that hangs fails naming itself. */
export async function reconnect(page: Page, targetId: string): Promise<string> {
  for (const step of ['disconnect', 'connect'] as const) {
    const run = page.evaluate(
      async ({ id, step }) => {
        try {
          if (step === 'disconnect') {
            await window.api.ssh.disconnect({ targetId: id })
            return ''
          }
          const state = await window.api.ssh.connect({ targetId: id })
          return JSON.stringify(state?.managedServer ?? null)
        } catch (error) {
          return `${step} threw: ${String(error)}`
        }
      },
      { id: targetId, step }
    )
    let timer: ReturnType<typeof setTimeout> | undefined
    const result = await Promise.race([
      run,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), RECONNECT_STEP_TIMEOUT_MS)
      })
    ]).finally(() => clearTimeout(timer))
    if (result === null) {
      const main = await page.evaluate(
        async (id) => JSON.stringify(await window.api.ssh.getState({ targetId: id })),
        targetId
      )
      throw new Error(`ssh ${step} hung; main state ${main}`)
    }
    // Why: callers parse the connect's JSON, which would hide the error text behind a parse error.
    if (result.startsWith(`${step} threw:`)) {
      const main = await page.evaluate(
        async (id) => JSON.stringify(await window.api.ssh.getState({ targetId: id })),
        targetId
      )
      throw new Error(`${result}; main state ${main}`)
    }
    if (step === 'connect') {
      return result
    }
  }
  return ''
}

export function managedServer(page: Page, targetId: string): Promise<unknown> {
  return page.evaluate(
    (id) => window.__store?.getState().sshConnectionStates.get(id)?.managedServer ?? null,
    targetId
  )
}

function isManaged(server: unknown): boolean {
  return (
    typeof server === 'object' && server !== null && 'kind' in server && server.kind === 'managed'
  )
}

export async function serverCall(
  page: Page,
  selector: string,
  method: string,
  params?: unknown
): Promise<string> {
  // Why a long budget: a fresh server's first call can wait on its session inventory.
  const response = await page.evaluate((args) => window.api.runtimeEnvironments.call(args), {
    selector,
    method,
    params,
    timeoutMs: 120_000
  })
  const text = JSON.stringify(response)
  expect(response, `${method} on the managed server: ${text.slice(0, 2_000)}`).toMatchObject({
    ok: true
  })
  return text
}

async function serverResult<T>(
  page: Page,
  environmentId: string,
  method: string,
  params: unknown,
  schema: z.ZodType<T>
): Promise<T> {
  const text = await serverCall(page, environmentId, method, params)
  return z.object({ result: schema }).parse(JSON.parse(text)).result
}

export type ManagedHostProjects = {
  targetId: string
  environmentId: string
  repoId: string
  worktreeId: string
  repoPath: string
  folderId: string
  folderPath: string
  /** Open in the host's editor tab once the projects are added. */
  sessionFilePath: string
}

/** Connects a saved host, which sets its server up when it has none; returns that server's id. */
export async function connectManagedHost(page: Page, targetId: string): Promise<string> {
  const connected = await reconnect(page, targetId)
  // Polls the whole state so a timeout reports why the host is not served.
  await expect
    .poll(
      async () => {
        const server = await managedServer(page, targetId)
        return isManaged(server) ? 'managed' : JSON.stringify({ server, connected })
      },
      { timeout: CONNECT_TIMEOUT_MS }
    )
    .toBe('managed')
  const environments = await page.evaluate(() => window.api.runtimeEnvironments.list())
  const environment = environments.find((entry) => {
    const deployment = entry.quirkydDeployment
    return deployment && deployment.kind !== 'wsl' && deployment.sshTargetId === targetId
  })
  if (!environment) {
    throw new Error(`No managed server registered for ${targetId}`)
  }
  return environment.id
}

/** Connects a saved host, then adds a repository, a folder and an open README to its server. */
export async function connectAndAddProjects(
  page: Page,
  host: { targetId: string; repoPath: string; folderPath: string; folderName?: string }
): Promise<ManagedHostProjects> {
  const environmentId = await connectManagedHost(page, host.targetId)
  const { repo } = await serverResult(
    page,
    environmentId,
    'repo.add',
    { path: host.repoPath, kind: 'git' },
    z.object({ repo: z.object({ id: z.string(), path: z.string() }) })
  )
  const { group } = await serverResult(
    page,
    environmentId,
    'projectGroup.create',
    { name: 'managed E2E folders', parentPath: host.folderPath },
    z.object({ group: z.object({ id: z.string() }) })
  )
  const { folderWorkspace } = await serverResult(
    page,
    environmentId,
    'folderWorkspace.create',
    {
      projectGroupId: group.id,
      name: host.folderName ?? MANAGED_FOLDER_NAME,
      folderPath: host.folderPath
    },
    z.object({ folderWorkspace: z.object({ id: z.string() }) })
  )
  const worktreeId = `${repo.id}::${repo.path}`
  await serverCall(page, environmentId, 'files.open', {
    worktree: `id:${worktreeId}`,
    relativePath: 'README.md'
  })
  // The server's change notice reaches the desktop on its own time.
  await expect
    .poll(
      () =>
        page.evaluate(
          ({ worktreeId, folderId }) => {
            const state = window.__store!.getState()
            return (
              Object.values(state.worktreesByRepo)
                .flat()
                .some((worktree) => worktree.id === worktreeId) &&
              state.folderWorkspaces.some((folder) => folder.id === folderId)
            )
          },
          { worktreeId, folderId: folderWorkspace.id }
        ),
      { timeout: 60_000, message: 'the added projects never reached the desktop' }
    )
    .toBe(true)
  return {
    targetId: host.targetId,
    environmentId,
    repoId: repo.id,
    worktreeId,
    repoPath: repo.path,
    folderId: folderWorkspace.id,
    folderPath: host.folderPath,
    sessionFilePath: `${repo.path}/README.md`
  }
}
