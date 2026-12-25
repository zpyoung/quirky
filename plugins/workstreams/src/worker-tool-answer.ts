/** The host refuses a tool's answer in any other shape. */
export type ToolAnswer = { ok: true; value: unknown } | { ok: false; code: string; message: string }

export function toolOutcome(
  result: { ok: true } | { ok: false; code: string; reason: string }
): ToolAnswer {
  return result.ok
    ? { ok: true, value: result }
    : { ok: false, code: result.code, message: result.reason }
}
