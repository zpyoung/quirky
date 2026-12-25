import { z } from 'zod'
import { runCompiledQuirkyCli } from './compiled-quirky-cli'
import { expect } from './quirky-app'

/** Calls the tools of a plugin as an agent does, through the CLI of the app that runs on this profile. */
export function pluginToolCaller(userDataDir: string, pluginKey: string, project: string) {
  return async (name: string, input: unknown): Promise<unknown> => {
    const { json, stderr } = await runCompiledQuirkyCli(userDataDir, [
      'plugin',
      'call',
      pluginKey,
      name,
      '--project',
      project,
      '--input',
      JSON.stringify(input),
      '--json'
    ])
    expect(json, stderr).toMatchObject({ ok: true })
    return z.object({ value: z.unknown() }).parse(json).value
  }
}
