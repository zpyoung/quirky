import { useEffect, useState, useCallback, useMemo, useRef } from 'react'
import { watchWorkflows } from './workflow-changes'
import { View, Text } from 'react-native'
import { useMobileUiLocale } from '../../i18n/use-mobile-translation'
import {
  localizedWorkflowRoute,
  type WorkflowRoute,
  type WorkflowSnapshot
} from '../../../../src/shared/rpc-contract/agent-session-workflow-params'
import type { ChatEvent, ChatValues, ChatView } from '../../../../src/shared/plugins/chat-workflow'
import { createWorkflowDraftQueue } from '../../../../src/shared/plugins/workflow-draft-queue'
import { agentSessionWriteFailureNotice } from '../../../../src/shared/agent-session-refusal-notice'
import type { StructuredAgentLatestWorkflow } from '../../../../src/shared/structured-agent-session-latest-workflow'
import type { AgentSessionHistoryResult } from '../../../../src/shared/agent-session-wire'
import { structuredAgentSessionPayloadFingerprint } from '../../../../src/shared/structured-agent-session-mutation'
import type { RpcClient } from '../../transport/rpc-client'
import {
  agentSessionThrownWriteNotice,
  callAgentSession
} from '../mobile-structured-agent-session-rpc'
import { structuredSessionOperationId } from '../structured-session-operation-id'
import {
  WorkflowButton,
  WorkflowChoiceRow,
  WorkflowMarkdown,
  WorkflowPreview,
  WorkflowTextField,
  workflowStyles as styles
} from './WorkflowFields'
import { canRenderWorkflowPanels, WorkflowCardSurface } from './WorkflowCardSurface'

type ActiveSnapshot = Extract<WorkflowSnapshot, { suspended: false }>
type LocalDraft = { client: RpcClient; key: string; values: ChatValues }
const NO_ROUTES: WorkflowRoute[] = []

export function useMobileWorkflow(
  source: { client: RpcClient; sessionId: string } | null,
  latestWorkflow: StructuredAgentLatestWorkflow | undefined,
  /** Takes a failed start's words: the card can be absent, scrolled away or cleared by a disconnect. */
  onStartError?: (message: string) => void
) {
  const language = useMobileUiLocale()
  const client = source?.client
  const sessionId = source?.sessionId
  /** Null until the host has first answered on this connection. */
  const [answer, catalog] = useState<WorkflowRoute[] | null>(null)
  const routes = answer ?? NO_ROUTES
  const [includePanel] = useState(canRenderWorkflowPanels)
  const [loaded, set] = useState<{ client: RpcClient; sessionId: string; data: WorkflowSnapshot }>()
  const snapshot =
    loaded && loaded.client === client && loaded.sessionId === sessionId ? loaded.data : null
  const readRequest = useRef(0)
  const [error, report] = useState('')
  const [busy, lock] = useState(false)
  const acting = useRef(false)
  const [updated, reload] = useState(0)
  useEffect(() => {
    let live = true
    catalog(null)
    if (!client) {
      return
    }
    let latest = 0
    let answered = false
    const settle = (request: number, rows: WorkflowRoute[]) => {
      if (live && request === latest) {
        answered = true
        catalog(rows)
      }
    }
    const refresh = () => {
      const request = ++latest
      if (!answered) {
        catalog(null)
      }
      void callAgentSession<WorkflowRoute[]>(client, 'plugins.workflowCatalog', {})
        .then((rows) =>
          settle(
            request,
            rows.map((route) => localizedWorkflowRoute(route, language))
          )
        )
        .catch(() => settle(request, NO_ROUTES))
    }
    refresh()
    const stop = watchWorkflows(client, (connected) => {
      if (!connected) {
        latest++
        readRequest.current++
        answered = false
        catalog(NO_ROUTES)
        set(undefined)
        return
      }
      if (live) {
        refresh()
        reload((n) => n + 1)
      }
    })
    return () => {
      live = false
      stop()
    }
  }, [client, sessionId, language])
  useEffect(() => {
    if (!client || !sessionId || (!latestWorkflow && !updated)) {
      return
    }
    const request = ++readRequest.current
    void callAgentSession<WorkflowSnapshot | null>(client, 'agentSession.workflow.read', {
      sessionId,
      ...(includePanel ? { includePanel: true } : {})
    })
      .then((data) => {
        if (request === readRequest.current) {
          set(data ? { client, sessionId, data } : undefined)
        }
      })
      .catch(() => {
        if (request === readRequest.current) {
          set(undefined)
        }
      })
    return () => {
      readRequest.current++
    }
  }, [client, sessionId, latestWorkflow, updated, includePanel])
  const artifact = useCallback(
    async (id: string) => {
      if (!client) {
        throw new Error('Disconnected')
      }
      return callAgentSession<{ content: string; format: string }>(
        client,
        'agentSession.workflow.artifact',
        { sessionId, instanceId: snapshot?.instanceId, revision: snapshot?.revision, id }
      )
    },
    [client, sessionId, snapshot?.instanceId, snapshot?.revision]
  )
  const current = snapshot && !snapshot.suspended ? snapshot : null
  const panel =
    includePanel && current?.panel && current.active && !current.paused && !current.pendingOperation
      ? current
      : null
  const [draft, edit] = useState<LocalDraft>()
  const latestDraft = useRef<LocalDraft | undefined>(undefined)
  const key = JSON.stringify([
    sessionId,
    snapshot?.instanceId,
    current?.view.stepId,
    current?.route.generation,
    current?.route.revision,
    panel?.revision
  ])
  const storedValues = useMemo(() => {
    const initial: ChatValues = {}
    for (const blocks of [current?.view.blocks, current?.view.rail]) {
      for (const block of blocks ?? []) {
        for (const f of block.fields ?? []) {
          if (f.initial !== undefined) {
            initial[f.id] = f.initial
          }
        }
      }
    }
    return Object.assign(initial, current?.draft)
  }, [current])
  const edited = draft?.key === key && draft.client === client ? draft.values : undefined
  const values = useMemo(
    () => (edited ? { ...storedValues, ...edited } : storedValues),
    [storedValues, edited]
  )
  const draftQueueKey = panel ? key : null
  const draftQueue = useMemo(
    () => (client && draftQueueKey ? createWorkflowDraftQueue() : null),
    [client, draftQueueKey]
  )
  useEffect(() => () => draftQueue?.clear(), [draftQueue])

  async function send(
    fields: Record<string, unknown>,
    exit = false,
    quiet = false,
    onError?: (message: string) => void
  ) {
    if (!client || !sessionId) {
      return false
    }
    if (!quiet && acting.current) {
      onError?.(agentSessionWriteFailureNotice('command'))
      return false
    }
    if (!quiet) {
      acting.current = true
      lock(true)
      report('')
    }
    let requested = false
    try {
      const drafts = quiet || exit ? null : draftQueue?.flush()
      if (drafts && !(await drafts)) {
        onError?.(agentSessionWriteFailureNotice('command'))
        return false
      }
      const history = await callAgentSession<AgentSessionHistoryResult>(
        client,
        'agentSession.history',
        { sessionId, direction: 'tail', limit: 1 }
      )
      const fence = history.ok ? history.page.fence : (history.fence ?? history.page.fence)
      if (!fence) {
        throw new Error('Reconnect before answering')
      }
      const method = exit ? 'agentSession.workflow.exit' : 'agentSession.workflow.act'
      requested = true
      await callAgentSession(client, method, {
        envelope: {
          sessionId,
          clientOperationId: structuredSessionOperationId(),
          expectedRuntimeFence: fence,
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method,
            sessionId,
            fields
          })
        },
        ...fields
      })
      return true
    } catch (e) {
      if (onError) {
        onError(
          requested
            ? agentSessionThrownWriteNotice(e, 'command')
            : agentSessionWriteFailureNotice('command')
        )
      } else {
        report(String(e))
      }
      return false
    } finally {
      if (!quiet) {
        acting.current = false
        lock(false)
        reload((n) => n + 1)
      }
    }
  }
  function dispatch(
    route: WorkflowRoute,
    event: ChatEvent | { kind: 'reconcile'; operationId: string },
    confirmed = false,
    binding?: ActiveSnapshot
  ) {
    return send(
      {
        event,
        confirmed,
        pluginKey: route.pluginKey,
        workflowId: route.workflow.id,
        generation: route.generation,
        expectedRevision: event.kind === 'start' ? 0 : snapshot?.revision,
        stepId: event.kind === 'start' ? null : current?.view.stepId,
        ...(binding
          ? { instanceId: binding.instanceId, panelRevision: binding.route.revision }
          : {})
      },
      false,
      event.kind === 'draft',
      event.kind === 'start' ? onStartError : undefined
    )
  }
  function localValues() {
    const latest = latestDraft.current
    return latest?.key === key && latest.client === client ? latest.values : undefined
  }
  function update(id: string, value: string | string[], binding?: ActiveSnapshot) {
    if (!client || !current || acting.current) {
      return
    }
    const next = { client, key, values: { ...localValues(), [id]: value } }
    latestDraft.current = next
    edit(next)
    const fields = binding ? { [id]: value } : { ...storedValues, ...next.values }
    const save = (values: ChatValues) =>
      dispatch(current.route, { kind: 'draft', values }, false, binding)
    if (draftQueue) {
      draftQueue.enqueue(fields, Boolean(binding), save)
    } else {
      void save(fields)
    }
  }
  function act(id: string, confirmed: boolean, binding?: ActiveSnapshot) {
    if (!current) {
      return
    }
    const staged = !binding && latestDraft.current !== draft ? localValues() : undefined
    const input = binding ? {} : staged ? { ...storedValues, ...staged } : values
    void dispatch(current.route, { kind: 'action', id, values: input }, confirmed, binding)
  }
  return {
    snapshot,
    routes,
    routesPending: client !== undefined && answer === null,
    error,
    busy,
    values,
    artifact,
    start: (route: WorkflowRoute, text: string) => dispatch(route, { kind: 'start', text }),
    update: (id: string, value: string | string[]) => update(id, value),
    updateFromPanel: (id: string, value: string | string[]) => {
      if (panel) {
        update(id, value, panel)
      }
    },
    act: (id: string, confirmed = false) => act(id, confirmed),
    actFromPanel: (id: string) => {
      if (panel) {
        act(id, false, panel)
      }
    },
    reconcile: () => {
      if (current?.pendingOperation) {
        void dispatch(current.route, { kind: 'reconcile', operationId: current.pendingOperation })
      }
    },
    resume: () => {
      if (current) {
        void dispatch(current.route, { kind: 'resume' })
      }
    },
    exit: () =>
      void send({ instanceId: snapshot?.instanceId, expectedRevision: snapshot?.revision }, true)
  }
}
type Model = ReturnType<typeof useMobileWorkflow>
type Block = ChatView['blocks'][number]
function Artifact({
  file,
  update,
  load
}: {
  file: NonNullable<Block['artifact']>
  update: Model['update']
  load: Model['artifact']
}) {
  const [content, set] = useState('')
  useEffect(() => {
    let live = true
    void load(file.id)
      .then((r) => {
        if (live && file.format === r.format) {
          set(r.content)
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
  }, [file.id, file.format, load])
  if (!content) {
    return null
  }
  return file.format === 'markdown' ? (
    <WorkflowMarkdown text={content} />
  ) : (
    <WorkflowPreview
      title={file.id}
      html={content}
      onPoint={file.pointField ? (value) => update(file.pointField!, value) : undefined}
    />
  )
}
function CardBlock({ model, block: b }: { model: Model; block: Block }) {
  const [closed, collapse] = useState(Boolean(b.collapsed))
  const [confirm, ask] = useState('')
  const { values, update, busy, act } = model
  return (
    <View style={styles.section}>
      {b.collapsed ? (
        <WorkflowButton
          disabled={false}
          label={b.title ?? b.id}
          onPress={() => collapse(!closed)}
        />
      ) : b.title ? (
        <Text style={styles.heading}>{b.title}</Text>
      ) : null}
      {closed ? null : (
        <>
          {b.body ? <WorkflowMarkdown text={b.body} /> : null}
          {b.html ? <WorkflowPreview html={b.html} title={b.title ?? b.id} /> : null}
          {b.artifact ? <Artifact update={update} file={b.artifact} load={model.artifact} /> : null}
          {b.messages?.map((m) => (
            <View key={m.id}>
              <Text style={styles.eyebrow}>{m.author}</Text>
              <WorkflowMarkdown text={m.text} />
            </View>
          ))}
          {b.fields?.map((f) => {
            const value = values[f.id]
            const items = Array.isArray(value) ? value : []
            return (
              <View key={f.id} style={styles.section}>
                <Text style={styles.heading}>{f.label}</Text>
                {f.hint ? <Text style={styles.muted}>{f.hint}</Text> : null}
                {f.kind === 'text' ? (
                  <WorkflowTextField
                    value={typeof value === 'string' ? value : ''}
                    placeholder={f.label}
                    disabled={busy}
                    onChangeText={(text) => update(f.id, text)}
                  />
                ) : (
                  <View
                    style={
                      b.layout === 'columns'
                        ? { flexDirection: 'row', flexWrap: 'wrap' }
                        : undefined
                    }
                  >
                    {f.choices?.map((o) => (
                      <WorkflowChoiceRow
                        key={o.id}
                        label={o.label}
                        description={o.detail}
                        badge={o.recommended ? 'Recommended' : undefined}
                        selected={items.includes(o.id) || value === o.id}
                        multi={f.kind === 'multi'}
                        disabled={busy}
                        onPress={() =>
                          update(
                            f.id,
                            f.kind === 'multi'
                              ? items.includes(o.id)
                                ? items.filter((i) => i !== o.id)
                                : [...items, o.id]
                              : o.id
                          )
                        }
                      >
                        {o.preview ? <WorkflowPreview html={o.preview} title={o.label} /> : null}
                      </WorkflowChoiceRow>
                    ))}
                  </View>
                )}
              </View>
            )
          })}
          {b.actions?.map((a) =>
            a.confirm && confirm === a.id ? (
              <View key={a.id}>
                <WorkflowButton
                  variant="primary"
                  disabled={busy}
                  label={
                    a.confirm === 'launch'
                      ? 'Confirm launch with approved document'
                      : 'Approve reviewed content'
                  }
                  onPress={() => {
                    ask('')
                    act(a.id, true)
                  }}
                />
                <WorkflowButton disabled={busy} label="Cancel" onPress={() => ask('')} />
              </View>
            ) : (
              <WorkflowButton
                key={a.id}
                label={a.label}
                disabled={busy}
                variant={a.style}
                onPress={() => (a.confirm ? ask(a.id) : act(a.id))}
              />
            )
          )}
        </>
      )}
    </View>
  )
}
function NativeWorkflowBlocks({
  blocks,
  progress,
  model
}: {
  blocks: ChatView['blocks']
  progress?: ChatView['progress']
  model: Model
}) {
  return (
    <>
      {progress?.map((p) => (
        <Text key={p.id} style={p.state === 'current' ? styles.heading : styles.muted}>
          {p.label}
        </Text>
      ))}
      {blocks.map((block) => (
        <CardBlock key={block.id} model={model} block={block} />
      ))}
    </>
  )
}

function WorkflowCardSurfaces({
  model,
  snapshot,
  rail
}: {
  model: Model
  snapshot: ActiveSnapshot
  rail: boolean
}) {
  const { view } = snapshot
  const props = {
    snapshot,
    values: model.values,
    busy: model.busy,
    onUpdate: model.updateFromPanel,
    onAct: model.actFromPanel,
    renderNative: (blocks: ChatView['blocks'], progress?: ChatView['progress']) => (
      <NativeWorkflowBlocks
        key={`${snapshot.instanceId}.${snapshot.route.generation}.${snapshot.revision}`}
        model={model}
        blocks={blocks}
        progress={progress}
      />
    )
  }
  return (
    <>
      {rail ? (
        <WorkflowCardSurface
          {...props}
          surface="sidePanel"
          blocks={view.rail ?? []}
          progress={view.progress}
        />
      ) : null}
      <WorkflowCardSurface {...props} surface="transcript" blocks={view.blocks} />
    </>
  )
}

export function WorkflowCard({ model }: { model: Model }) {
  const { snapshot, busy, error } = model
  const [rail, toggle] = useState(false)
  if (!snapshot) {
    return null
  }
  return (
    <View style={styles.section}>
      {snapshot.suspended ? (
        <Text style={styles.muted}>Workflow unavailable</Text>
      ) : snapshot.pendingOperation ? (
        <WorkflowButton disabled={busy} onPress={model.reconcile} label="Check pending action" />
      ) : snapshot.paused ? (
        <WorkflowButton disabled={busy} onPress={model.resume} label="Resume" />
      ) : (
        <>
          <WorkflowButton
            disabled={false}
            label={snapshot.view.title}
            onPress={() => toggle(!rail)}
          />
          <WorkflowCardSurfaces model={model} snapshot={snapshot} rail={rail} />
        </>
      )}
      {error ? <Text style={styles.fieldError}>{error}</Text> : null}
      {snapshot.active ? (
        <WorkflowButton disabled={busy} label="Exit workflow" onPress={model.exit} />
      ) : null}
    </View>
  )
}
