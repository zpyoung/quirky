import type { ElectronApplication } from '@stablyai/playwright-test'

type CatalogGate = { held: boolean }
type CallArgs = { method?: string }

declare global {
  var __e2eWorkflowCatalogGate: CatalogGate | undefined
}

/** Keeps the window from learning which workflows its chats offer, until the release. */
export async function holdWorkflowCatalog(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    const gate: CatalogGate = { held: true }
    globalThis.__e2eWorkflowCatalogGate = gate
    type Handler = (event: unknown, args: CallArgs) => unknown
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Electron keeps invoke handlers in this private map; the check below covers its absence.
    const handlers = (ipcMain as unknown as { _invokeHandlers?: Map<string, Handler> })
      ._invokeHandlers
    const call = handlers?.get('runtime:call')
    if (!handlers || !call) {
      throw new Error('Missing runtime:call IPC handler')
    }
    handlers.set('runtime:call', async (event, args) => {
      while (gate.held && args.method === 'plugins.workflowCatalog') {
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      return call(event, args)
    })
  })
}

export async function releaseWorkflowCatalog(app: ElectronApplication): Promise<void> {
  await app.evaluate(() => {
    if (globalThis.__e2eWorkflowCatalogGate) {
      globalThis.__e2eWorkflowCatalogGate.held = false
    }
  })
}
