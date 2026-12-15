import { createElement, Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createNonSecureContextUuid } from '../non-secure-context-uuid'
import type { WorkflowSnapshot } from '../rpc-contract/agent-session-workflow-params'
import { normalizeSupportedUiLocale } from '../ui-locale'
import type { ChatValues, ChatView } from './chat-workflow'
import {
  PANEL_ACTION_RESULT_TYPE,
  PLUGIN_PANEL_FRAME_NAME_PREFIX,
  PANEL_PING_TYPE,
  readPanelPongId,
  PANEL_WATCHDOG_PONG_TIMEOUT_MS,
  panelRequestEnvelope
} from './plugin-panel-session-wire'
import {
  PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER,
  PANEL_SHELL_LANGUAGE_PLACEHOLDER,
  PANEL_SHELL_TOKENS_PLACEHOLDER
} from './plugin-panel-shell'
import {
  createWorkflowPanelBudget,
  parseWorkflowPanelRequest,
  workflowPanelPush,
  type WorkflowPanelSurface
} from './workflow-panel'

type FrameProps = {
  snapshot: Extract<WorkflowSnapshot, { suspended: false }>
  surface: WorkflowPanelSurface
  blocks: ChatView['blocks']
  progress?: ChatView['progress']
  values: ChatValues
  busy: boolean
  language: string
  theme: { colorScheme: 'light' | 'dark'; tokens: string }
  onUpdate: (id: string, value: string | string[]) => void
  onAct: (id: string) => void
  fallback: ReactNode
  createWatchdog?: (options: { sendPing: (id: number) => void; onUnresponsive: () => void }) => {
    start(): void
    stop(): void
    handlePong(id: number): void
  }
}

export function WorkflowPanelFrame(props: FrameProps) {
  const { snapshot, theme, language, surface, blocks } = props
  if (!snapshot.active || snapshot.paused || snapshot.pendingOperation || !snapshot.panel?.html) {
    return props.fallback
  }
  const { route, instanceId, revision } = snapshot
  const key = JSON.stringify([
    instanceId,
    revision,
    route.pluginKey,
    route.workflow.id,
    route.generation,
    route.revision,
    surface,
    blocks[0]?.id,
    theme.colorScheme,
    theme.tokens,
    language
  ])
  return createElement(PanelDocument, { ...props, key, html: snapshot.panel.html })
}

function PanelDocument(props: FrameProps & { html: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [failed, fail] = useState(false)
  const [height, resize] = useState(0)
  const [token] = useState(createNonSecureContextUuid)
  const [srcDoc] = useState(() =>
    props.html
      .replace(PANEL_SHELL_LANGUAGE_PLACEHOLDER, normalizeSupportedUiLocale(props.language))
      .replace(PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER, props.theme.colorScheme)
      .replace(PANEL_SHELL_TOKENS_PLACEHOLDER, () => props.theme.tokens)
  )
  const current = useRef(props)
  const connected = useRef(false)
  const { createWatchdog, values, busy } = props
  useLayoutEffect(() => {
    current.current = props
  })
  useLayoutEffect(() => {
    if (failed) {
      return
    }
    const element = frame.current!
    const admit = createWorkflowPanelBudget()
    let revoked = false
    const fallback = () => {
      revoked = true
      connected.current = false
      fail(true)
    }
    const timeout = setTimeout(fallback, PANEL_WATCHDOG_PONG_TIMEOUT_MS)
    const watchdog = createWatchdog?.({
      sendPing: (pingId) =>
        element.contentWindow?.postMessage({ type: PANEL_PING_TYPE, pingId }, '*'),
      onUnresponsive: fallback
    })
    let loaded = false
    let ready = false
    let measured = false
    const seen = new Set<string>()
    function connect() {
      if (!ready || !loaded) {
        return
      }
      connected.current = true
      const { surface, blocks, progress, values, busy } = current.current
      element.contentWindow?.postMessage(
        workflowPanelPush(token, surface, blocks, progress, values, busy),
        '*'
      )
      watchdog?.start()
    }
    function onLoad() {
      if (loaded) {
        connected.current = false
        fallback()
        return
      }
      loaded = true
      connect()
    }
    function receive(event: MessageEvent<unknown>) {
      const source = element.contentWindow
      if (revoked || !source || event.source !== source || event.origin !== 'null') {
        return
      }
      if (!admit(event.data)) {
        fallback()
        return
      }
      const pong = readPanelPongId(event.data)
      if (pong !== null) {
        watchdog?.handlePong(pong)
        return
      }
      const { blocks, busy, onUpdate, onAct } = current.current
      const message = parseWorkflowPanelRequest(event.data, token, blocks)
      if (
        !message ||
        seen.has(message.requestId) ||
        (message.action === 'workflow.ready' ? ready : !connected.current) ||
        ((!measured || busy) &&
          (message.action === 'workflow.act' || message.action === 'workflow.update'))
      ) {
        const envelope = panelRequestEnvelope.safeParse(event.data)
        if (envelope.success) {
          source.postMessage(
            {
              type: PANEL_ACTION_RESULT_TYPE,
              requestId: envelope.data.requestId,
              ok: false,
              error: 'Invalid workflow request'
            },
            '*'
          )
        }
        return
      }
      if (seen.size >= 256) {
        seen.delete(seen.values().next().value!)
      }
      seen.add(message.requestId)
      switch (message.action) {
        case 'workflow.ready':
          ready = true
          connect()
          break
        case 'workflow.resize':
          measured = true
          clearTimeout(timeout)
          resize(Math.min(4096, Math.ceil(message.params.height)))
          break
        case 'workflow.update':
          onUpdate(message.params.id, message.params.value)
          break
        case 'workflow.act':
          onAct(message.params.id)
          break
      }
      source.postMessage(
        { type: PANEL_ACTION_RESULT_TYPE, requestId: message.requestId, ok: true },
        '*'
      )
    }
    element.addEventListener('load', onLoad)
    window.addEventListener('message', receive)
    return () => {
      connected.current = false
      clearTimeout(timeout)
      watchdog?.stop()
      element.removeEventListener('load', onLoad)
      window.removeEventListener('message', receive)
    }
  }, [token, failed, createWatchdog])
  useLayoutEffect(() => {
    if (!connected.current) {
      return
    }
    const { surface, blocks, progress } = current.current
    frame.current?.contentWindow?.postMessage(
      workflowPanelPush(token, surface, blocks, progress, values, busy),
      '*'
    )
  }, [token, values, busy])
  if (failed) {
    return props.fallback
  }
  const panel = createElement('iframe', {
    ref: frame,
    srcDoc,
    sandbox: 'allow-scripts',
    name: `${PLUGIN_PANEL_FRAME_NAME_PREFIX}workflow:${token}`,
    title: props.snapshot.view.title,
    'data-workflow-panel': props.surface,
    style: {
      width: '100%',
      height: height || 1,
      border: 0,
      display: 'block',
      opacity: height ? 1 : 0,
      pointerEvents: height ? 'auto' : 'none'
    }
  })
  return createElement(Fragment, null, panel, height ? null : props.fallback)
}
