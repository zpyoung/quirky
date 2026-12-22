import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { installExchange } from '../issue-exchange'
import { IssueStore } from '../issue-store'
import { memoryStore, QUIRKY_KEY } from '../issues-fixtures'
import { workflowHarness } from './workflow-engine-fixtures'
import { SYSTEM_ORIGIN, writeTx } from './workflow-engine-context'
import { deliverAlerts, workflowAttention } from './workflow-alerts'

it('delivers committed notifications only, retries a lost reply, and cancels resolved offers', async ({
  onTestFinished
}) => {
  const db = memoryStore()
  const store = new IssueStore(db, () => {})
  onTestFinished(() => store.close())
  installExchange(db)
  const key = QUIRKY_KEY
  const lease = { jobId: randomUUID(), token: randomUUID() }
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error('lost reply'))
    .mockResolvedValue({ delivered: true })
  const flush = (project: string = key) =>
    deliverAlerts(store, project, { projectAlerts: { send }, contracts: {} }, lease)
  expect(() =>
    store.write(10, (scope) => {
      workflowAttention(scope, key).notify({ title: 'Rollback', body: 'discard', to: ['desktop'] })
      throw new Error('rollback')
    })
  ).toThrow('rollback')
  const subject = { kind: 'offer' as const, offerId: '123' }
  store.write(11, (scope) =>
    workflowAttention(scope, key).request({
      title: 'Review',
      text: 'Decision',
      issueId: null,
      projectLabel: 'Notes',
      subject
    })
  )
  store.write(12, (scope) => workflowAttention(scope, key).resolve(subject, 'approved'))
  await flush()
  expect(send).not.toHaveBeenCalled()
  store.write(20, (scope) =>
    workflowAttention(scope, key).notify({ title: 'Step', body: 'Done', to: ['mobile'] })
  )
  await flush('project:other')
  expect(send).not.toHaveBeenCalled()
  expect(await flush()).toBe(1)
  db.prepare('UPDATE workflow_alerts SET due=0 WHERE project_key=?').run(key)
  expect(await flush()).toBe(0)
  await flush()
  expect(send).toHaveBeenCalledTimes(2)
  expect(send.mock.calls[0]).toEqual(send.mock.calls[1])
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ projectKey: key, title: 'Step', to: ['mobile'], lease })
  )
})

it('rolls back workflow changes when its review notice cannot be queued', () => {
  const h = workflowHarness()
  const db = h.store.connection()
  installExchange(db)
  h.ports.attention = (scope) => workflowAttention(scope, QUIRKY_KEY)
  db.exec(`CREATE TEMP TRIGGER reject_alert BEFORE INSERT ON workflow_alerts
    BEGIN SELECT RAISE(ABORT,'queue failed'); END`)
  expect(() =>
    writeTx(h.ctx, SYSTEM_ORIGIN, (scope, fx) => {
      scope.db.exec("INSERT INTO meta VALUES ('test-review','pending')")
      fx.attention((port) =>
        port.request({
          subject: { kind: 'offer', offerId: '123' },
          title: 'Review',
          text: 'Decision',
          issueId: null,
          projectLabel: 'Notes'
        })
      )
    })
  ).toThrow(/queue failed/)
  expect(h.store.readMeta('test-review')).toBeNull()
  expect(db.prepare('SELECT id FROM workflow_notices').get()).toBeUndefined()
})
