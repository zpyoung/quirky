// What a real runtime puts on its chat host for a revert: its own windows' unsaved text, and editor
// saves by name. Only the installer's other dependencies are cut down, so no agent CLI is run.

import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reportClientUnsavedEditors } from '../../../workspace-cleanup-client-unsaved-editors'
import { QuirkyRuntimeService } from '../../../runtime/quirky-runtime'
import type * as StructuredRuntime from '../../../runtime/structured-agent-session-runtime'
import { stopStructuredAgentSessionRuntime } from '../../../runtime/structured-agent-session-runtime'
import { recordingStructuredAgentSessionLogger } from '../../agent-session-wire/structured-agent-session-logger-test-support'
import { getStructuredAgentSessionHost } from '../../agent-session-wire/structured-agent-session-registry'
import { recordEditorSave } from '../unsaved-text/editor-save-record'
import { unsavedTextExchangeOf } from '../unsaved-text/unsaved-text-exchange'

const state = vi.hoisted(() => ({ root: '' }))

vi.mock('electron', () => ({
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }
}))

vi.mock('../../../runtime/structured-agent-session-runtime', async (importOriginal) => {
  const actual = await importOriginal<typeof StructuredRuntime>()
  return {
    ...actual,
    ensureStructuredAgentSessionHost: (deps: StructuredRuntime.StructuredAgentSessionRuntimeDeps) =>
      actual.ensureStructuredAgentSessionHost({
        logger: recordingStructuredAgentSessionLogger().logger,
        stateDirectory: state.root,
        hostId: 'local',
        claimKeyId: 'key-1',
        resolveWorkspacePath: deps.resolveWorkspacePath,
        resolveEnvironment: async () => ({}),
        resolveLaunchArgs: () => [],
        resolveClaudeAuthPolicy: () => ({ account: 'managed' }),
        ...(deps.unsavedText ? { unsavedText: deps.unsavedText } : {})
      })
  }
})

beforeEach(async () => {
  state.root = await mkdtemp(join(tmpdir(), 'quirky-revert-wiring-'))
  await writeFile(join(state.root, 'a.ts'), 'disk')
})

afterEach(async () => {
  await stopStructuredAgentSessionRuntime()
  await rm(state.root, { recursive: true, force: true })
})

async function installed() {
  const store = {
    getSettings: () => ({}),
    getFolderWorkspace: (id: string) => (id === 'f1' ? { folderPath: state.root } : undefined)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installing and locating a workspace read only these two store members.
  const runtime = new QuirkyRuntimeService(store as never)
  await runtime.ensureStructuredAgentSessionHost()
  return { runtime, deps: getStructuredAgentSessionHost()!.deps }
}

/** The ids an editor tab can carry for the same folder. */
const workspaceIds = (): string[] => ['folder:f1', `repo::${state.root}`]

describe('the runtime’s revert wiring', () => {
  it('names a workspace’s editor saves as the turn card takes them', async () => {
    const { deps } = await installed()
    const from = Date.now()

    recordEditorSave(join(state.root, 'a.ts'))

    for (const workspaceId of workspaceIds()) {
      expect(await deps.editorSavesDuring?.(workspaceId, from, Date.now())).toEqual(['a.ts'])
    }
    expect(await deps.editorSavesDuring?.('folder:gone', from, Date.now())).toEqual([])
  })

  it('collects unsaved text from a window of the same runtime', async () => {
    const { runtime, deps } = await installed()
    const client = { connectionId: 'connection', reporterId: 'window' }
    const exchange = unsavedTextExchangeOf(runtime)
    exchange.connect(client, (event) => {
      if (event.type !== 'requested') {
        return
      }
      const { requestId } = event
      void exchange.openFiles(client, requestId, [join(state.root, 'a.ts')]).then(() =>
        exchange.answer(client, requestId, {
          texts: [{ path: 'a.ts', entry: 0, chunk: 'typed' }],
          unavailable: [],
          done: true
        })
      )
    })

    for (const workspaceId of workspaceIds()) {
      reportClientUnsavedEditors(runtime, client.connectionId, client.reporterId, [workspaceId])
      const collected = await deps.unsavedText?.collect({ workspaceId, paths: ['a.ts'] })
      await collected?.release([], [])

      expect(collected?.texts).toEqual([
        { clientId: expect.any(String), path: 'a.ts', text: 'typed' }
      ])
      expect(collected?.silentPaths).toEqual([])
    }
  })
})
