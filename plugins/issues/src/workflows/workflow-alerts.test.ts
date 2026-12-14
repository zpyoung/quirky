import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { installExchange } from '../issue-exchange'
import { IssueStore } from '../issue-store'
import { memoryStore, QUIRKY_KEY } from '../issues-fixtures'
import { deliverAlerts, workflowAttention } from './workflow-alerts'

it('delivers committed notifications only, retries a lost reply, and cancels resolved offers', async ({
  onTestFinished
}) => {
  const db = memoryStore()
  const store = new IssueStore(db, () => {})
  onTestFinished(() => store.close())
  installExchange(db)
  const key = QUIRKY_KEY
  const port = workflowAttention(store, key)
  const lease = { jobId: randomUUID(), token: randomUUID() }
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error('lost reply'))
    .mockResolvedValue({ delivered: true })
  const flush = (project: string = key) =>
    deliverAlerts(store, project, { projectAlerts: { send } }, lease)
  expect(() =>
    store.write(10, (scope) => {
      port.stage(scope, { title: 'Rollback', body: 'discard', to: ['desktop'] })
      throw new Error('rollback')
    })
  ).toThrow('rollback')
  const subject = { kind: 'offer' as const, offerId: '123' }
  port.request({ title: 'Review', text: 'Decision', issueId: null, projectLabel: 'Notes', subject })
  port.resolve(subject, 'approved')
  await flush()
  expect(send).not.toHaveBeenCalled()
  store.write(20, (scope) => port.stage(scope, { title: 'Step', body: 'Done', to: ['mobile'] }))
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
