// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { RailPageModeProvider } from '@/components/rail-page/rail-page-mode'
import MobilePage from './MobilePage'
import { _resetPairedMobileDevicesCacheForTests } from './paired-mobile-devices'

afterEach(() => {
  cleanup()
  _resetPairedMobileDevicesCacheForTests()
  vi.unstubAllGlobals()
})

it('shows a device-list failure instead of the first-pairing screen, then recovers on Retry', async () => {
  const initial = Promise.withResolvers<never>()
  vi.stubGlobal('api', {
    mobile: {
      listDevices: vi
        .fn()
        .mockReturnValueOnce(initial.promise)
        .mockResolvedValue({
          devices: [{ deviceId: 'phone-1', name: 'Work phone', pairedAt: 1, lastSeenAt: 2 }]
        })
    }
  })
  render(
    <RailPageModeProvider value>
      <MobilePage />
    </RailPageModeProvider>
  )
  const heading = screen.getByRole('heading', { name: 'Mobile' })
  expect(screen.getByRole('status')).toHaveTextContent('Loading paired devices')
  expect(screen.queryByRole('button', { name: 'Get started' })).not.toBeInTheDocument()

  await act(async () => initial.reject(new Error('IPC disconnected')))
  expect(screen.getByRole('alert')).toHaveTextContent('Could not load paired devices.')
  expect(screen.queryByRole('button', { name: 'Get started' })).not.toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('Work phone')).toBeVisible()
  expect(screen.getByRole('heading', { name: 'Mobile' })).toBe(heading)
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})
