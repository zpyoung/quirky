// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { BrowserExtensionApprovalDialog } from './BrowserExtensionApprovalDialog'

afterEach(cleanup)

it('identifies optional high-risk access and external senders before approving an update', () => {
  const onApprove = vi.fn()
  const { rerender } = render(
    <BrowserExtensionApprovalDialog
      approval={{
        id: 'abcdefghijklmnopabcdefghijklmnop',
        token: 'fixture',
        name: 'Fixture',
        version: '1.2',
        previousVersion: '1.1',
        hostPermissions: ['https://required.example.test/*'],
        permissions: ['storage', 'debugger', 'proxy', 'webRequest', 'webRequestAuthProvider'],
        optionalPermissions: ['cookies'],
        optionalHostPermissions: ['<all_urls>'],
        externallyConnectable: { sites: ['https://example.test/*'], extensionIds: ['*'] },
        addedAccess: {
          permissions: ['debugger', 'proxy', 'webRequest', 'webRequestAuthProvider'],
          hostPermissions: ['https://required.example.test/*'],
          optionalPermissions: ['cookies'],
          optionalHostPermissions: ['<all_urls>'],
          externallyConnectable: { sites: ['https://example.test/*'], extensionIds: ['*'] }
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
  expect(screen.getByText(/can ask for these additional permissions/)).toBeTruthy()
  expect(screen.getByText(/Debugger access can let/)).toBeTruthy()
  expect(screen.getByText(/Proxy access can let/)).toBeTruthy()
  expect(screen.getByText(/Web request access can let/)).toBeTruthy()
  expect(screen.getByText(/respond to authentication challenges/)).toBeTruthy()
  for (const value of [
    'debugger',
    'proxy',
    'webRequest',
    'webRequestAuthProvider',
    'cookies',
    '<all_urls>',
    'https://example.test/*',
    'https://required.example.test/*',
    '*'
  ]) {
    const row = screen.getByText(value, { selector: 'li' })
    expect(within(row).getByText('New')).toBeTruthy()
  }
  expect(within(screen.getByText('storage', { selector: 'li' })).queryByText('New')).toBeNull()
  expect(onApprove).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Update' }))
  expect(onApprove).toHaveBeenCalledOnce()
  rerender(
    <BrowserExtensionApprovalDialog
      approval={null}
      profileLabel="Work browser"
      onCancel={vi.fn()}
      onApprove={onApprove}
    />
  )
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('shows the default all-extension sender scope when updating from a restricted sender list', () => {
  render(
    <BrowserExtensionApprovalDialog
      approval={{
        id: 'abcdefghijklmnopabcdefghijklmnop',
        token: 'fixture',
        name: 'Fixture',
        version: '1.2',
        previousVersion: '1.1',
        hostPermissions: [],
        permissions: [],
        addedAccess: {
          hostPermissions: [],
          permissions: [],
          externallyConnectable: { sites: [], extensionIds: ['*'] }
        }
      }}
      profileLabel="Work browser"
      onCancel={vi.fn()}
      onApprove={vi.fn()}
    />
  )
  expect(screen.getByText('* means any extension.')).toBeTruthy()
  expect(within(screen.getByText('*', { selector: 'li' })).getByText('New')).toBeTruthy()
})
