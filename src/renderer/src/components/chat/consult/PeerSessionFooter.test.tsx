// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PeerSessionFooter } from './PeerSessionFooter'

afterEach(cleanup)

describe('PeerSessionFooter', () => {
  it('offers Start fresh on a live peer and never a composer', () => {
    const onStartFresh = vi.fn(async () => undefined)
    render(
      <PeerSessionFooter
        notices={[]}
        peerName="fable"
        retired={false}
        onStartFresh={onStartFresh}
      />
    )

    expect(screen.getByText(/Read-only peer session/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Start fresh' }))
    expect(onStartFresh).toHaveBeenCalledOnce()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })

  it('says a retired peer ended, with no Start fresh even when one is offered', () => {
    render(
      <PeerSessionFooter
        notices={[]}
        peerName="fable"
        retired
        onStartFresh={vi.fn(async () => undefined)}
      />
    )

    expect(screen.getByText(/fable's session ended/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Start fresh' })).not.toBeInTheDocument()
  })
})
