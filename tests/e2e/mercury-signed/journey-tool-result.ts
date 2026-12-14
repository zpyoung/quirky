// What a Quirky host tool returned, as the journey provider receives it in a tool_result: the MCP
// result `{ content: [{ type: 'text', text }] }` whose text is the bridge's `{ ok, result | error }`.

/** A tool's answer, or a short code saying why it couldn't be read; never the payload itself. */
export type ToolAnswer =
  | { ok: true; result: Record<string, unknown> }
  | { ok: false; refused: Record<string, unknown> | null; code: string }

export function toolAnswer(text: string): ToolAnswer {
  const outer = json(text)
  if (outer === undefined) {
    return { ok: false, refused: null, code: 'not-json' }
  }
  const envelope = isRecord(outer) && 'ok' in outer ? outer : json(contentText(outer) ?? '')
  if (!isRecord(envelope) || typeof envelope.ok !== 'boolean') {
    return { ok: false, refused: null, code: 'no-envelope' }
  }
  if (envelope.ok) {
    return isRecord(envelope.result)
      ? { ok: true, result: envelope.result }
      : { ok: false, refused: null, code: 'no-result' }
  }
  const error = isRecord(envelope.error) ? envelope.error : null
  const reason = typeof error?.code === 'string' ? error.code : 'unclassified'
  return { ok: false, refused: error, code: `refused:${reason}` }
}

/** The YAML and revision `quirky_pipeline_get` read for `id`, or the JOURNEY code saying why not. */
export function pipelineRead(
  text: string,
  id: string
): { rawYaml: string; revision: string } | { journey: string } {
  const answer = toolAnswer(text)
  if (!answer.ok) {
    return { journey: `JOURNEY_NO_PIPELINE_READ ${answer.code}` }
  }
  const { result } = answer
  if (result.id !== id) {
    return { journey: 'JOURNEY_NO_PIPELINE_READ other-pipeline' }
  }
  if (typeof result.rawYaml !== 'string' || typeof result.revision !== 'string') {
    return { journey: 'JOURNEY_NO_PIPELINE_READ no-yaml-or-revision' }
  }
  return { rawYaml: result.rawYaml, revision: result.revision }
}

function contentText(value: unknown): string | null {
  const content = isRecord(value) ? value.content : null
  if (!Array.isArray(content)) {
    return null
  }
  const texts = content.flatMap((part: unknown) =>
    isRecord(part) && part.type === 'text' && typeof part.text === 'string' ? [part.text] : []
  )
  return texts.length === 0 ? null : texts.join('')
}

function json(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
