import { useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { getIntlLocale } from '@/i18n/i18n'
import { WorkflowPanelFrame } from '../../../../../shared/plugins/workflow-panel-frame'
import {
  panelGroups,
  type WorkflowPanelSurface
} from '../../../../../shared/plugins/workflow-panel'
import {
  buildPanelDesignTokenCss,
  currentPanelColorScheme
} from '../../right-sidebar/plugin-panel-design-token-css'
import { usePluginPanelThemeRevision } from '../../right-sidebar/use-plugin-panel-theme-revision'
import { createPanelWatchdog } from '../../right-sidebar/plugin-panel-watchdog'
import { X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { CaptureButtons } from '../../plugin-capture/CaptureButtons'
import { ChatTurnEnvContext } from '../turn/chat-turn-env'
import type { ChatCapture } from '../turn/use-chat-capture'
import { HtmlFrame } from '../panels/view-render/HtmlFrame'
import { WorkflowMarkdown } from './WorkflowMarkdown'
import { useRequiredWorkflowEnv, useWorkflowEnv } from './workflow-env'
import type { ChatView } from '../../../../../shared/plugins/chat-workflow'
import '../panels/panels.css'

type Block = ChatView['blocks'][number]
const actionVariants = {
  primary: 'default',
  secondary: 'outline',
  danger: 'destructive',
  warning: 'warning'
} as const

function Artifact({ file }: { file: NonNullable<Block['artifact']> }) {
  const { artifact, update } = useRequiredWorkflowEnv()
  const [pointing, toggle] = useState(false)
  const [wide, expand] = useState(false)
  const [body, set] = useState<string>()
  useEffect(() => {
    let live = true
    void artifact(file.id)
      .then((result) => {
        if (live && result.format === file.format) {
          set(result.content)
        }
      })
      .catch(() => {
        if (live) {
          set('')
        }
      })
    return () => {
      live = false
    }
  }, [artifact, file.id, file.format])
  if (!body) {
    return body === undefined ? null : <p role="alert">Preview unavailable</p>
  }
  return file.format === 'markdown' ? (
    <WorkflowMarkdown text={body} />
  ) : (
    <div
      className={cn(
        'grid gap-2',
        wide && 'absolute inset-0 z-10 overflow-auto scrollbar-sleek bg-background p-4'
      )}
    >
      <div className="flex gap-2">
        <Button variant="outline" size="sm" aria-pressed={wide} onClick={() => expand(!wide)}>
          {wide ? 'Close enlarged preview' : 'Enlarge preview'}
        </Button>
        {file.pointField && (
          <Button
            variant="outline"
            size="sm"
            aria-pressed={pointing}
            onClick={() => toggle(!pointing)}
          >
            {pointing ? 'Cancel selection' : 'Pick position'}
          </Button>
        )}
      </div>
      <div className="relative">
        <HtmlFrame html={body} title={file.id} height={wide ? 800 : 520} interactive />
        {pointing && file.pointField && (
          <button
            type="button"
            aria-label="Select a position on this preview"
            className="absolute inset-0 cursor-crosshair focus-visible:ring-2 focus-visible:ring-ring"
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              const x = event.detail
                ? Math.round((100 * (event.clientX - rect.left)) / rect.width)
                : 50
              const y = event.detail
                ? Math.round((100 * (event.clientY - rect.top)) / rect.height)
                : 50
              update(file.pointField!, `${x},${y}`)
              toggle(false)
              expand(false)
            }}
          />
        )}
      </div>
    </div>
  )
}

function Controls({ block: b, capture }: { block: Block; capture?: ChatCapture }) {
  const { values, update, act, busy, snapshot } = useRequiredWorkflowEnv()
  const [confirmation, set] = useState<string>()
  const content = (
    <fieldset
      className="grid min-w-0 gap-3"
      disabled={busy || !snapshot?.active || snapshot.suspended || snapshot.paused}
    >
      {b.body && <WorkflowMarkdown text={b.body} />}
      {b.html && <HtmlFrame html={b.html} title={b.title ?? b.id} interactive={false} />}
      {b.artifact && <Artifact key={b.artifact.id} file={b.artifact} />}
      {b.messages?.map((m) => (
        <div key={m.id}>
          <strong>{m.author}</strong>
          <WorkflowMarkdown text={m.text} />
        </div>
      ))}
      {b.fields?.map((f) => {
        const value = values[f.id]
        const items = Array.isArray(value) ? value : []
        return (
          <fieldset key={f.id} className="grid gap-2">
            <legend className="mb-1 text-sm font-medium">
              {f.label}
              {f.required ? ' *' : ''}
            </legend>
            {f.hint && <p className="text-xs text-chat-foreground-faint">{f.hint}</p>}
            {f.kind === 'text' ? (
              <Textarea
                aria-label={f.label}
                value={typeof value === 'string' ? value : ''}
                onChange={(e) => update(f.id, e.currentTarget.value)}
              />
            ) : (
              <div className={cn('grid gap-2', b.layout === 'columns' && 'grid-cols-2')}>
                {f.choices?.map((o) => (
                  <div
                    className="rounded-md border border-border p-2 has-checked:border-primary"
                    key={o.id}
                  >
                    <label className="flex cursor-pointer items-start gap-2">
                      <input
                        type={f.kind === 'multi' ? 'checkbox' : 'radio'}
                        name={f.id}
                        className="mt-1 accent-primary"
                        checked={f.kind === 'multi' ? items.includes(o.id) : value === o.id}
                        onChange={(e) =>
                          update(
                            f.id,
                            f.kind === 'multi'
                              ? e.target.checked
                                ? [...items, o.id]
                                : items.filter((i) => i !== o.id)
                              : o.id
                          )
                        }
                      />
                      <span>
                        {o.label}
                        {o.recommended && (
                          <span className="ml-2 text-xs text-chat-foreground-faint">
                            Recommended
                          </span>
                        )}
                      </span>
                    </label>
                    {o.detail && <WorkflowMarkdown text={o.detail} />}
                    {o.preview && (
                      <HtmlFrame html={o.preview} interactive={false} title={o.label} />
                    )}
                  </div>
                ))}
              </div>
            )}
          </fieldset>
        )
      })}
      {b.actions?.length ? (
        <div className="flex flex-wrap gap-2">
          {b.actions.map((a) =>
            confirmation === a.id && a.confirm ? (
              <div role="group" key={a.id} className="grid gap-2">
                <p>
                  {a.confirm === 'launch'
                    ? 'Allow this plugin to launch work with the approved document?'
                    : 'Authorize the content shown in this workflow?'}
                </p>
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    onClick={() => {
                      set(undefined)
                      act(a.id, true)
                    }}
                  >
                    Confirm
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => set(undefined)}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                key={a.id}
                size="sm"
                variant={actionVariants[a.style ?? 'secondary']}
                onClick={() => (a.confirm ? set(a.id) : act(a.id))}
              >
                {a.label}
              </Button>
            )
          )}
        </div>
      ) : null}
    </fieldset>
  )
  if (b.collapsed) {
    return (
      <details className="text-sm">
        <summary className="cursor-pointer py-1 text-chat-foreground-faint">
          {b.title ?? b.id}
        </summary>
        {content}
      </details>
    )
  }
  return (
    <section className={cn('grid min-w-0 gap-2', b.layout !== 'compact' && 'py-1')}>
      {b.title && (
        <div className="flex min-w-0 items-start gap-1">
          <h4 className="min-w-0 flex-1 text-sm font-semibold">{b.title}</h4>
          {capture && snapshot ? (
            <CaptureButtons
              reviewers={capture.reviewers}
              size="icon-xs"
              offer={() =>
                capture.offerOf(
                  { kind: 'card', id: `${snapshot.instanceId}:${b.id}` },
                  [b.title, b.body].filter(Boolean).join('\n'),
                  b.title
                )
              }
            />
          ) : null}
        </div>
      )}
      {content}
    </section>
  )
}

type BlocksProps = { blocks: Block[]; surface: WorkflowPanelSurface; children?: ReactNode }

function WorkflowBlocks({ blocks, surface, children }: BlocksProps) {
  const { snapshot } = useRequiredWorkflowEnv()
  const capture = useRailCapture(surface)
  if (!snapshot || snapshot.suspended) {
    return null
  }
  if (!snapshot.panel || !snapshot.active || snapshot.paused || snapshot.pendingOperation) {
    return (
      <>
        {children}
        {blocks.map((block) => (
          <Controls
            key={`${snapshot.instanceId}.${snapshot.route.generation}.${snapshot.revision}.${block.id}`}
            block={block}
            capture={capture}
          />
        ))}
      </>
    )
  }
  return (
    <PanelBlocks blocks={blocks} surface={surface}>
      {children}
    </PanelBlocks>
  )
}

/** The side panel holds what was decided. The transcript below it holds open questions. */
function useRailCapture(surface: WorkflowPanelSurface): ChatCapture | undefined {
  const env = useContext(ChatTurnEnvContext)
  return surface === 'sidePanel' ? env?.capture : undefined
}

function PanelBlocks({ blocks, surface, children }: BlocksProps) {
  const capture = useRailCapture(surface)
  const { snapshot, values, busy, update, act } = useRequiredWorkflowEnv()
  const themeRevision = usePluginPanelThemeRevision()
  const groups = useMemo(() => panelGroups(blocks), [blocks])
  const theme = useMemo(
    () => ({
      colorScheme: currentPanelColorScheme(),
      tokens: buildPanelDesignTokenCss(),
      revision: themeRevision
    }),
    [themeRevision]
  )
  if (!snapshot || snapshot.suspended) {
    return null
  }
  return (
    <>
      {!groups[0]?.panel && children}
      {groups.map((group, index) => {
        const native = group.blocks.map((block) => (
          <Controls
            key={`${snapshot.instanceId}.${snapshot.route.generation}.${snapshot.revision}.${block.id}`}
            block={block}
            capture={capture}
          />
        ))
        if (!group.panel) {
          return native
        }
        return (
          <WorkflowPanelFrame
            key={group.blocks[0]!.id}
            snapshot={snapshot}
            surface={surface}
            blocks={group.blocks}
            progress={surface === 'sidePanel' && index === 0 ? snapshot.view.progress : undefined}
            values={values}
            busy={busy}
            theme={theme}
            language={getIntlLocale()}
            createWatchdog={createPanelWatchdog}
            onUpdate={(id, value) => update(id, value, true)}
            onAct={(id) => act(id, false, true)}
            fallback={
              <>
                {index === 0 && children}
                {native}
              </>
            }
          />
        )
      })}
    </>
  )
}

export function WorkflowChip({ onOpenPanel }: { onOpenPanel?: () => void }) {
  const env = useRequiredWorkflowEnv()
  if (!env.snapshot?.active) {
    return null
  }
  return (
    <Button size="sm" variant="ghost" onClick={onOpenPanel}>
      {env.state?.progress?.find((p) => p.state === 'current')?.label ?? env.state?.title} ·
      Read-only
    </Button>
  )
}
export function WorkflowTranscriptFooter() {
  const env = useWorkflowEnv()
  if (!env?.snapshot) {
    return null
  }
  const { snapshot, state } = env
  return (
    <section
      className="my-3 grid min-w-0 gap-3 rounded-lg border border-border bg-card p-4 text-sm text-card-foreground"
      aria-label={state?.title}
    >
      {snapshot.suspended ? (
        <p role="status">Workflow unavailable</p>
      ) : snapshot.pendingOperation ? (
        <Button onClick={env.reconcile} disabled={env.busy}>
          Check pending action
        </Button>
      ) : snapshot.paused ? (
        <Button onClick={env.resume} disabled={env.busy}>
          Resume
        </Button>
      ) : (
        <WorkflowBlocks blocks={snapshot.view.blocks} surface="transcript" />
      )}
      {snapshot.active && (
        <Button
          variant="ghost"
          size="sm"
          className="justify-self-start"
          disabled={env.busy}
          onClick={() => void env.exit()}
        >
          Exit workflow
        </Button>
      )}
    </section>
  )
}
export function WorkflowPanel({ onClose }: { onClose: () => void }) {
  const { state, snapshot } = useRequiredWorkflowEnv()
  if (!state || !snapshot?.active || !state.rail) {
    return null
  }
  return (
    <aside className="native-chat-panel-panel native-chat-workflow-panel" aria-label={state.title}>
      <header className="native-chat-panel-panel-header">
        <h3 className="native-chat-panel-panel-title">{state.title}</h3>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={onClose} aria-label="Close">
          <X size={14} />
        </Button>
      </header>
      <div className="grid min-h-0 gap-4 overflow-y-auto scrollbar-sleek p-3 text-sm">
        <WorkflowBlocks blocks={state.rail} surface="sidePanel">
          <ol className="grid gap-1">
            {state.progress?.map((p) => (
              <li
                key={p.id}
                aria-current={p.state === 'current' ? 'step' : undefined}
                className={cn(
                  'rounded-md px-2 py-1',
                  p.state === 'current' ? 'bg-muted font-medium' : 'text-muted-foreground'
                )}
              >
                {p.state === 'past' ? '✓ ' : ''}
                {p.label}
              </li>
            ))}
          </ol>
        </WorkflowBlocks>
      </div>
    </aside>
  )
}
