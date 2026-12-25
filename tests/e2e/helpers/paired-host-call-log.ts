import type { ElectronApplication } from '@stablyai/playwright-test'

export type PairedHostCall = { method: string; params?: unknown }

/** Records what a desktop's window asks its paired hosts for, from now on. */
export async function recordPairedHostCalls(
  app: ElectronApplication
): Promise<() => Promise<PairedHostCall[]>> {
  const calls = await app.evaluateHandle(({ ipcMain }) => {
    const channel = 'runtimeEnvironments:call'
    const registry = Reflect.get(ipcMain, '_invokeHandlers')
    const send: unknown = registry instanceof Map ? registry.get(channel) : undefined
    if (typeof send !== 'function') {
      throw new Error('Missing paired host call handler')
    }
    const seen: PairedHostCall[] = []
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, (event, args: PairedHostCall) => {
      seen.push({ method: args.method, params: args.params })
      return send(event, args)
    })
    return seen
  })
  return () => calls.jsonValue()
}
