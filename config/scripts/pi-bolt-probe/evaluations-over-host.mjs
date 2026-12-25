// The Evaluations plugin's own import and report over the host's `workEvidence` contract, with a
// person's grant between them. Everything passes as JSON, as it does between their processes.

import path from 'node:path'
import { loadQuirky } from './harness-bridge-host.mjs'

const ROOT = path.resolve(import.meta.dirname, '../../..')
const PLUGIN_DIR = path.join(ROOT, 'plugins/evaluations')
const SOURCE = `
export { DeliveryOutcomeFixture, usd } from './src/contracts/delivery-outcome-fixture'
export { fixtureStage } from './src/contracts/run-history-fixture'
export { changeWorkEvidence, readWork, readWorkEvidence } from './src/work-evidence/work-evidence-commands'
export { expireTraces, WorkEvidenceStore } from './src/work-evidence/work-evidence-store'
export { uploads } from './src/dataset/dataset-commands'
`
const pluginSdk = {
  name: 'plugin-sdk',
  setup(build) {
    build.onResolve({ filter: /^@quirky\/plugin-sdk\// }, ({ path: name }) => ({
      path: path.join(ROOT, 'src/packages/plugin-sdk', `${name.split('/').at(-1)}.js`)
    }))
  }
}
const PLUGIN = 'quirky.evaluations'
/** The store that a grant names to share a trace with this plugin. */
export const EVALUATIONS_STORE = `plugin:${PLUGIN}`

export const loadEvaluations = (folder) =>
  loadQuirky(SOURCE, PLUGIN_DIR, path.join(folder, 'evaluations.cjs'), [pluginSdk])

const copy = (value) => JSON.parse(JSON.stringify(value))

function hostContract(host, { port, catalog, project, grants }) {
  const manifest = host.pluginManifestSchema.parse({
    manifestVersion: 1,
    pluginApi: 2,
    publisher: 'quirky',
    id: 'evaluations',
    name: 'Evaluations',
    version: '1.4.0',
    main: 'worker.mjs',
    engines: { quirky: '>=0.0.0' },
    requires: { commands: 1, projects: 1, invocation: 1, workEvidence: 1 },
    capabilities: [{ kind: 'projects:read' }, { kind: 'workEvidence:read' }],
    contributes: { commands: [{ id: 'show', title: 'Show', internal: true }] }
  })
  const plugin = host.authorizeSource(
    {
      pluginKey: PLUGIN,
      rootDir: '/plugin',
      isDev: false,
      contentHash: 'a'.repeat(64),
      consentFingerprint: 'c'.repeat(64),
      generation: 'probe',
      manifest
    },
    'installed',
    { projectGrants: { [PLUGIN]: [project] } }
  )
  if (plugin.error) {
    throw new Error(plugin.error)
  }
  const contract = new host.PluginWorkEvidence(catalog, {
    workEvidence: port,
    projectGrants: () => grants
  })
  const call = (method) => async (input) =>
    copy(await contract.dispatch(plugin, method, copy(input), () => {}))
  return {
    workEvidence: { list: call('workEvidence.list'), read: call('workEvidence.read') },
    turnOff: () => contract.revokePlugin(PLUGIN)
  }
}

/** The plugin as a person at the desktop uses it, over a database in memory. */
export function openEvaluations(host, plugin, { port, catalog, project }) {
  const grants = { [PLUGIN]: [project] }
  const { workEvidence, turnOff } = hostContract(host, { port, catalog, project, grants })
  const outcomes = new plugin.DeliveryOutcomeFixture(null, undefined, undefined, project)
  outcomes.clock = Date.now()
  const calls = []
  const exchanged = []
  const watched = (name) => async (input) => {
    calls.push(name)
    const answer = await workEvidence[name](input)
    exchanged.push(JSON.stringify(answer))
    return answer
  }
  const context = {
    invocation: { kind: 'desktop', subject: 'person' },
    workEvidence: { list: watched('list'), read: watched('read') }
  }
  const db = async (_project, work) => work(outcomes.db)
  const act = (action) => plugin.changeWorkEvidence(context, { projectKey: project, ...action }, db)
  return {
    outcomes,
    /** What was asked of the host, in order. */
    calls,
    /** Every answer of the host as text, to look for what must not be there. */
    exchanged,
    grants,
    turnOff,
    follow: (on) => act({ action: 'follow', on }),
    check: () => act({ action: 'check' }),
    async importFile(file) {
      plugin.uploads.add(`${project}/upload`, 0, JSON.stringify(file))
      return act({ action: 'import', uploadId: 'upload' })
    },
    report: () => plugin.readWorkEvidence(context, { projectKey: project, view: 'report' }, db),
    expire: (now) => plugin.expireTraces(outcomes.db, now),
    source: () => new plugin.WorkEvidenceStore(outcomes.db, project).importState(),
    collections: () => new plugin.WorkEvidenceStore(outcomes.db, project).collections(),
    work: () => plugin.readWork(outcomes.db, project),
    /** One stage of a pipeline that worked in the chat `sessionId`. */
    stageIn(sessionId, micros, more) {
      const stage = plugin.fixtureStage({ attempts: 1 })
      const [session] = stage.sessions
      const cost = plugin.usd(String(micros))
      const chargeId = `charge-${sessionId}`
      return { ...stage, ...more, sessions: [{ ...session, sessionId, chargeId, cost }] }
    },
    usd: plugin.usd,
    close: () => outcomes.close()
  }
}
