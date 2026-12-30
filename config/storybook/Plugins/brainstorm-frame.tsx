import { useMemo, useState } from 'react'
import {
  WorkflowChip,
  WorkflowPanel,
  WorkflowTranscriptFooter
} from '@/components/chat/workflows/WorkflowControls'
import { WorkflowEnvContext, type WorkflowEnv } from '@/components/chat/workflows/workflow-env'
import type { ChatValues } from '../../../src/shared/plugins/chat-workflow'
import { buildPluginPanelShellHtml } from '../../../src/shared/plugins/plugin-panel-shell'
import workflowHtml from '../../../plugins/brainstorm/src/ui/workflow.html?raw'
import workflowCss from '../../../plugins/brainstorm/src/ui/workflow.css?raw'
import workflowScript from '../../../plugins/brainstorm/src/ui/workflow.ts?inline'
import {
  brainstormRoute,
  brainstormView,
  initialRetention,
  opensBrainstormRail,
  spec,
  steps,
  type BrainstormScene
} from './brainstorm-data'

const panel = {
  html: buildPluginPanelShellHtml(
    workflowHtml
      .replace('<!-- quirky:inline workflow.css -->', () => `<style>${workflowCss}</style>`)
      .replace(
        '<!-- quirky:inline workflow.ts -->',
        () => `<script>${workflowScript.replaceAll('</script', '<\\/script')}</script>`
      ),
    'workflow'
  )
}

const instanceId = '7f09c350-5598-46c5-8a6d-75183d096a37'
async function artifact(id: string) {
  if (id === 'spec') {
    return { format: 'markdown', content: spec }
  }
  if (id === 'mock-1' || id === 'mock-2') {
    return {
      format: 'html',
      content: `<main><h1>Reading queue</h1><p>Offline · Saved on this device</p><article>Building an offline reading habit</article>${id === 'mock-2' ? '<button type="button">Remove article</button>' : ''}</main>`
    }
  }
  throw new Error(`Unknown Brainstorm fixture artifact: ${id}`)
}

export function BrainstormFrame({
  initial,
  workspace
}: {
  initial: BrainstormScene
  workspace: 'git' | 'folder'
}) {
  const [scene, setScene] = useState(initial)
  const [revision, setRevision] = useState(1)
  const [draft, setDraft] = useState((): ChatValues =>
    initial === 'SidePanelDraft'
      ? {
          'to.retention': steps.EditDecision.to,
          'note.retention-thread': 'Add a Remove action to each saved article.'
        }
      : {}
  )
  const [railOpen, setRailOpen] = useState(() => opensBrainstormRail(initial))
  const [exited, setExited] = useState(false)
  const [comments, setComments] = useState<{ pin?: string; reply?: string }>({})
  const [retention, setRetention] = useState(initialRetention)
  const [edit, setEdit] = useState<{ to: string; returnTo: BrainstormScene }>({
    to: steps.EditDecision.to,
    returnTo: 'SidePanel'
  })
  const env = useMemo<WorkflowEnv>(() => {
    const view = brainstormView(scene, workspace, comments, retention, edit.to)
    const values: ChatValues = {}
    for (const block of [...view.blocks, ...(view.rail ?? [])]) {
      for (const field of block.fields ?? []) {
        const value = draft[field.id] ?? field.initial
        if (value !== undefined) {
          values[field.id] = value
        }
      }
    }

    function show(next: BrainstormScene) {
      setDraft({})
      setRevision((value) => value + 1)
      setScene(next)
    }

    return {
      served: true,
      routes: [brainstormRoute],
      commands: [{ title: brainstormRoute.workflow.title, slashCommand: 'brainstorm' }],
      catalogPending: false,
      state: exited || scene === 'Unavailable' ? null : view,
      snapshot: exited
        ? null
        : scene === 'Unavailable'
          ? { instanceId, revision, active: true, suspended: true }
          : {
              instanceId,
              revision,
              active: scene !== 'Complete',
              suspended: false,
              view,
              route: brainstormRoute,
              draft,
              panel,
              paused: scene === 'Paused',
              ...(scene === 'Pending' && { pendingOperation: 'fixture-approval' })
            },
      values,
      busy: scene === 'Working',
      start: async () => {
        setExited(false)
        show('Questions')
        return true
      },
      exit: async () => {
        setExited(true)
        setRailOpen(false)
        setDraft({})
        setComments({})
        setRetention(initialRetention)
        return true
      },
      update: (id, value) => setDraft((previous) => ({ ...previous, [id]: value })),
      act(id, confirmed) {
        if (
          id === 'submit' &&
          scene === 'Questions' &&
          (values['q.retention'] || values['other.retention'])
        ) {
          show('Approaches')
        } else if (id === 'submit' && scene === 'Approaches' && values.pick) {
          show('MockReview')
        } else if ((id === 'approve' || id === 'skip') && scene === 'MockReview') {
          show('Design')
        } else if (id === 'approve' && scene === 'Design') {
          show('SpecReview')
        } else if (id === 'sign' && confirmed) {
          show('Handoff')
        } else if ((id === 'launch' || id === 'finish') && confirmed) {
          show('Complete')
        } else if (id === 'pause') {
          show('Paused')
        } else if (id === 'retry' || id === 'continue') {
          show('Questions')
        } else if (id === 'edit.retention' && scene !== 'EditDecision') {
          const proposed = values['to.retention']
          if (typeof proposed === 'string' && proposed.trim() && proposed.trim() !== retention) {
            setEdit({ to: proposed.trim(), returnTo: scene })
            show('EditDecision')
          }
        } else if (scene === 'EditDecision' && (id === 'confirm' || id === 'cancel')) {
          if (id === 'confirm') {
            setRetention(edit.to)
          }
          show(edit.returnTo)
        } else if (id.startsWith('comment.') || id === 'reply.retention-thread') {
          const field =
            id === 'reply.retention-thread'
              ? 'note.retention-thread'
              : `note.${id.slice('comment.'.length)}`
          const value = values[field]
          if (typeof value === 'string' && value.trim()) {
            setComments((previous) => ({
              ...previous,
              [id === 'reply.retention-thread' ? 'reply' : 'pin']: value.trim()
            }))
            show(scene)
          }
        }
      },
      reconcile: () => show('Handoff'),
      resume: () => show('Design'),
      artifact,
      markdown: { assets: undefined, onOpenLink: () => {} }
    }
  }, [scene, workspace, comments, retention, edit, draft, exited, revision])

  return (
    <WorkflowEnvContext.Provider value={env}>
      <div className="mx-auto max-w-5xl p-4">
        <WorkflowChip onOpenPanel={() => setRailOpen(true)} />
        <div
          className={
            railOpen ? 'grid grid-cols-[minmax(0,1fr)_minmax(0,20rem)] gap-4' : 'max-w-2xl'
          }
        >
          <WorkflowTranscriptFooter />
          {railOpen && <WorkflowPanel onClose={() => setRailOpen(false)} />}
        </div>
      </div>
    </WorkflowEnvContext.Provider>
  )
}
