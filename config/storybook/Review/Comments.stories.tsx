import type { Meta, StoryObj } from '@storybook/react-vite'
import { useEffect, useRef, useState } from 'react'
import { expect, waitFor, within } from 'storybook/test'
import { DiffCommentCard } from '@/components/diff-comments/DiffCommentCard'
import { DiffCommentDraftCard } from '@/components/diff-comments/DiffCommentDraftCard'
import {
  ClearDiffNotesDialog,
  DiffNotesPreviewPopover
} from '@/components/editor/combined-diff/review-controls/combined-diff-notes-popover'
import { ResolveButton } from '@/components/right-sidebar/checks-panel/comment-controls'
import { formatDiffComments } from '@/lib/diff-comments-format'
import { sampleNote } from './diff-data'

type Args = {
  scenario:
    | 'note'
    | 'sent'
    | 'draft'
    | 'thread-draft'
    | 'restored'
    | 'retry'
    | 'saving'
    | 'list'
    | 'empty'
    | 'clear'
    | 'clearing'
    | 'thread'
    | 'resolved'
    | 'read-only'
}

function CommentsPreview({ scenario }: Args): React.JSX.Element {
  const [body, setBody] = useState(sampleNote.body)
  const [sentAt, setSentAt] = useState(
    scenario === 'sent' ? sampleNote.createdAt + 60_000 : undefined
  )
  const [draftOpen, setDraftOpen] = useState(
    scenario === 'draft' ||
      scenario === 'thread-draft' ||
      scenario === 'restored' ||
      scenario === 'retry' ||
      scenario === 'saving'
  )
  const [notes, setNotes] = useState(scenario === 'empty' ? [] : [sampleNote])
  const [clearOpen, setClearOpen] = useState(scenario === 'clear' || scenario === 'clearing')
  const [clipboard, setClipboard] = useState('')
  const [resolved, setResolved] = useState(scenario === 'resolved')
  const rejected = useRef(false)
  const pendingSubmit = useRef<((saved: boolean) => void) | null>(null)
  useEffect(() => () => pendingSubmit.current?.(false), [])
  if (
    scenario === 'list' ||
    scenario === 'empty' ||
    scenario === 'clear' ||
    scenario === 'clearing'
  ) {
    return (
      <>
        <DiffNotesPreviewPopover
          comments={notes}
          totalCount={notes.length}
          copied={Boolean(clipboard)}
          onCopy={() => setClipboard(formatDiffComments(notes))}
          onClear={() => setClearOpen(true)}
        />
        <ClearDiffNotesDialog
          diffCommentCount={notes.length}
          isClearingNotes={scenario === 'clearing'}
          onConfirm={() => {
            setNotes([])
            setClearOpen(false)
            setClipboard('')
          }}
          open={clearOpen}
          setOpen={setClearOpen}
        />
      </>
    )
  }
  if (scenario === 'thread' || scenario === 'resolved' || scenario === 'read-only') {
    return (
      <DiffCommentCard
        lineNumber={sampleNote.lineNumber}
        body="Can we keep this cache duration configurable?"
        author="Sam Rivera"
        quote="ttl=60"
        createdAtLabel="Sep 8"
        headerActions={
          scenario === 'read-only' ? undefined : (
            <ResolveButton
              threadId="storybook-cache-review-thread"
              isResolved={resolved}
              onResolve={(_id, next) => {
                setResolved(next)
                return true
              }}
            />
          )
        }
      />
    )
  }
  if (draftOpen) {
    return (
      <DiffCommentDraftCard
        startLine={1}
        lineNumber={sampleNote.lineNumber}
        restored={scenario === 'restored'}
        placeholder={scenario === 'thread-draft' ? 'Write a review comment' : undefined}
        submitLabel={scenario === 'thread-draft' ? 'Add comment' : undefined}
        initialBody={scenario === 'restored' || scenario === 'saving' ? sampleNote.body : undefined}
        onCancel={() => {
          setBody('')
          setDraftOpen(false)
        }}
        onSubmit={async (next) => {
          if (scenario === 'retry' && !rejected.current) {
            rejected.current = true
            return false
          }
          if (scenario === 'saving') {
            const { promise, resolve } = Promise.withResolvers<boolean>()
            pendingSubmit.current = resolve
            return promise
          }
          setBody(next)
          setDraftOpen(false)
          return true
        }}
      />
    )
  }
  return body ? (
    <DiffCommentCard
      lineNumber={sampleNote.lineNumber}
      body={body}
      sentAt={sentAt}
      author={scenario === 'thread-draft' ? 'Sam Rivera' : undefined}
      onSubmitEdit={async (next) => {
        setBody(next)
        setSentAt(undefined)
        return true
      }}
      onDelete={() => setBody('')}
    />
  ) : (
    <DiffNotesPreviewPopover
      comments={[]}
      totalCount={0}
      copied={false}
      onCopy={() => {}}
      onClear={() => {}}
    />
  )
}

const meta = {
  title: 'Review/Comments',
  parameters: { layout: 'padded' },
  args: { scenario: 'note' },
  render: ({ scenario }) => (
    <div className="quirky-diff-comment-inline max-w-xl rounded-md border border-border bg-background p-4 text-foreground">
      <CommentsPreview key={scenario} scenario={scenario} />
    </div>
  )
} satisfies Meta<Args>

export default meta
type Story = StoryObj<typeof meta>

export const SavedNote: Story = {
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText(sampleNote.body)).toBeVisible()
    await userEvent.hover(canvas.getByText(sampleNote.body))
    await userEvent.click(canvas.getByRole('button', { name: 'Edit note' }))
    const edit = canvas.getByRole('textbox')
    await expect(edit).toHaveFocus()
    await userEvent.clear(edit)
    await userEvent.type(edit, 'Document the new cache expiry.')
    await userEvent.keyboard('{Enter}')
    await expect(await canvas.findByText('Document the new cache expiry.')).toBeVisible()
  }
}

export const SentNote: Story = {
  args: { scenario: 'sent' },
  async play({ canvas }) {
    await expect(canvas.getByText(/Note line 2 sent/i)).toBeVisible()
  }
}

export const Draft: Story = {
  args: { scenario: 'draft' },
  async play({ canvas, userEvent }) {
    const add = canvas.getByRole('button', { name: 'Add note' })
    await expect(add).toBeDisabled()
    await userEvent.type(canvas.getByRole('textbox'), 'Keep this value configurable.')
    await userEvent.keyboard('{Enter}')
    await expect(await canvas.findByText('Keep this value configurable.')).toBeVisible()
  }
}

export const ReviewCommentDraft: Story = {
  args: { scenario: 'thread-draft' },
  async play({ canvas, userEvent }) {
    const comment = canvas.getByPlaceholderText('Write a review comment')
    await expect(comment).toBeVisible()
    await userEvent.type(comment, 'Can this TTL be set per environment?')
    await userEvent.click(canvas.getByRole('button', { name: 'Add comment' }))
    await expect(await canvas.findByText('Can this TTL be set per environment?')).toBeVisible()
  }
}

export const RestoredDraft: Story = {
  args: { scenario: 'restored' },
  async play({ canvas, userEvent }) {
    const draft = canvas.getByRole('textbox')
    await expect(draft).toHaveValue(sampleNote.body)
    await userEvent.click(draft)
    await userEvent.keyboard('{Escape}')
    await expect(canvas.queryByRole('textbox')).not.toBeInTheDocument()
    await expect(canvas.getByRole('button', { name: 'Clear' })).toBeDisabled()
  }
}

export const DraftRetry: Story = {
  args: { scenario: 'retry' },
  async play({ canvas, userEvent }) {
    const draft = canvas.getByRole('textbox')
    const add = canvas.getByRole('button', { name: 'Add note' })
    await userEvent.type(draft, 'Use the configured cache duration.')
    await userEvent.click(add)
    await expect(draft).toHaveValue('Use the configured cache duration.')
    await waitFor(() => expect(add).toBeEnabled())
    await userEvent.click(add)
    await expect(await canvas.findByText('Use the configured cache duration.')).toBeVisible()
  }
}

export const DraftSaving: Story = {
  args: { scenario: 'saving' },
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Add note' }))
    await expect(canvas.getByText('Adding...')).toBeVisible()
    await expect(canvas.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  }
}

export const Notes: Story = {
  args: { scenario: 'list' },
  async play({ canvas }) {
    await expect(canvas.getByText('AI notes')).toBeVisible()
    await expect(canvas.getByText(sampleNote.body)).toBeVisible()
  }
}

export const NotesEmpty: Story = {
  args: { scenario: 'empty' },
  async play({ canvas }) {
    await expect(canvas.getByRole('button', { name: 'Copy' })).toBeDisabled()
    await expect(canvas.getByRole('button', { name: 'Clear' })).toBeDisabled()
  }
}

export const ClearNotes: Story = {
  args: { scenario: 'clear' },
  async play({ canvas, canvasElement, userEvent }) {
    const document = within(canvasElement.ownerDocument.body)
    const dialogRole = { name: 'Clear Notes' }
    await waitFor(() => expect(document.getByRole('dialog', dialogRole)).toBeVisible())
    const dialog = within(document.getByRole('dialog', dialogRole))
    await userEvent.click(dialog.getByRole('button', { name: 'Clear Notes' }))
    await waitFor(() => expect(document.queryByRole('dialog', dialogRole)).not.toBeInTheDocument())
    await expect(canvas.queryByText(sampleNote.body)).not.toBeInTheDocument()
    await waitFor(() => expect(canvas.getByRole('button', { name: 'Clear' })).toBeDisabled())
  }
}

export const ClearingNotes: Story = {
  args: { scenario: 'clearing' },
  async play({ canvasElement }) {
    const document = within(canvasElement.ownerDocument.body)
    const dialogRole = { name: 'Clear Notes' }
    await waitFor(() => expect(document.getByRole('dialog', dialogRole)).toBeVisible())
    const dialog = within(document.getByRole('dialog', dialogRole))
    await expect(dialog.getByRole('button', { name: 'Clear Notes' })).toBeDisabled()
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  }
}

export const OpenThread: Story = {
  args: { scenario: 'thread' },
  async play({ canvas, userEvent }) {
    await expect(canvas.getByText(/Can we keep this cache duration configurable/)).toBeVisible()
    await userEvent.hover(canvas.getByText(/Can we keep this cache duration configurable/))
    await userEvent.click(canvas.getByRole('button', { name: 'Resolve' }))
    await expect(await canvas.findByRole('button', { name: 'Unresolve' })).toBeVisible()
  }
}

export const ResolvedThread: Story = {
  args: { scenario: 'resolved' },
  async play({ canvas, userEvent }) {
    await userEvent.hover(canvas.getByText(/Can we keep this cache duration configurable/))
    await expect(canvas.getByRole('button', { name: 'Unresolve' })).toBeVisible()
  }
}

export const ReadOnlyThread: Story = {
  args: { scenario: 'read-only' },
  async play({ canvas }) {
    await expect(canvas.getByText(/Can we keep this cache duration configurable/)).toBeVisible()
    await expect(canvas.queryByRole('button', { name: /Resolve/ })).not.toBeInTheDocument()
  }
}
