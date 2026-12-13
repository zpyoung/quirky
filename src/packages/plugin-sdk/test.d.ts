import type { Context, Plugin, Registry } from './worker.js'
export declare function preparePlugin(
  plugin: Plugin,
  commands: readonly string[],
  events?: readonly Parameters<Registry['on']>[0][]
): Promise<{
  (id: string, context: Context, input?: unknown): Promise<unknown>
  emit(
    event: Parameters<Registry['on']>[0],
    ...args: Parameters<Parameters<Registry['on']>[1]>
  ): Promise<void>
}>
