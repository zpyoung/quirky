import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { z } from 'zod'
import { LedgerRuntimeService } from '../../../ledger/ledger-service'
import type { QuirkyRuntimeService } from '../../quirky-runtime'
import { RpcDispatcher } from '../dispatcher'
import { issueLedgerUiAttestation } from '../ledger-ui-attestation'
import { DESKTOP_RPC_CALLER } from '../rpc-caller-identity'

vi.mock('./index', async () => ({
  ALL_RPC_METHODS: (await import('./ledger')).LEDGER_METHODS
}))

const credential = 'ledger-test'

function connect(directory: string) {
  const service = new LedgerRuntimeService({
    directory,
    runtime: { runtimeId: 'test', profileId: 'local' },
    catalog: () => ({
      projects: [],
      folders: [],
      repos: [],
      worktrees: [],
      groups: [
        {
          id: 'docs',
          name: 'Docs',
          parentPath: null,
          parentGroupId: null,
          createdFrom: 'manual',
          tabOrder: 0,
          isCollapsed: false,
          color: null,
          createdAt: 1,
          updatedAt: 1
        }
      ]
    })
  })
  const runtime = {
    getRuntimeId: () => 'test',
    machineNameReady: async () => {},
    getStatus: () => ({ machineName: 'host' }),
    registerSubscriptionCleanup: () => {},
    executeLedgerRequest: service.executeLedgerRequest.bind(service),
    executeLedgerUiRequest: service.executeLedgerUiRequest.bind(service)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only Ledger methods and dispatcher admission run in this fixture.
  const dispatcher = new RpcDispatcher({ runtime: runtime as unknown as QuirkyRuntimeService })
  return (method: string, params: object) =>
    dispatcher.dispatch(
      { id: 'req', method, params, authToken: credential },
      { caller: DESKTOP_RPC_CALLER, authenticatedCredential: credential }
    )
}

it('keeps trusted Ledger writes and independent CLI reads across a restart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'ledger-dispatch-'))
  try {
    const call = connect(directory)
    const request = {
      operation: 'file',
      target: { owner: { tier: 'group', id: 'docs' } },
      type: 'proposal',
      content: {
        title: 'Add a quick start',
        context: 'New contributors',
        recommendation: 'Add examples'
      }
    } as const
    expect((await call('ledger.request', { request })).ok).toBe(false)
    const params = { request, attestation: issueLedgerUiAttestation(request, credential) }
    const saved = await call('ledger.ui', params)
    expect(saved).toMatchObject({
      ok: true,
      result: { entry: { id: 'proposal-1', content: request.content } }
    })
    const {
      result: {
        ledger: { ledgerId }
      }
    } = z
      .object({
        result: z.object({ ledger: z.object({ ledgerId: z.string() }) })
      })
      .parse(saved)
    expect((await call('ledger.ui', params)).ok).toBe(false)
    const reopened = connect(directory)
    expect(
      await reopened('ledger.request', { request: { operation: 'list', target: { ledgerId } } })
    ).toMatchObject({
      ok: true,
      result: { entries: [{ id: 'proposal-1', content: request.content }] }
    })
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
