// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SavedPeer } from '../../../../shared/consult/consult-saved-peer'
import type { HostHarnessCatalog } from '../chat/composer/use-host-harness-catalog'
import { PeerEditorDialog } from './PeerEditorDialog'

afterEach(cleanup)

// omp's shape: its catalog lists no models, so the model is typed and no effort menu exists
const OMP_CATALOG: HostHarnessCatalog = {
  roster: [{ agent: 'omp', state: 'available', reason: null, capabilities: null }],
  harnesses: [{ agent: 'omp', state: 'available', reason: null, capabilities: null }],
  switchedOff: () => false,
  hostId: 'local',
  hostLabel: 'This Mac',
  modelsOf: () => null,
  catalogSettled: () => true,
  prepare: () => undefined
}

const NEON: SavedPeer = {
  id: 'peer-1',
  name: 'neon',
  agent: 'omp',
  model: 'openai/gpt-6-luna',
  effort: null,
  color: null
}

describe('PeerEditorDialog', () => {
  it('saves an effort for a harness whose catalog lists none for the model', () => {
    const onSave = vi.fn()
    render(
      <PeerEditorDialog
        open
        peer={NEON}
        peers={[NEON]}
        catalog={OMP_CATALOG}
        onOpenChange={() => undefined}
        onSave={onSave}
      />
    )

    fireEvent.change(screen.getByLabelText('Effort'), { target: { value: 'high' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ effort: 'high' }))
  })
})
