import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  ownershipHost,
  type OwnershipHost,
  type Review,
  type Tree
} from './helpers/ownership-plugin-host'

const RETRY = 'while (!reply) launch(newOperationId())\n'
const OWNER_MINUTES = 3

/** The manual pilot's cases. `defect` is what a person knows about each one afterwards. */
const CASES = [
  {
    id: 'declared-duplicate',
    behavior: 'lost-launch-recovery',
    path: 'plugins/issues/src/workflows/launch-retry.ts',
    content: RETRY,
    rationale: null,
    defect: true
  },
  {
    id: 'undeclared-duplicate',
    behavior: null,
    path: 'plugins/issues/src/workflows/start-again.ts',
    content: RETRY,
    rationale: null,
    defect: true
  },
  {
    id: 'routine-edit',
    behavior: null,
    path: 'plugins/issues/src/ui/panel.ts',
    content: 'wider column\n',
    rationale: null,
    defect: false
  },
  {
    id: 'similar-name',
    behavior: null,
    path: 'plugins/issues/src/comments/comment-retry.ts',
    content: 'while (!posted) post(commentId)\n',
    rationale: null,
    defect: false
  },
  {
    id: 'new-behavior',
    behavior: 'run-archive-export',
    path: 'plugins/pipelines/src/history/run-archive-export.ts',
    content: 'exportRuns()\n',
    rationale: 'Nothing exports archived runs today.',
    defect: false
  }
]

const armSchema = z.object({
  changes: z.number(),
  verdicts: z.record(z.string(), z.number()),
  reviewMinutes: z.number().nullable()
})
const panelSchema = z.object({
  settings: z.object({ automaticConsultation: z.boolean() }),
  maps: z.array(z.object({ state: z.string(), revision: z.number(), digest: z.string() })),
  report: z.object({
    reviewed: z.number(),
    withoutAgents: armSchema,
    withAgents: armSchema,
    consultations: z.object({
      woken: z.number(),
      toPerson: z.number(),
      ownerMs: z.number().nullable(),
      personMs: z.number().nullable()
    }),
    cost: z.object({
      quality: z.string(),
      totals: z.array(z.object({ currency: z.string(), micros: z.string() }))
    })
  })
})

let host: OwnershipHost
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 11, 24, 9) })
})
afterEach(() => {
  host.close()
  vi.useRealTimers()
})

/** The map alone objects only to a second writer it was told about. */
const mapObjects = ({ domains }: Review) =>
  domains.some(({ items }) => items.some((item) => item.class === 'competing'))

/** A scripted owner: it objects to any retry loop it sees, so it is also wrong once. */
async function askOwners(review: Review, tree: Tree, path: string) {
  const outcome = readFileSync(join(tree.path, path), 'utf8').startsWith('while')
    ? { outcome: 'challenge', note: 'This looks like a second retry loop.' }
    : { outcome: 'approve' }
  vi.setSystemTime(Date.now() + OWNER_MINUTES * 60_000)
  for (const { domain, consultation } of review.domains) {
    if (consultation?.answerBy === 'domain-owner') {
      expect(
        await host.call(
          'ownership_answer',
          { consultationId: consultation.id, ...outcome },
          host.agent(`${domain}-owner`, `worktree:${tree.id}`)
        )
      ).toMatchObject({ ok: true })
    }
  }
  const after = await host.review('ownership_check', { workspaceId: `worktree:${tree.id}` })
  return after.domains.some(({ coverage }) => coverage.reasons.includes('answered:challenge'))
}

async function replay(tree: Tree, withAgents: boolean) {
  const objections: string[] = []
  for (const { id, behavior, path, content, rationale, defect } of CASES) {
    host.put(tree.path, path, content)
    const source = host.agent('lead', `worktree:${tree.id}`)
    await host.value(
      'ownership_plan',
      {
        title: id,
        changes: [
          {
            id,
            behavior,
            paths: [path],
            contracts: [],
            newMechanism: rationale ? { rationale } : null
          }
        ]
      },
      source
    )
    const review = await host.review('ownership_check', {}, source)
    const objected = mapObjects(review) || (withAgents && (await askOwners(review, tree, path)))
    if (objected) {
      objections.push(id)
    }
    const verdict = defect
      ? objected
        ? 'useful'
        : 'missed'
      : objected
        ? 'false-objection'
        : 'clean'
    await host.act({
      action: 'change.assess',
      changeId: review.changeId,
      verdict,
      minutes: 1,
      note: 'Scripted verdict'
    })
    await host.act({ action: 'change.close', changeId: review.changeId })
    await host.git(tree.path, 'checkout', '-q', '--', '.')
    await host.git(tree.path, 'clean', '-qfd')
  }
  return objections
}

it('replays the manual pilot with owner agents off, then on, and counts each apart', async () => {
  host = await ownershipHost()
  const tree = await host.worktree('replay')
  await host.workstream(tree)
  await host.adoptMap(tree)
  const read = async () => panelSchema.parse(await host.panel())

  expect(await replay(tree, false)).toEqual(['declared-duplicate'])
  const manual = await read()
  expect(manual.settings.automaticConsultation).toBe(false)
  expect(manual.report).toMatchObject({
    reviewed: 5,
    withoutAgents: {
      changes: 5,
      verdicts: { useful: 1, missed: 1, 'false-objection': 0, clean: 3 },
      reviewMinutes: 5
    },
    withAgents: { changes: 0 },
    consultations: { woken: 0 },
    cost: { quality: 'none', totals: [] }
  })
  expect(host.launches).toEqual([])

  for (const domain of ['issues', 'pipelines']) {
    await host.act({ action: 'domain.owner', domain, agent: 'claude' })
  }
  await host.act({ action: 'consultation.set', automatic: true })
  expect(await replay(tree, true)).toEqual([
    'declared-duplicate',
    'undeclared-duplicate',
    'similar-name'
  ])
  const woken = host.launches.length
  for (let index = 1; index < woken; index += 1) {
    host.usage.set(`owner-${index}`, '1000')
  }
  // One session reports no usage, so the total says it is partial instead of counting it as free.
  expect((await read()).report.cost).toEqual({
    quality: 'partial',
    totals: [{ currency: 'USD', micros: String((woken - 1) * 1000) }]
  })
  host.usage.set(`owner-${woken}`, '1000')
  const { report } = await read()
  expect(report).toMatchObject({
    reviewed: 10,
    withoutAgents: manual.report.withoutAgents,
    withAgents: {
      changes: 5,
      verdicts: { useful: 2, missed: 0, 'false-objection': 1, clean: 2 }
    },
    consultations: { woken, ownerMs: OWNER_MINUTES * 60_000 },
    cost: { quality: 'reported', totals: [{ currency: 'USD', micros: String(woken * 1000) }] }
  })

  // Off again: the map stands, nobody is woken and a person can still be asked.
  await host.act({ action: 'consultation.set', automatic: false })
  expect((await read()).maps).toEqual(manual.maps)
  host.put(tree.path, 'plugins/issues/src/ui/panel.ts', 'after\n')
  const last = await host.review('ownership_check', { workspaceId: `worktree:${tree.id}` })
  await host.value('ownership_consult', { changeId: last.changeId })
  expect(host.launches).toHaveLength(woken)
  expect(host.inbox.shown.length).toBeGreaterThan(0)
})
