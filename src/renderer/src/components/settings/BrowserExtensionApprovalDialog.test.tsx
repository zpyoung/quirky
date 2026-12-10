// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { BrowserExtensionApprovalDialog } from './BrowserExtensionApprovalDialog'

afterEach(cleanup)

it('identifies optional high-risk access and external senders before approving an update', () => {
  const onApprove = vi.fn()
  render(
    <BrowserExtensionApprovalDialog
      approval={{
        id: 'abcdefghijklmnopabcdefghijklmnop',
        token: 'fixture',
        name: 'Fixture',
        version: '1.2',
        previousVersion: '1.1',
        hostPermissions: [],
        permissions: ['storage'],
        optionalPermissions: ['cookies'],
        optionalHostPermissions: ['<all_urls>'],
        externallyConnectable: { sites: ['https://example.test/*'], extensionIds: ['*'] }
      }}
      profileLabel="Work browser"
      onCancel={vi.fn()}
      onApprove={onApprove}
    />
  )
  expect(screen.getByRole('dialog', { name: 'Update browser extension?' })).toBeTruthy()
  expect(screen.getByText('Fixture (1.1 → 1.2)')).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'High-risk access' })).toBeTruthy()
  expect(
    screen.getByText(
      'Cookie access can let this extension read or change sign-in cookies on sites it can access.'
    )
  ).toBeTruthy()
  expect(screen.getByText('<all_urls>')).toBeTruthy()
  expect(screen.getByText('https://example.test/*')).toBeTruthy()
  expect(onApprove).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Update' }))
  expect(onApprove).toHaveBeenCalledOnce()
})
