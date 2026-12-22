import type { ElectronApplication } from '@stablyai/playwright-test'

/** Main-process global: replies by method name; a method without one reaches the real runtime. */
export type RuntimeCallStubGlobal = typeof globalThis & {
  __quirkyE2eRuntimeStubs?: Record<string, (params: Record<string, unknown>) => unknown>
}

export async function installRuntimeCallStubs(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    const target = globalThis as RuntimeCallStubGlobal
    if (target.__quirkyE2eRuntimeStubs) {
      return
    }
    type CallArgs = { method: string; params?: Record<string, unknown> }
    type InvokeHandler = (event: unknown, args: CallArgs) => unknown
    const production = (
      ipcMain as unknown as { _invokeHandlers?: Map<string, InvokeHandler> }
    )._invokeHandlers?.get('runtime:call')
    if (!production) {
      throw new Error('Missing runtime:call IPC handler')
    }
    const stubs: NonNullable<RuntimeCallStubGlobal['__quirkyE2eRuntimeStubs']> = {}
    target.__quirkyE2eRuntimeStubs = stubs
    ipcMain.removeHandler('runtime:call')
    ipcMain.handle('runtime:call', async (event, args: CallArgs) => {
      const stub = stubs[args.method]
      if (!stub) {
        return production(event, args)
      }
      const result = await stub(args.params ?? {})
      return { id: 'e2e', ok: true, result, _meta: { runtimeId: 'e2e' } }
    })
  })
}
