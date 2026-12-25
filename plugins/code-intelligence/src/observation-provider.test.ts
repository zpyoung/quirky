import { expect, it } from 'vitest'
import { observedWorkspace } from './fixtures/observed-workspace'
import { exportOf, recordedBy, recordedSpan } from './fixtures/recorded-spans'
import { provideObservations } from './observation-provider'

const text = exportOf(recordedBy([recordedSpan(1)]))

it.each(['observation_status', 'read_observations'] as const)(
  'gives a tool and a native client the same answer to %s, until the grant ends',
  async (operation) => {
    const { directory, host, open, call, approve } = observedWorkspace()
    const input = { approvalId: await approve() }
    await call('import_observations', { ...input, export: { text } })
    const expected = await call(operation, input)
    expect(expected).toMatchObject({ status: 'ok' })
    const ask = (kind: 'desktop' | 'paired-device' | 'job', raw: unknown = input) =>
      provideObservations(operation, host.context(directory, kind), raw, open)
    expect(await ask('desktop')).toEqual(expected)
    expect(await ask('paired-device')).toEqual(expected)
    await expect(ask('job')).rejects.toThrow('scope_denied')
    await expect(ask('desktop', { ...input, path: '/etc' })).rejects.toThrow('invalid_argument')
    host.state.granted = false
    await expect(ask('desktop')).rejects.toThrow('scope_denied')
  }
)
