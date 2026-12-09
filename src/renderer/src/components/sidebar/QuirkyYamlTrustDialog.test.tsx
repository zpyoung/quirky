import { renderToStaticMarkup } from 'react-dom/server'
import type { ButtonHTMLAttributes, ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import QuirkyYamlTrustDialog from './QuirkyYamlTrustDialog'

const mocks = vi.hoisted(() => ({
  state: {
    activeModal: 'confirm-quirky-yaml-hooks' as string | null,
    modalData: {} as Record<string, unknown>,
    closeModal: vi.fn(),
    markQuirkyHookScriptConfirmed: vi.fn(),
    markQuirkyHookRepoAlwaysTrusted: vi.fn()
  }
}))

vi.mock('@/store', () => ({
  useAppStore: Object.assign(
    (selector: (state: typeof mocks.state) => unknown) => selector(mocks.state),
    {
      getState: () => mocks.state
    }
  )
}))

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
    open ? <div>{children}</div> : null,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogDescription: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogFooter: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <div>{children}</div>
}))

vi.mock('@/components/ui/button', () => ({
  Button: ({
    children,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & { children: ReactNode }) => (
    <button {...props}>{children}</button>
  )
}))

function decodeHtml(html: string): string {
  return html
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
}

describe('QuirkyYamlTrustDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.state.activeModal = 'confirm-quirky-yaml-hooks'
    mocks.state.modalData = {
      repoId: 'repo-1',
      repoName: 'quirky',
      scriptKind: 'setup',
      scriptContent: 'node config/scripts/run-internal-dev-setup.mjs\npnpm install',
      contentHash: 'hash-1',
      allowRepoWide: true,
      previouslyApproved: false
    }
  })

  it('keeps spaces around quirky.yaml and the repo name in the first-run copy', () => {
    const text = decodeHtml(renderToStaticMarkup(<QuirkyYamlTrustDialog />)).replace(/<[^>]+>/g, '')

    expect(text).toContain("This repository's quirky.yaml runs on your machine")
    expect(text).toContain('Only run if you trust quirky.')
    expect(text).toContain('Trust future versions of quirky.yaml in quirky')
    expect(text).not.toContain("repository'squirky.yaml")
    expect(text).not.toContain('trustquirky')
  })

  it('keeps spaces around quirky.yaml when the script changed since last approval', () => {
    mocks.state.modalData = {
      ...mocks.state.modalData,
      previouslyApproved: true
    }
    const text = decodeHtml(renderToStaticMarkup(<QuirkyYamlTrustDialog />)).replace(/<[^>]+>/g, '')

    expect(text).toContain('quirky.yaml changed since you last approved')
    expect(text).toContain('Trust future versions of quirky.yaml in quirky')
  })

  it('warns about shared-folder archives without offering repository-wide trust', () => {
    mocks.state.modalData = {
      repoName: 'Shared Notes',
      scriptKind: 'archive',
      scriptContent: 'echo archive',
      localFolderArchive: true
    }
    const markup = renderToStaticMarkup(<QuirkyYamlTrustDialog />)

    expect(markup).toContain(
      'This script runs in a shared folder. Removing the workspace does not delete the folder.'
    )
    expect(markup).not.toContain('type="checkbox"')
  })
})
