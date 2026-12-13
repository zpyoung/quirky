import type { Context, Plugin } from './worker.js'
export declare function preparePlugin(
  plugin: Plugin,
  commands: readonly string[]
): Promise<(id: string, context: Context, input?: unknown) => Promise<unknown>>
