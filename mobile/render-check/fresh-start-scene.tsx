import { useState } from 'react'
import { Text, View } from 'react-native'
import type { FreshStartPreview, FreshStartResult } from '../../src/shared/fresh-start'
import {
  AGENT_SESSION_FRESH_START_METHOD,
  AGENT_SESSION_FRESH_START_PREVIEW_METHOD
} from '../../src/shared/rpc-contract/structured-agent-session-fresh-start-params'
import { MobileChatFreshStart } from '../src/session/fresh-start/MobileChatFreshStart'
import { colors } from '../src/theme/mobile-theme'
import { useMobileColorScheme } from '../src/theme/use-mobile-color-scheme'
import { createRenderCheckRpcClient } from './render-check-rpc-client'

const NARROW = 320

const PREVIEW: FreshStartPreview = {
  ok: true,
  previewId: 'preview-1',
  isWorking: true,
  kept: [
    {
      id: 'request',
      kind: 'request',
      text: 'Retries stop too early in src/retry.ts. Keep the limit, count only attempts that reached the server, and leave the wait between them as it is. When the server answers that it is busy, wait as long as it says. Keep every name that is exported now, and tell me which tests have to change and why.',
      standing: 'approved'
    },
    { id: 'file', kind: 'file', text: 'src/retry.ts', standing: 'approved' },
    { id: 'check', kind: 'check', text: 'Unit tests: failed', standing: 'failed' },
    {
      id: 'attempt',
      kind: 'attempt',
      text: 'It handed 2 tasks to specialists, and 1 answered. Nothing they wrote is passed on.',
      standing: 'unverified'
    }
  ],
  left: [
    { kind: 'agent-messages', count: 4 },
    { kind: 'specialist-answers', count: 1 }
  ],
  corrections: { remaining: 1 }
}

/** A computer that refuses the first start, as when a named file changed, and makes the second. */
function createHost() {
  let presses = 0
  return createRenderCheckRpcClient((method) => {
    if (method === AGENT_SESSION_FRESH_START_PREVIEW_METHOD) {
      return PREVIEW
    }
    if (method !== AGENT_SESSION_FRESH_START_METHOD) {
      return undefined
    }
    presses += 1
    const result: FreshStartResult =
      presses === 1
        ? { ok: false, reason: 'changed' }
        : { ok: true, sessionId: 'new-chat', agent: 'pi-bolt' }
    return result
  })
}

/** The real button and sheet that start a stalled chat fresh, over a scripted computer. */
export function FreshStartScene() {
  useMobileColorScheme()
  const [client] = useState(createHost)
  const [said, setSaid] = useState<string | null>(null)
  return (
    <View style={{ width: NARROW, maxWidth: '100%', padding: 12, gap: 12 }}>
      <MobileChatFreshStart
        client={client}
        sessionId="stalled-chat"
        connected
        getGeneration={() => 1}
        fetchTabs={async () => undefined}
        // The new chat's tab hasn't reached the phone yet.
        getTabs={() => []}
        switchTab={() => undefined}
        reportError={setSaid}
      />
      {said ? <Text style={{ color: colors.textSecondary }}>{said}</Text> : null}
    </View>
  )
}
