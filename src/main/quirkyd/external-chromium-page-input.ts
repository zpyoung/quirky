import { z } from 'zod'
import { isRecord } from '../../shared/agent-status-child-work-value-guards'
import { PASSWORD_VALUE_MASK } from '../browser/password-ax-mask'
import {
  agentBrowserError,
  agentBrowserEvalCommand,
  type AgentBrowserStep,
  type ExternalChromiumBrowserSession
} from './external-chromium-browser-session'
import {
  runExternalChromiumMouseInput,
  type ExternalChromiumCdpContext
} from './external-chromium-mouse-input'

export type PageInputSession = Pick<ExternalChromiumBrowserSession, 'run' | 'runSteps'>

function stepResult(step: AgentBrowserStep | undefined): unknown {
  if (!step?.success) {
    throw agentBrowserError(step?.error)
  }
  return step.result
}

const CssValueReadResult = z.object({
  result: z.object({ found: z.boolean(), value: z.string().optional() })
})

function readCssSelectorValueScript(selector: string): string {
  return `(() => {
  try {
    const el = document.querySelector(${JSON.stringify(selector)});
    if (!el) { return { found: false }; }
    const value = typeof el.value === 'string' ? el.value : '';
    if (el.localName?.toLowerCase() === 'input' && el.type === 'password') {
      return { found: true, value: value.length > 0 ? ${JSON.stringify(PASSWORD_VALUE_MASK)} : '' };
    }
    return { found: true, value };
  } catch {
    return { found: false };
  }
})()`
}

function readAttrString(result: unknown): string {
  if (typeof result === 'string') {
    return result
  }
  return isRecord(result) && typeof result.value === 'string' ? result.value : ''
}

function maskPasswordGetValue(valueResult: unknown): unknown {
  if (typeof valueResult === 'string') {
    return valueResult.length > 0 ? PASSWORD_VALUE_MASK : ''
  }
  if (isRecord(valueResult) && typeof valueResult.value === 'string') {
    return { ...valueResult, value: valueResult.value.length > 0 ? PASSWORD_VALUE_MASK : '' }
  }
  return valueResult
}

async function readElementValueSafely(
  session: PageInputSession,
  selector: string,
  childFrameScoped: boolean
): Promise<unknown> {
  // CSS selectors read type and value atomically on one DOM node when targeting the main frame.
  if (!childFrameScoped && !/^(?:@|ref=)?e\d+$/.test(selector)) {
    try {
      const evaluated = CssValueReadResult.safeParse(
        await session.run(agentBrowserEvalCommand(readCssSelectorValueScript(selector)))
      )
      if (evaluated.success && evaluated.data.result.found) {
        return { value: evaluated.data.result.value ?? '' }
      }
    } catch {
      // Fall through so agent-browser resolves special selectors or surfaces page errors normally.
    }
  }
  // Refs bind to a single backendNodeId; sandwich type checks catch in-place type toggles too.
  const [beforeTypeStep, valueStep, afterTypeStep] = await session.runSteps(
    [
      ['get', 'attr', selector, 'type'],
      ['get', 'value', selector],
      ['get', 'attr', selector, 'type']
    ],
    { bail: true }
  )
  const beforeType = readAttrString(stepResult(beforeTypeStep)).toLowerCase()
  const valueResult = stepResult(valueStep)
  const afterType = readAttrString(stepResult(afterTypeStep)).toLowerCase()
  if (beforeType === 'password' || afterType === 'password' || beforeType !== afterType) {
    return maskPasswordGetValue(valueResult)
  }
  return valueResult
}

export async function runExternalChromiumPageInput(
  session: PageInputSession,
  method: string,
  params: Record<string, unknown>,
  context?: ExternalChromiumCdpContext
): Promise<unknown> {
  if (method === 'browserGet' && params.what === 'value' && typeof params.selector === 'string') {
    return readElementValueSafely(session, params.selector, context?.childFrameScoped === true)
  }
  return runExternalChromiumMouseInput(method, params, context)
}
