import { useEffect, useCallback, useState, useRef, useMemo } from 'react'
import { subscribeRuntimeRpc } from '@/runtime/runtime-rpc-subscribe'
import { toast } from 'sonner'
import type { RuntimeClientTarget } from '../../../../../shared/runtime-client-target'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session-journal-types'
import { getIntlLocale } from '@/i18n/i18n'
import {
  localizedWorkflowRoute,
  type WorkflowRoute,
  type WorkflowSnapshot
} from '../../../../../shared/rpc-contract/agent-session-workflow-params'
import {
  CHAT_WORKFLOW_CAPABILITY,
  type ChatValues,
  type ChatEvent
} from '../../../../../shared/plugins/chat-workflow'
import { callStructuredAgentSession } from '@/runtime/structured-agent-session-client'
import { useStructuredAgentSessionHostCapability } from '@/runtime/structured-agent-session-host-capability'
import { callStructuredAgentSessionOwnerMethod } from '../../native-chat/structured-agent-session-owner-call'

const empty: WorkflowRoute[] = []
export function useWorkflowCatalog(target: RuntimeClientTarget) {
  const served = useStructuredAgentSessionHostCapability(target, CHAT_WORKFLOW_CAPABILITY)
  const language = getIntlLocale()
  const key = JSON.stringify(target)
  const [catalog, set] = useState<{ key: string; rows: WorkflowRoute[] }>()
  useEffect(() => {
    if (!served) {
      return
    }
    let counter = 0
    function refresh() {
      const request = ++counter
      void callStructuredAgentSession<WorkflowRoute[]>(JSON.parse(key), 'plugins.workflowCatalog')
        .then((rows) => {
          if (request === counter) {
            set({
              key,
              rows: Array.isArray(rows)
                ? rows.map((route) => localizedWorkflowRoute(route, language))
                : []
            })
          }
        })
        .catch(() => {
          if (request === counter) {
            set(undefined)
          }
        })
    }
    refresh()
    const host: RuntimeClientTarget = JSON.parse(key)
    let stop: (() => void) | undefined
    let live = true
    if (host.kind === 'local') {
      stop = window.api?.plugins?.onChanged?.(refresh)
    } else {
      const clear = () => {
        if (live) {
          counter++
          set(undefined)
        }
      }
      void subscribeRuntimeRpc(
        host,
        'plugins.workflowChanges',
        {},
        {
          onEvent: () => {
            if (live) {
              refresh()
            }
          },
          onError: clear,
          onClose: clear
        }
      )
        .then((stream) => {
          if (live) {
            stop = stream.unsubscribe
          } else {
            stream.unsubscribe()
          }
        })
        .catch(clear)
    }
    window.addEventListener('focus', refresh)
    return () => {
      counter++
      live = false
      stop?.()
      window.removeEventListener('focus', refresh)
    }
  }, [key, served, language])
  return served && catalog?.key === key ? catalog.rows : empty
}

export function useWorkflow({
  target,
  sessionId,
  fence,
  journalItems
}: {
  target: RuntimeClientTarget
  sessionId: string
  fence: number | null
  journalItems: readonly AgentJournalRenderItem[]
}) {
  const routes = useWorkflowCatalog(target)
  const commands = useMemo(
    () => routes.map(({ workflow: { title, slashCommand } }) => ({ title, slashCommand })),
    [routes]
  )
  const key = JSON.stringify([target, sessionId])
  const [loaded, set] = useState<{ key: string; data: WorkflowSnapshot | null }>()
  const snapshot = loaded?.key === key ? loaded.data : null
  const state = snapshot && !snapshot.suspended ? snapshot.view : null
  const revision = journalItems.findLast((row) => row.body.kind === 'plugin-workflow')?.revision
  const request = useRef(0)
  const [busy, markBusy] = useState(false)
  const active = useRef(false)
  const [local, edit] = useState<{ key: string; values: ChatValues }>()
  const draftKey = JSON.stringify([key, snapshot?.instanceId, state?.stepId])
  const values = useMemo(() => {
    const initial: ChatValues = {}
    for (const b of [...(state?.blocks ?? []), ...(state?.rail ?? [])]) {
      for (const f of b.fields ?? []) {
        if (f.initial !== undefined) {
          initial[f.id] = f.initial
        }
      }
    }
    return {
      ...initial,
      ...(snapshot && !snapshot.suspended ? snapshot.draft : {}),
      ...(local?.key === draftKey ? local.values : {})
    }
  }, [local, draftKey, state, snapshot])
  const refresh = useCallback(async () => {
    const id = ++request.current
    try {
      const [host, session] = JSON.parse(key)
      const data = await callStructuredAgentSession<WorkflowSnapshot | null>(
        host,
        'agentSession.workflow.read',
        { sessionId: session }
      )
      if (request.current === id) {
        set({ key, data })
      }
    } catch {
      if (request.current === id) {
        set(undefined)
      }
    }
  }, [key])
  useEffect(() => {
    if (revision !== undefined && fence !== null) {
      void refresh()
    }
    const token = request
    return () => {
      token.current++
    }
  }, [refresh, revision, routes, fence])
  async function send(method: string, fields: Record<string, unknown>, quiet = false) {
    if (!quiet) {
      if (active.current) {
        return false
      }
      markBusy(true)
      active.current = true
    }
    try {
      const response = await callStructuredAgentSessionOwnerMethod({
        target,
        sessionId,
        fence,
        method: `agentSession.workflow.${method}`,
        fields
      })
      if (!quiet) {
        await refresh()
        if (response.kind === 'failed') {
          toast.error(String(response.error))
        }
      }
      return response.kind === 'done'
    } finally {
      if (!quiet) {
        active.current = false
        markBusy(false)
      }
    }
  }
  function dispatch(
    route: WorkflowRoute,
    event: ChatEvent | { kind: 'reconcile'; operationId: string },
    confirmed = false
  ) {
    const starting = event.kind === 'start'
    return send(
      'act',
      {
        pluginKey: route.pluginKey,
        workflowId: route.workflow.id,
        generation: route.generation,
        expectedRevision: starting ? 0 : snapshot?.revision,
        stepId: starting ? null : state?.stepId,
        event,
        confirmed
      },
      event.kind === 'draft'
    )
  }
  return {
    routes,
    commands,
    state,
    snapshot,
    values,
    busy,
    start: async (text: string) => {
      const route = routes.find((r) => text.startsWith(`/${r.workflow.slashCommand} `))
      return route
        ? dispatch(route, {
            kind: 'start',
            text: text.slice(route.workflow.slashCommand.length + 2)
          })
        : false
    },
    exit: () =>
      send('exit', { instanceId: snapshot?.instanceId, expectedRevision: snapshot?.revision }),
    update: (id: string, value: string | string[]) => {
      if (!snapshot || snapshot.suspended) {
        return
      }
      const draft = { ...values, [id]: value }
      edit({ key: draftKey, values: draft })
      void dispatch(snapshot.route, { kind: 'draft', values: draft })
    },
    act: (id: string, confirmed = false) => {
      if (!snapshot || snapshot.suspended) {
        return
      }
      void dispatch(snapshot.route, { kind: 'action', id, values }, confirmed)
    },
    reconcile: () => {
      if (snapshot && !snapshot.suspended && snapshot.pendingOperation) {
        void dispatch(snapshot.route, { kind: 'reconcile', operationId: snapshot.pendingOperation })
      }
    },
    resume: () => {
      if (snapshot && !snapshot.suspended) {
        void dispatch(snapshot.route, { kind: 'resume' })
      }
    },
    artifact: useCallback(
      (id: string) =>
        callStructuredAgentSession<{ format: string; content: string }>(
          target,
          'agentSession.workflow.artifact',
          { sessionId, id, instanceId: snapshot?.instanceId, revision: snapshot?.revision }
        ),
      [target, sessionId, snapshot?.instanceId, snapshot?.revision]
    )
  }
}
export type WorkflowController = ReturnType<typeof useWorkflow>
