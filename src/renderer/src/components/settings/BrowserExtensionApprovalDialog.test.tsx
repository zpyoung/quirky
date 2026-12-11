// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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
        permissions: ['storage', 'debugger', 'proxy', 'webRequest'],
        optionalPermissions: ['cookies'],
        optionalHostPermissions: ['<all_urls>'],
        externallyConnectable: { sites: ['https://example.test/*'], extensionIds: ['*'] },
        addedAccess: {
          permissions: ['debugger', 'proxy', 'webRequest'],
          hostPermissions: [],
          optionalPermissions: ['cookies'],
          externallyConnectable: { sites: ['https://example.test/*'], extensionIds: [] }
        }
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
  expect(screen.getByText(/Debugger access can let/)).toBeTruthy()
  expect(screen.getByText(/Proxy access can let/)).toBeTruthy()
  expect(screen.getByText(/Web request access can let/)).toBeTruthy()
  const rows = screen.getAllByRole('listitem')
  const debuggerRow = rows.find((row) => row.textContent?.startsWith('debugger'))
  const storageRow = rows.find((row) => row.textContent === 'storage')
  if (!debuggerRow || !storageRow) {
    throw new Error('Expected new and existing permissions in the review')
  }
  expect(within(debuggerRow).getByText('New')).toBeTruthy()
  expect(within(storageRow).queryByText('New')).toBeNull()
  expect(onApprove).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Update' }))
  expect(onApprove).toHaveBeenCalledOnce()
})
