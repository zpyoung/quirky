import type { ComponentProps } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { expect, waitFor, within } from 'storybook/test'
import { DetachedHeadBadge } from '@/components/DetachedHeadBadge'
import { FileTypeIcon } from '@/components/FileTypeIcon'
import { CheckRunCopyButton } from '@/components/editor/CheckRunCopyButton'
import CodeBlockCopyButton from '@/components/editor/CodeBlockCopyButton'
import { AgentIcon, ChatProviderIcon } from '@/lib/agent-catalog'
import { getWorktreeGitIdentityDisplay } from '../../../src/shared/worktree/git-identity-display'

const meta = {
  title: 'Controls/Icons',
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div className="p-6">
        <Story />
      </div>
    )
  ]
} satisfies Meta
export default meta

type Story = StoryObj<typeof meta>

const files = [
  { name: 'src/App.tsx', glyph: 'file-code' },
  { name: 'README.md', glyph: 'file-text' },
  { name: '.env.local', glyph: 'file-lock' },
  { name: 'Dockerfile', glyph: 'file-cog' },
  { name: 'notes.unknown', glyph: 'file' }
]

export const FileTypes: Story = {
  render: () => (
    <ul className="space-y-2 text-sm">
      {files.map(({ name }) => (
        <li key={name} className="flex items-center gap-2">
          <FileTypeIcon filePath={name} className="size-4 text-muted-foreground" />
          {name}
        </li>
      ))}
    </ul>
  ),
  async play({ canvas }) {
    for (const { name, glyph } of files) {
      const row = canvas.getByText(name)
      await expect(row.querySelector(`svg.lucide-${glyph}`)).toBeVisible()
    }
  }
}

const agents: { id: ComponentProps<typeof AgentIcon>['agent']; label: string }[] = [
  { id: 'claude', label: 'Claude' },
  { id: 'codex', label: 'Codex' },
  { id: 'pi', label: 'Pi' },
  { id: 'omp', label: 'OMP' }
]

export const AgentIdentities: Story = {
  render: () => (
    <ul className="space-y-2 text-sm">
      {agents.map(({ id, label }) => (
        <li key={label} className="flex items-center gap-2">
          <AgentIcon agent={id} size={16} />
          {label}
        </li>
      ))}
    </ul>
  ),
  async play({ canvas }) {
    for (const { label } of agents) {
      await expect(canvas.getByText(label).querySelector('svg, img')).toBeVisible()
    }
  }
}

export const UnknownAgent: Story = {
  render: () => (
    <div className="flex items-center gap-2 text-sm">
      <AgentIcon agent={null} size={16} />
      <span>Unknown agent</span>
    </div>
  ),
  async play({ canvasElement }) {
    await expect(canvasElement.querySelector('svg text')).toHaveTextContent('?')
  }
}

export const ChatEngineBadge: Story = {
  render: () => (
    <div className="flex items-center gap-2 text-sm">
      <ChatProviderIcon engine="codex" size={18} />
      <span>Codex chat</span>
    </div>
  ),
  async play({ canvasElement }) {
    await expect(canvasElement.querySelector('[data-chat-engine-badge="codex"] svg')).toBeVisible()
  }
}

const detached = getWorktreeGitIdentityDisplay({ head: 'd34db33f57fb3072' })
if (detached?.kind !== 'detached') {
  throw new Error('Detached HEAD fixture must identify a commit without a branch')
}
const detachedDisplay = detached

export const DetachedHead: Story = {
  render: () => <DetachedHeadBadge display={detachedDisplay} tabIndex={0} />,
  async play({ canvas, canvasElement, userEvent }) {
    const badge = canvas.getByLabelText(
      'Detached HEAD at d34db33. You are viewing a commit, not a branch.'
    )
    await expect(badge).toHaveTextContent('Detached HEAD · d34db33')
    await userEvent.tab()
    await expect(badge).toHaveFocus()
    const body = within(canvasElement.ownerDocument.body)
    await expect(await body.findByRole('tooltip')).toHaveTextContent(
      'You are viewing a commit, not a branch.'
    )
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(body.queryByRole('tooltip')).not.toBeInTheDocument())
  }
}

export const DetachedHeadIcon: Story = {
  render: () => <DetachedHeadBadge display={detachedDisplay} variant="icon" tabIndex={0} />,
  async play({ canvas }) {
    await expect(canvas.getByRole('img', { name: /^Detached HEAD at d34db33/ })).toBeVisible()
    await expect(canvas.queryByText('Detached HEAD · d34db33')).not.toBeInTheDocument()
  }
}

const checkOutput = 'All 18 checks passed.'
const code = 'pnpm test:storybook'

function clipboardFixture(expectedText: string, failFirst = false) {
  return () => {
    let attempts = 0
    const writeClipboardText = async (text: string): Promise<void> => {
      attempts += 1
      if (text !== expectedText || (failFirst && attempts === 1)) {
        throw new Error('Clipboard write rejected by the story fixture')
      }
    }

    const api = window.api
    const ui = api?.ui
    const owner = ui ?? api ?? window
    const key = ui ? 'writeClipboardText' : api ? 'ui' : 'api'
    const value = ui
      ? writeClipboardText
      : api
        ? { writeClipboardText }
        : { ui: { writeClipboardText } }
    const original = Object.getOwnPropertyDescriptor(owner, key)
    Object.defineProperty(owner, key, { configurable: true, value })
    return () => {
      if (original) {
        Object.defineProperty(owner, key, original)
      } else {
        Reflect.deleteProperty(owner, key)
      }
    }
  }
}

const clipboardDocs = { docs: { story: { inline: false } } }

export const CopyCheckOutput: Story = {
  parameters: clipboardDocs,
  beforeEach: clipboardFixture(checkOutput),
  render: () => <CheckRunCopyButton text={checkOutput} label="Copy check output" />,
  async play({ canvas, userEvent }) {
    const copy = canvas.getByRole('button', { name: 'Copy check output' })
    await userEvent.tab()
    await expect(copy).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await expect(await canvas.findByRole('button', { name: 'Copied' })).toBeVisible()
    await expect(
      await canvas.findByRole('button', { name: 'Copy check output' }, { timeout: 2500 })
    ).toBeVisible()
  }
}

export const CopyRejected: Story = {
  parameters: clipboardDocs,
  beforeEach: clipboardFixture(checkOutput, true),
  render: () => <CheckRunCopyButton text={checkOutput} label="Copy check output" />,
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Copy check output' }))
    const rejected = await canvas.findByRole('button', { name: "Couldn't copy" })
    await expect(rejected).toBeVisible()
    await userEvent.click(rejected)
    await expect(await canvas.findByRole('button', { name: 'Copied' })).toBeVisible()
  }
}

export const NothingToCopy: Story = {
  render: () => <CheckRunCopyButton text="" label="Copy check output" />,
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Nothing to copy' })).toBeDisabled()
  }
}

export const CopyCode: Story = {
  parameters: {
    ...clipboardDocs,
    // The preview cannot move the real pointer. Apply the product hover rule
    // to the code block host there; Chromium exercises the native rule.
    ...(import.meta.env.MODE === 'test' ? {} : { pseudo: { hover: '.code-block-wrapper' } })
  },
  beforeEach: clipboardFixture(code),
  render: () => (
    <div className="markdown-body max-w-sm rounded-md border bg-card p-3">
      <CodeBlockCopyButton>
        <code>{code}</code>
      </CodeBlockCopyButton>
    </div>
  ),
  async play({ canvas, step, userEvent }) {
    const copy = canvas.getByRole('button', { name: 'Copy code' })
    await step('Reveal the copy button on hover', async () => {
      if (import.meta.env.MODE === 'test') {
        // A static import would evaluate the Vitest-only module in Storybook.
        const { page } = await import('vitest/browser')
        await page.getByText(code, { exact: true }).hover()
      }
      await waitFor(() => expect(copy).toBeVisible())
    })
    await step('Copy the code with the keyboard', async () => {
      await userEvent.tab()
      await expect(copy).toHaveFocus()
      await userEvent.keyboard('{Enter}')
      await expect(await within(copy).findByText('Copied')).toBeVisible()
    })
  }
}
