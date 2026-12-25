import { expect, it } from 'vitest'
import type { HostModuleCall } from './host-module'
import { present } from './present-module'

const REPORT = {
  title: '2024',
  summary: 'It grew.',
  sections: [{ metrics: [{ label: 'Total', value: '412' }] }]
}

/** One chat whose views are only remembered; the journal behind them has its own tests. */
function openChat() {
  const versions = new Map<string, number>()
  const call: HostModuleCall = {
    scope: { host: 'local', workspace: 'folder-1', session: 'chat-1', generation: 'process-1' },
    turnId: null,
    turnOf: async () => null,
    checks: null,
    knowledge: null,
    capabilities: null,
    signal: new AbortController().signal,
    views: {
      open: async ({ viewId }) => {
        versions.set(viewId, 1)
        return { ok: true, viewId, version: 1 }
      },
      version: async (viewId) => versions.get(viewId) ?? null
    },
    toolStarted: async () => {},
    reported: () => [],
    command: () => {},
    note: () => {}
  }
  return {
    publish: (report: unknown) => present.requests.publish({ callId: 'call-1', report }, call),
    receipt: (report: unknown) => present.requests.receipt({ callId: 'call-1', report }, call)
  }
}

it('finds a report by the arguments the model wrote, before Pi made them fit', async () => {
  const chat = openChat()
  const shown = await chat.publish(REPORT)
  const written = {
    title: 2024,
    template: null,
    summary: 'It grew.',
    sections: { title: null, metrics: { label: 'Total', value: 412, delta: null } }
  }
  expect(shown).toMatchObject({ status: 'shown' })
  expect(await chat.receipt(written)).toEqual({ receipt: Object(shown).receipt })
})

it('doesn’t take another report for the same one when a provider reuses the call id', async () => {
  const chat = openChat()
  await chat.publish(REPORT)
  expect(await chat.receipt({ ...REPORT, title: '2025' })).toEqual({ receipt: null })
})
