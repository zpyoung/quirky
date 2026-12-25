/** The host refuses a tool's answer in any other shape. */
export type ToolAnswer = { ok: true; value: unknown } | { ok: false; code: string; message: string }
