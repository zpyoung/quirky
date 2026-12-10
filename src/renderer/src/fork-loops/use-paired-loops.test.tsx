// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { usePairedLoops } from './use-paired-loops'

const hosts = vi.hoisted(() => ({
  runtimeEnvironments: [{ id: 'older' }, { id: 'current' }],
  runtimeStatusByEnvironmentId: new Map([
    ['older', { status: { capabilities: [] } }],
    ['current', { status: { capabilities: ['loops.v1'] } }]
  ])
}))

vi.mock('@/store', () => ({
  useAppStore: (select: (state: typeof hosts) => unknown) => select(hosts)
}))
vi.mock('@/runtime/runtime-rpc-client', () => ({
  callRuntimeRpc: async (target: { environmentId: string }) => [
    { name: `Loop on ${target.environmentId}` }
  ]
}))

function Inventory() {
  const { hostIds, lists } = usePairedLoops(true)
  return (
    <>{hostIds.flatMap((host) => (lists.get(host) ?? []).map((loop) => loop.name)).join(', ')}</>
  )
}

it('shows loops from a compatible host without treating an older host as the loop owner', async () => {
  const node = document.createElement('div')
  const root = createRoot(node)
  try {
    await act(async () => root.render(<Inventory />))
    expect(node.textContent).toBe('Loop on current')
  } finally {
    await act(async () => root.unmount())
  }
})
