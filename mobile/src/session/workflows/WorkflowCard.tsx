import { useEffect, useState, useCallback } from 'react'
import { watchWorkflows } from './workflow-changes'
import { View, Text } from 'react-native'
import { useMobileUiLocale } from '../../i18n/use-mobile-translation'
import {
  localizedWorkflowRoute,
  type WorkflowRoute,
  type WorkflowSnapshot
} from '../../../../src/shared/rpc-contract/agent-session-workflow-params'
import type { ChatValues, ChatView } from '../../../../src/shared/plugins/chat-workflow'
import type { AgentJournalRenderItem } from '../../../../src/shared/agent-session-journal-types'
import type { AgentSessionHistoryResult } from '../../../../src/shared/agent-session-wire'
import { structuredAgentSessionPayloadFingerprint } from '../../../../src/shared/structured-agent-session-mutation'
import type { RpcClient } from '../../transport/rpc-client'
import { callAgentSession } from '../mobile-structured-agent-session-rpc'
import { structuredSessionOperationId } from '../structured-session-operation-id'
import {
  WorkflowButton,
  WorkflowChoiceRow,
  WorkflowMarkdown,
  WorkflowPreview,
  WorkflowTextField,
  workflowStyles as styles
} from './WorkflowFields'

export function useMobileWorkflow(
  source: { client: RpcClient; sessionId: string } | null,
  items: readonly AgentJournalRenderItem[] | undefined
) {
  const language = useMobileUiLocale()
  const client = source?.client
  const sessionId = source?.sessionId
  const revision = items?.findLast((item) => item.body.kind === 'plugin-workflow')?.revision
  const [routes, catalog] = useState<WorkflowRoute[]>([])
  const [snapshot, set] = useState<WorkflowSnapshot | null>(null)
  const [error, report] = useState('')
  const [busy, lock] = useState(false)
  const [updated, reload] = useState(0)
  useEffect(() => {
    let live = true
    set(null)
    catalog([])
    if (!client) {
      return
    }
    let latest = 0
    const refresh = () => {
      const request = ++latest
      void callAgentSession<WorkflowRoute[]>(client, 'plugins.workflowCatalog', {})
        .then((rows) => {
          if (live && request === latest && Array.isArray(rows)) {
            catalog(rows.map((route) => localizedWorkflowRoute(route, language)))
          }
        })
        .catch(() => {
          if (live && request === latest) {
            catalog([])
          }
        })
    }
    refresh()
    const stop = watchWorkflows(client, (connected) => {
      if (!connected) {
        latest++
        catalog([])
        set(null)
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
    if (!client || !sessionId || (!revision && !updated)) {
      return
    }
    let live = true
    void callAgentSession<WorkflowSnapshot | null>(client, 'agentSession.workflow.read', {
      sessionId
    })
      .then((data) => {
        if (live) {
          set(data)
        }
      })
      .catch(() => {
        if (live) {
          set(null)
        }
      })
    return () => {
      live = false
    }
  }, [client, sessionId, revision, updated])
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
  async function send(fields: Record<string, unknown>, exit = false, quiet = false) {
    if (!client || !sessionId || busy) {
      return false
    }
    if (!quiet) {
      lock(true)
      report('')
    }
    try {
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
      report(String(e))
      return false
    } finally {
      if (!quiet) {
        lock(false)
        reload((n) => n + 1)
      }
    }
  }
  const current = snapshot && !snapshot.suspended ? snapshot : null
  const [draft, edit] = useState<{ key: string; values: ChatValues }>()
  const key = JSON.stringify([sessionId, snapshot?.instanceId, current?.view.stepId])
  const values: ChatValues = {}
  for (const block of [...(current?.view.blocks ?? []), ...(current?.view.rail ?? [])]) {
    for (const f of block.fields ?? []) {
      if (f.initial !== undefined) {
        values[f.id] = f.initial
      }
    }
  }
  Object.assign(values, current?.draft, draft?.key === key ? draft.values : {})
  function dispatch(
    route: WorkflowRoute,
    event: { kind: string; [k: string]: unknown },
    confirmed = false
  ) {
    return send(
      {
        event,
        confirmed,
        pluginKey: route.pluginKey,
        workflowId: route.workflow.id,
        generation: route.generation,
        expectedRevision: event.kind === 'start' ? 0 : snapshot?.revision,
        stepId: event.kind === 'start' ? null : current?.view.stepId
      },
      false,
      event.kind === 'draft'
    )
  }
  return {
    snapshot,
    routes,
    error,
    busy,
    values,
    artifact,
    start: (route: WorkflowRoute, text: string) => dispatch(route, { kind: 'start', text }),
    update: (id: string, value: string | string[]) => {
      const next = { ...values, [id]: value }
      edit({ key, values: next })
      if (current) {
        void dispatch(current.route, { kind: 'draft', values: next })
      }
    },
    act: (id: string, confirmed = false) => {
      if (current) {
        void dispatch(current.route, { kind: 'action', id, values }, confirmed)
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
                  primary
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
                primary={a.style === 'primary'}
                onPress={() => (a.confirm ? ask(a.id) : act(a.id))}
              />
            )
          )}
        </>
      )}
    </View>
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
          {rail
            ? snapshot.view.progress?.map((p) => (
                <Text key={p.id} style={p.state === 'current' ? styles.heading : styles.muted}>
                  {p.label}
                </Text>
              ))
            : null}
          {[...(rail ? (snapshot.view.rail ?? []) : []), ...snapshot.view.blocks].map((b) => (
            <CardBlock
              key={`${snapshot.instanceId}.${snapshot.view.stepId}.${b.id}`}
              model={model}
              block={b}
            />
          ))}
        </>
      )}
      {error ? <Text style={styles.fieldError}>{error}</Text> : null}
      {snapshot.active ? (
        <WorkflowButton disabled={busy} label="Exit workflow" onPress={model.exit} />
      ) : null}
    </View>
  )
}
