import { useCallback, useEffect, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import type { MercuryLearning } from '@/runtime/use-mercury-learning'
import {
  MERCURY_RETAINED_VALUES,
  type MercuryForgetResult,
  type MercuryLearningStatus,
  type MercuryMemoryNote,
  type MercuryNoteExport,
  type MercuryNoteScope,
  type MercuryNoteScopeRef
} from '../../../../shared/mercury-learning'

type Props = {
  status: MercuryLearningStatus
  learning: MercuryLearning
}

function scopeValue(scope: MercuryNoteScopeRef): string {
  return scope.target === 'project' ? `project:${scope.projectId}` : scope.target
}

function scopeFrom(value: string): MercuryNoteScopeRef {
  if (value.startsWith('project:')) {
    return { target: 'project', projectId: value.slice('project:'.length) }
  }
  return value === 'user' ? { target: 'user' } : { target: 'memory' }
}

function retainedLabel(kind: string): string {
  switch (kind) {
    case 'session_transcripts':
      return translate('components.mercury-learning.retained.transcripts', 'chat transcripts')
    case 'session_exports':
      return translate('components.mercury-learning.retained.exports', 'exported chats')
    case 'session_search_index':
      return translate('components.mercury-learning.retained.search', 'the chat search index')
    case 'native_profile_backups':
      return translate('components.mercury-learning.retained.backups', 'Mercury profile backups')
    default:
      return kind
  }
}

function originLabel(note: MercuryMemoryNote): string {
  switch (note.origin) {
    case 'agent':
      return translate('components.mercury-learning.origin.agent', 'Saved by a chat')
    case 'host':
      return translate('components.mercury-learning.origin.host', 'Added by you')
    case 'unknown':
      return translate('components.mercury-learning.origin.unknown', 'Origin unknown')
  }
}

/** One scope of a profile's notes, read straight from its owner. Each change names the revision
 *  you saw, so one that crossed a write by a chat is refused and the notes are read again. */
export function MercuryMemoryNotes({ status, learning }: Props): React.JSX.Element {
  const [scope, setScope] = useState<MercuryNoteScopeRef>({ target: 'memory' })
  const [notes, setNotes] = useState<MercuryNoteScope | null>(null)
  const [draft, setDraft] = useState('')
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const [forgetting, setForgetting] = useState<MercuryMemoryNote | null>(null)
  const [forgotten, setForgotten] = useState<MercuryForgetResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { call, target } = learning
  const request = learning.read

  const read = useCallback(async () => {
    try {
      setNotes(await request<MercuryNoteScope>('mercuryLearning.notesList', { target, scope }))
      setError(null)
    } catch (caught) {
      setNotes(null)
      setError(caught instanceof Error ? caught.message : String(caught))
    }
  }, [request, target, scope])

  useEffect(() => {
    void read()
  }, [read])

  const change = (method: string, params: object, after?: (result: unknown) => void): void => {
    setBusy(true)
    setError(null)
    void call<unknown>(method, { target, scope, ...params })
      .then((result) => after?.(result))
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : String(caught))
      )
      .finally(() => {
        setBusy(false)
        void read()
      })
  }

  const exportAll = (): void => {
    setBusy(true)
    void request<MercuryNoteExport>('mercuryLearning.notesExport', { target })
      .then((exported) => {
        const blob = new Blob([`${JSON.stringify(exported, null, 2)}\n`], {
          type: 'application/json'
        })
        const url = URL.createObjectURL(blob)
        const link = document.createElement('a')
        link.href = url
        link.download = 'mercury-notes.json'
        link.click()
        URL.revokeObjectURL(url)
      })
      .catch((caught: unknown) =>
        setError(caught instanceof Error ? caught.message : String(caught))
      )
      .finally(() => setBusy(false))
  }

  return (
    <section className="flex flex-col gap-2" data-testid="mercury-notes">
      <div className="flex items-center justify-between gap-3">
        <h5 className="text-xs font-medium text-muted-foreground">
          {translate('components.mercury-learning.notes', 'Notes')}
        </h5>
        <div className="flex items-center gap-2">
          <Select value={scopeValue(scope)} onValueChange={(value) => setScope(scopeFrom(value))}>
            <SelectTrigger size="sm" className="w-48" aria-label="Notes scope">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="memory">
                {translate('components.mercury-learning.scope.memory', 'Its own notes')}
              </SelectItem>
              <SelectItem value="user">
                {translate('components.mercury-learning.scope.user', 'About you')}
              </SelectItem>
              {status.projects.map((project) => (
                <SelectItem key={project.id} value={`project:${project.id}`}>
                  {project.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button size="sm" variant="outline" disabled={busy} onClick={exportAll}>
            {translate('components.mercury-learning.export', 'Export')}
          </Button>
        </div>
      </div>
      {notes === null ? null : notes.entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {translate('components.mercury-learning.noNotes', 'No notes here.')}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {notes.entries.map((note) => (
            <li
              key={note.id}
              className="flex flex-col gap-1 rounded-md border border-border p-2"
              data-testid="mercury-note"
            >
              {editing?.id === note.id ? (
                <Textarea
                  value={editing.text}
                  aria-label="Corrected note"
                  onChange={(event) => setEditing({ id: note.id, text: event.target.value })}
                />
              ) : (
                <p className="text-xs whitespace-pre-wrap">{note.text}</p>
              )}
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <Badge variant="outline">{originLabel(note)}</Badge>
                {note.recordedAt ? <span>{new Date(note.recordedAt).toLocaleString()}</span> : null}
                {note.sessionId ? (
                  <span className="font-mono">
                    {translate('components.mercury-learning.fromChat', 'from chat {{id}}', {
                      id: note.sessionId.slice(0, 12)
                    })}
                  </span>
                ) : null}
                <span className="ml-auto flex gap-1">
                  {editing?.id === note.id ? (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                        {translate('components.mercury-learning.cancel', 'Cancel')}
                      </Button>
                      <Button
                        size="sm"
                        disabled={busy || editing.text.trim() === ''}
                        onClick={() => {
                          change('mercuryLearning.noteCorrect', {
                            entryId: note.id,
                            expectedRevision: notes.revision,
                            text: editing.text.trim()
                          })
                          setEditing(null)
                        }}
                      >
                        {translate('components.mercury-learning.saveCorrection', 'Save correction')}
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setEditing({ id: note.id, text: note.text })}
                      >
                        {translate('components.mercury-learning.correct', 'Correct')}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => setForgetting(note)}
                      >
                        {translate('components.mercury-learning.forget', 'Forget…')}
                      </Button>
                    </>
                  )}
                </span>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-start gap-2">
        <Textarea
          value={draft}
          aria-label="New note"
          placeholder={translate('components.mercury-learning.addPlaceholder', 'Add a note…')}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Button
          size="sm"
          disabled={busy || draft.trim() === ''}
          onClick={() => {
            change('mercuryLearning.noteAdd', { text: draft.trim() })
            setDraft('')
          }}
        >
          {translate('components.mercury-learning.add', 'Add')}
        </Button>
      </div>
      {forgotten ? (
        <p className="text-xs text-muted-foreground" data-testid="mercury-note-forgotten">
          {translate(
            'components.mercury-learning.forgottenResult',
            'Forgotten, with {{count}} backups that held it. Still kept: {{retained}}.',
            {
              count: forgotten.backupsRemoved,
              retained: forgotten.retained.map(retainedLabel).join(', ')
            }
          )}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <Dialog
        open={forgetting !== null}
        onOpenChange={(open) => (open ? undefined : setForgetting(null))}
      >
        <DialogContent surface="security">
          <DialogHeader>
            <DialogTitle>
              {translate('components.mercury-learning.forgetTitle', 'Forget this note?')}
            </DialogTitle>
            <DialogDescription>
              {translate(
                'components.mercury-learning.forgetBody',
                'Mercury removes the note, who saved it, and its own backups that hold it. Chats stop recalling it from their next turn. It can’t reach copies in {{retained}}; those keep it until they are deleted.',
                { retained: MERCURY_RETAINED_VALUES.map(retainedLabel).join(', ') }
              )}
            </DialogDescription>
          </DialogHeader>
          <p className="text-xs whitespace-pre-wrap">{forgetting?.text}</p>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setForgetting(null)}>
              {translate('components.mercury-learning.cancel', 'Cancel')}
            </Button>
            <Button
              variant="destructive"
              disabled={busy || notes === null}
              onClick={() => {
                if (forgetting && notes) {
                  change(
                    'mercuryLearning.noteForget',
                    { entryId: forgetting.id, expectedRevision: notes.revision },
                    (result) => setForgotten(readForgotten(result))
                  )
                }
                setForgetting(null)
              }}
            >
              {translate('components.mercury-learning.forgetConfirm', 'Forget')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}

function readForgotten(result: unknown): MercuryForgetResult | null {
  if (typeof result !== 'object' || result === null) {
    return null
  }
  const backupsRemoved = 'backupsRemoved' in result ? result.backupsRemoved : null
  const retained = 'retained' in result ? result.retained : null
  const revision = 'revision' in result ? result.revision : null
  return typeof backupsRemoved === 'number' &&
    typeof revision === 'number' &&
    Array.isArray(retained)
    ? {
        backupsRemoved,
        revision,
        retained: retained.filter((entry): entry is string => typeof entry === 'string')
      }
    : null
}
