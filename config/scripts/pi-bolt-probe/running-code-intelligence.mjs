import { execFileSync } from 'node:child_process'
import { cpSync } from 'node:fs'
import path from 'node:path'
import { HOST_VERSION, withPluginService } from './running-plugin-service.mjs'

export { PLUGIN_WORKSPACES } from './running-plugin-service.mjs'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const PLUGIN_KEY = 'quirky.code-intelligence'

/** The plugin with its locked dependencies, packed in `folder` as `quirky plugin pack` does. */
export async function packCodeIntelligence({ packPlugin }, folder) {
  const project = path.join(folder, 'code-intelligence')
  cpSync(path.join(ROOT, 'plugins/code-intelligence'), project, {
    recursive: true,
    filter: (file) => !['node_modules', 'sdk', '.quirky'].includes(path.basename(file))
  })
  cpSync(path.join(ROOT, 'src/packages/plugin-sdk'), path.join(project, 'sdk'), { recursive: true })
  execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--silent'], {
    cwd: project,
    stdio: ['ignore', 'ignore', 'inherit']
  })
  return (await packPlugin(project, HOST_VERSION)).path
}

/** Runs the packed plugin in the app's own plugin service, over real source snapshots. */
export const withCodeIntelligence = (host, release, run, { languageServers } = {}) =>
  withPluginService(
    host,
    { [PLUGIN_KEY]: release },
    ({ places }) => ({
      sourceSnapshots: { resolveWorkspace: async (id) => places.get(id) ?? null },
      ...(languageServers ? { languageServers } : {})
    }),
    ({ service, setGrants, place }) =>
      run({
        service,
        setGrants: (keys) => setGrants(PLUGIN_KEY, keys),
        place,
        /** What a person's window or CLI asks through the API that every client shares. */
        readShared: (name, projectKey, input) =>
          service.providers.read(
            { pluginKey: PLUGIN_KEY, name, version: 1, projectKey, input },
            { kind: 'local-cli', subject: 'probe' }
          ),
        callTool: (projectKey, name, input) =>
          service.invokeCommand(
            PLUGIN_KEY,
            'index.tools',
            { method: 'call', projectKey, name, input },
            { kind: 'local-cli', subject: 'probe' }
          )
      })
  )
