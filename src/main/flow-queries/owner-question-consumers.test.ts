import { afterEach, expect, it } from 'vitest'
import { APP_WORKSPACE } from '../../../plugins/code-intelligence/src/fixtures/flow-workspace'
import { readAffectedConsumers } from '../../../plugins/ownership/src/consultation/affected-consumers'
import { openConsultation } from '../../../plugins/ownership/src/consultation/consultation-flow'
import { notesProject, REPO } from '../../../plugins/ownership/src/notes-project-fixture'
import type { Change } from '../../../plugins/ownership/src/store/ownership-records'
import { projectLedger } from '../../../plugins/ownership/src/store/project-ledger'
import { sendPluginRequest } from '../plugins/plugin-requests'
import { bundledPlugin, indexedAnalyzer } from './indexed-analyzer.test-fixture'

const PATH = 'src/main/plugins/plugin-list.ts'
const BASIS = 'b'.repeat(64)
const notes = notesProject()
afterEach(() => notes.db.close())

it("cites what depends on the code an owner is asked about, through the host's own routes", async () => {
  const analyzer = indexedAnalyzer(APP_WORKSPACE)
  await analyzer.refresh()
  const { projectKey, workspaceId, plugin, ensure, state } = analyzer
  const caller = bundledPlugin('ownership', [projectKey])
  const send = (request: unknown) =>
    sendPluginRequest(
      caller,
      request,
      (key) => (key === caller.pluginKey ? caller : (plugin() ?? undefined)),
      () => true,
      ensure
    )

  const ledger = projectLedger(notes.db, projectKey)
  const adopted = notes.ledger.adoptedMap(REPO)
  const [mapped] = adopted?.map.mechanisms ?? []
  if (!adopted || !mapped) {
    throw new Error('The fixture has a map with one behavior')
  }
  const modules = [
    { path: PATH, declares: ['listPlugins', 'removedPlugins'], digest: 'd'.repeat(64) }
  ]
  const mechanism = { ...mapped, authority: { modules, provider: null } }
  ledger.maps.put(`adopted:${REPO}`, {
    ...adopted,
    map: { ...adopted.map, mechanisms: [mechanism] }
  })
  const requirement: Change['requirements'][number] = {
    domain: 'notes',
    phase: 'diff',
    basis: BASIS,
    items: [{ class: 'internal', mechanism: null, paths: [PATH], reasons: [], planned: true }],
    conflicts: []
  }
  const change = ledger.changes.put('change-1', {
    id: 'change-1',
    title: 'List faster',
    memberKey: REPO,
    workspaceId,
    status: 'open',
    lead: { subject: 'claude', session: 'lead' },
    implementers: { sessions: ['lead'], domains: [] },
    planned: [],
    phase: 'diff',
    candidate: null,
    unverified: null,
    requirements: [requirement],
    exceptions: [],
    authorizations: [],
    held: [],
    checks: { count: 1, milliseconds: 1 },
    assessment: null,
    createdAt: 0,
    updatedAt: 0
  })
  const ask = (basis: string, agreed: { mechanism: string; digest: string }[]) =>
    openConsultation(
      ledger,
      {
        change,
        requirement: { ...requirement, basis },
        agreed,
        answerBy: 'domain-owner',
        title: 'List',
        body: 'Why?'
      },
      0
    )
  const read = (asked: ReturnType<typeof ask>) => readAffectedConsumers({ send }, ledger, asked)

  const about = ask('a'.repeat(64), [{ mechanism: mechanism.id, digest: 'e'.repeat(64) }])
  const mappedAnswer = await read(about)
  expect(mappedAnswer).toMatchObject({
    status: 'partial',
    starts: [
      { path: PATH, symbol: 'listPlugins' },
      { path: PATH, symbol: 'removedPlugins' }
    ],
    notFound: [1],
    complete: false,
    consumers: expect.arrayContaining([
      expect.objectContaining({
        start: 0,
        citation: expect.objectContaining({ path: 'src/main/ipc/plugins.ts' })
      })
    ])
  })

  // no behavior is mapped here, so the changed file stands in for it
  const internal = await read(ask(BASIS, []))
  expect(internal).toMatchObject({ starts: [{ path: PATH }], notFound: [] })
  expect(await read(ask('c'.repeat(64), []))).toMatchObject({ reason: 'nothing_to_ask' })

  state.granted = []
  expect(await read(about)).toMatchObject({ status: 'unavailable', reason: 'not_granted' })
  state.installed = false
  expect(await read(about)).toMatchObject({ status: 'unavailable', reason: 'not_enabled' })
})
