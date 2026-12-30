import { useEffect, useId, useState } from 'react'
import type { Meta, StoryObj } from '@storybook/react-vite'
import { toast } from 'sonner'
import { expect, waitFor, within } from 'storybook/test'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger
} from '@/components/ui/dialog'
import { Progress } from '@/components/ui/progress'
import { SecuritySurface } from '@/components/ui/security-surface'
import { Toaster } from '@/components/ui/sonner'

const meta = { title: 'Controls/Status', parameters: { layout: 'padded' } } satisfies Meta
export default meta
type Story = StoryObj<typeof meta>

export const StatusBadges: Story = {
  render: () => (
    <ul aria-label="Workspace statuses" className="flex flex-wrap items-center gap-2">
      <li>
        <Badge>Active</Badge>
      </li>
      <li>
        <Badge variant="secondary">Queued</Badge>
      </li>
      <li>
        <Badge variant="outline">Draft</Badge>
      </li>
      <li>
        <Badge variant="destructive">Blocked</Badge>
      </li>
      <li>
        <Badge variant="dot">
          <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
          Connected
        </Badge>
      </li>
      <li>
        <Badge variant="hostContext">Build host</Badge>
      </li>
      <li>
        <Badge variant="promptPill" data-selected="true">
          README.md
        </Badge>
      </li>
    </ul>
  ),
  async play({ canvas }) {
    await expect(canvas.getByText('Blocked')).toBeVisible()
    await expect(canvas.getByText('Build host')).toBeVisible()
  }
}

export const DeterminateProgress: Story = {
  render: () => (
    <div className="max-w-sm space-y-2">
      <p className="text-sm">Indexing files · 64%</p>
      <Progress aria-label="Indexing files" value={64} />
    </div>
  ),
  async play({ canvas }) {
    await expect(canvas.getByRole('progressbar', { name: 'Indexing files' })).toHaveAttribute(
      'aria-valuenow',
      '64'
    )
  }
}

export const IndeterminateProgress: Story = {
  render: () => (
    <div className="max-w-sm space-y-2">
      <p className="text-sm">Waiting for file count…</p>
      <Progress aria-label="Preparing index" value={null} />
    </div>
  ),
  async play({ canvas }) {
    await expect(canvas.getByText('Waiting for file count…')).toBeVisible()
    await expect(canvas.getByRole('progressbar', { name: 'Preparing index' })).not.toHaveAttribute(
      'aria-valuenow'
    )
  }
}

function ToastExample({ failed = false }: { failed?: boolean }) {
  const toasterId = useId()
  const initialId = `${toasterId}-initial`
  const retryId = `${toasterId}-retry`
  const [retried, setRetried] = useState(false)
  useEffect(
    () => () => {
      toast.dismiss(initialId)
      toast.dismiss(retryId)
    },
    [initialId, retryId]
  )
  return (
    <div className="space-y-3">
      <Button
        variant="outline"
        onClick={() => {
          if (!failed) {
            toast.success('Draft saved locally', { toasterId, id: initialId })
            return
          }
          setRetried(false)
          toast.error('Could not save the draft', {
            toasterId,
            id: initialId,
            description: 'Your changes are still in the editor.',
            action: {
              label: 'Retry',
              onClick: () => {
                setRetried(true)
                toast.success('Draft saved locally', { toasterId, id: retryId })
              }
            }
          })
        }}
      >
        Save draft
      </Button>
      {retried && <p role="status">Saved after retry</p>}
      <Toaster id={toasterId} duration={Infinity} closeButton />
    </div>
  )
}

export const SavedToast: Story = {
  render: () => <ToastExample />,
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Save draft' }))
    await waitFor(() => expect(canvas.getByText('Draft saved locally')).toBeVisible())
  }
}

export const RetryToast: Story = {
  render: () => <ToastExample failed />,
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Save draft' }))
    await waitFor(() =>
      expect(canvas.getByText('Your changes are still in the editor.')).toBeVisible()
    )
    await userEvent.click(canvas.getByRole('button', { name: 'Retry' }))
    await expect(canvas.getByRole('status')).toHaveTextContent('Saved after retry')
    await waitFor(() => expect(canvas.getByText('Draft saved locally')).toBeVisible())
  }
}

function PendingSave() {
  const toasterId = useId()
  useEffect(
    () => () => {
      toast.dismiss(toasterId)
    },
    [toasterId]
  )
  return (
    <>
      <Button
        variant="outline"
        onClick={() => toast.loading('Saving draft…', { toasterId, id: toasterId })}
      >
        Save draft
      </Button>
      <Toaster id={toasterId} closeButton />
    </>
  )
}

export const LoadingToast: Story = {
  render: () => <PendingSave />,
  async play({ canvas, userEvent }) {
    await userEvent.click(canvas.getByRole('button', { name: 'Save draft' }))
    await waitFor(() => expect(canvas.getByText('Saving draft…')).toBeVisible())
  }
}

function TrustPrompt() {
  const [denied, setDenied] = useState(false)
  return (
    <SecuritySurface>
      <section
        aria-label="Permission request"
        className="max-w-sm space-y-3 rounded-md border bg-background p-4 text-foreground"
      >
        <h2 className="font-semibold">Workspace access requested</h2>
        <p className="text-sm text-muted-foreground">
          The plugin wants to read the current workspace.
        </p>
        {denied ? (
          <p role="status">Access not granted.</p>
        ) : (
          <Dialog>
            <DialogTrigger asChild>
              <Button variant="outline">Review request</Button>
            </DialogTrigger>
            <DialogContent surface="security" size="compact">
              <DialogTitle>Review workspace access</DialogTitle>
              <DialogDescription>
                The plugin has not been granted access to your files.
              </DialogDescription>
              <DialogFooter>
                <DialogClose asChild>
                  <Button variant="outline" onClick={() => setDenied(true)}>
                    Deny access
                  </Button>
                </DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </section>
    </SecuritySurface>
  )
}

export const SecurityPermission: Story = {
  render: () => <TrustPrompt />,
  async play({ canvas, canvasElement, userEvent }) {
    await expect(canvas.getByRole('region', { name: 'Permission request' })).toBeVisible()
    await userEvent.click(canvas.getByRole('button', { name: 'Review request' }))
    const page = within(canvasElement.ownerDocument.body)
    const dialog = await waitFor(async () => {
      const prompt = page.getByRole('dialog', { name: 'Review workspace access' })
      await expect(
        within(prompt).getByText('The plugin has not been granted access to your files.')
      ).toBeVisible()
      return prompt
    })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Deny access' }))
    await waitFor(() => expect(dialog).not.toBeInTheDocument())
    await waitFor(() => expect(canvas.getByRole('status')).toHaveTextContent('Access not granted.'))
  }
}
