import { useState } from 'react'
import type { Proposal } from '../../../../shared/plugins/plugin-workflows'
import { translate } from '@/i18n/i18n'
import { Button } from '../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '../ui/dialog'

export function PluginProposalReview({
  pluginKey,
  generation
}: {
  pluginKey: string
  generation: string
}) {
  const [items, setItems] = useState<Proposal[]>([])
  const [loadedAt, setLoadedAt] = useState(0)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  async function read(decision?: { proposal: Proposal; approve: boolean }) {
    const target = { pluginKey, expectedGeneration: generation }
    setBusy(true)
    setFailed(false)
    try {
      const manage = window.api.plugins.manage
      if (!manage) {
        throw new Error('unsupported_contract')
      }
      if (decision) {
        const {
          proposal: { operationId, digest },
          approve
        } = decision
        const result = await manage({ ...target, action: 'decide', operationId, digest, approve })
        if (result.conflict) {
          throw new Error('revision_conflict')
        }
      }
      const result = await manage({ ...target, action: 'proposals' })
      if (!result.proposals || result.conflict) {
        throw new Error('revision_conflict')
      }
      setLoadedAt(Date.now())
      setItems(result.proposals)
    } catch {
      setItems([])
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  const title = translate('auto.components.settings.PluginWorkflows.review', 'Review issue drafts')
  const states = {
    pending: translate('auto.components.settings.PluginWorkflows.pending', 'Pending'),
    refused: translate('auto.components.settings.PluginWorkflows.refused', 'Declined'),
    applied: translate('auto.components.settings.PluginWorkflows.applied', 'Created'),
    uncertain: translate(
      'auto.components.settings.PluginWorkflows.uncertain',
      'Unknown outcome. Verify in Issues.'
    )
  }
  return (
    <Dialog
      onOpenChange={(open) => {
        if (open && !busy) {
          void read()
        }
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          {title}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[80vh] overflow-y-auto scrollbar-sleek">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {pluginKey} ·{' '}
            {translate(
              'auto.components.settings.PluginWorkflows.hint',
              'Approval creates this task as you. Check the project and the plugin’s text first.'
            )}
          </DialogDescription>
        </DialogHeader>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => void read()}>
          {translate('auto.components.settings.PluginWorkflows.refresh', 'Refresh')}
        </Button>
        {failed ? (
          <p role="alert" className="text-sm text-destructive">
            {translate(
              'auto.components.settings.PluginWorkflows.failed',
              'Could not confirm the result. Refresh and check Issues before retrying.'
            )}
          </p>
        ) : !items.length && !busy ? (
          <p className="text-sm text-muted-foreground">
            {translate('auto.components.settings.PluginWorkflows.empty', 'No drafts')}
          </p>
        ) : null}
        {items.map((p) => (
          <section key={p.digest} className="min-w-0 space-y-2 break-words border-t pt-3 text-sm">
            <p className="font-medium">
              {p.projectId} · {p.workspace} · {p.projectKeys.join(', ')} · #{p.baseRevision}
            </p>
            <p className="text-xs text-muted-foreground">
              {p.contract} · {p.actor} · {p.operationId}
            </p>
            <div className="space-y-1 rounded-md border bg-muted/40 p-3">
              <h3 className="font-medium">{p.draft.title}</h3>
              <p className="whitespace-pre-wrap">{p.draft.description}</p>
            </div>
            <p className="break-all font-mono text-xs text-muted-foreground">
              {p.codeRevision}
              <br />
              {p.digest}
            </p>
            <p>
              {states[p.status]} {p.reference}
            </p>
            {p.status === 'pending' ? (
              <>
                <p className="text-xs text-muted-foreground">
                  {translate(
                    'auto.components.settings.PluginWorkflows.expires',
                    'Expires {{date}}',
                    { date: new Date(p.expiresAt).toLocaleString() }
                  )}
                </p>
                <div className="flex justify-end gap-2">
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => void read({ proposal: p, approve: false })}
                  >
                    {translate('auto.components.settings.PluginWorkflows.decline', 'Decline')}
                  </Button>
                  <Button
                    disabled={busy || p.expiresAt <= loadedAt}
                    onClick={() => void read({ proposal: p, approve: true })}
                  >
                    {translate('auto.components.settings.PluginWorkflows.create', 'Create task')}
                  </Button>
                </div>
              </>
            ) : null}
          </section>
        ))}
      </DialogContent>
    </Dialog>
  )
}
