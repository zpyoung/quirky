import { useLayoutEffect, useState, type ComponentType } from 'react'
import { z } from 'zod'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { TooltipProvider } from '@/components/ui/tooltip'
import { ISSUE_KINDS } from '../../../plugins/issues/src/issue-types'
import { createIssuesData, projectKey } from '../issues-data'
import { IssueInspector } from './inspector'
import { kindLabel } from './issue-parts'
import type { DesignProps } from './model'

const mutation = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), value: z.object({ issue: z.object({ id: z.string() }) }) }),
  z.object({ ok: z.literal(false), message: z.string() })
])

type PreviewProps = {
  layout: ComponentType<DesignProps>
  details: 'drawer' | 'split' | 'dialog'
  dark: boolean
}

// Render the concepts in the story DOM so CoLab can anchor feedback without relaxing the plugin sandbox.
export function DesignPreview({ layout: Layout, details, dark }: PreviewProps) {
  const [data] = useState(() => createIssuesData(false))
  const [issues, setIssues] = useState(data.records)
  const [current, open] = useState(details === 'split' ? 'QRK-1' : '')
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const selected = data.detail(current)
  const close = () => open('')
  useLayoutEffect(() => {
    const root = document.documentElement.classList
    const wasDark = root.contains('dark')
    root.toggle('dark', dark)
    return () => {
      root.toggle('dark', wasDark)
    }
  }, [dark])

  function save(name: 'create' | 'update' | 'comment', input: Record<string, unknown>) {
    const result = mutation.parse(data.invoke('panel.action', { projectKey, name, input }))
    if (!result.ok) {
      setError(result.message)
      return
    }
    setError('')
    setIssues(data.records())
    if (name === 'create') {
      setCreating(false)
      open(result.value.issue.id)
    }
  }
  const move: DesignProps['move'] = (issue, status) =>
    save('update', { id: issue.id, ifRevision: issue.revision, status })
  const comment = (body: string) => save('comment', { id: current, body })
  const showDetail = details === 'dialog' && !!selected

  return (
    <TooltipProvider delayDuration={400}>
      {/* CoLab measures natural height with a zero-height viewport before showing a story. */}
      <main className="flex h-dvh min-h-96 min-w-0 flex-col overflow-hidden bg-background text-foreground">
        {error && !creating && !showDetail && (
          <p className="p-3 text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <Layout
          issues={issues}
          selected={selected}
          open={open}
          close={close}
          create={() => setCreating(true)}
          move={move}
          comment={comment}
        />
      </main>
      <Dialog
        open={creating || showDetail}
        onOpenChange={(visible) => {
          if (!visible) {
            setError('')
            if (creating) {
              setCreating(false)
            } else {
              close()
            }
          }
        }}
      >
        <DialogContent scrollable aria-describedby={undefined} className="sm:max-w-xl">
          {creating ? (
            <form
              className="space-y-5"
              onSubmit={(event) => {
                event.preventDefault()
                save('create', Object.fromEntries(new FormData(event.currentTarget)))
              }}
            >
              <DialogTitle>New issue</DialogTitle>
              <div className="space-y-2">
                <Label htmlFor="new-title">Title</Label>
                <Input
                  id="new-title"
                  name="title"
                  required
                  maxLength={300}
                  placeholder="What needs to change?"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="new-description">Description</Label>
                <Textarea
                  id="new-description"
                  name="description"
                  rows={4}
                  placeholder="Add context or steps to reproduce…"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="new-kind">Kind</Label>
                <Select name="kind" defaultValue="task">
                  <SelectTrigger id="new-kind">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ISSUE_KINDS.map((kind) => (
                      <SelectItem key={kind} value={kind}>
                        {kindLabel[kind]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <DialogFooter>
                <DialogClose asChild>
                  <Button type="button" variant="ghost">
                    Cancel
                  </Button>
                </DialogClose>
                <Button>File issue</Button>
              </DialogFooter>
            </form>
          ) : (
            showDetail &&
            selected && (
              <>
                <DialogTitle className="sr-only">{selected.issue.id} details</DialogTitle>
                <IssueInspector key={current} detail={selected} move={move} comment={comment} />
              </>
            )
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </DialogContent>
      </Dialog>
    </TooltipProvider>
  )
}
