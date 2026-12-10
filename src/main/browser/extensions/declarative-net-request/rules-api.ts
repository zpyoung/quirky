import { z } from 'zod'
import { hasDeclarativeNetRequestPermission } from './dnr-access'
import { DnrApiError, type DnrExtensionRules } from './extension-rules'
import { isDnrRegexSupported } from './regex/regex-filter'
import { MAX_DISABLED_STATIC_RULES, MAX_DYNAMIC_RULES } from './rules-state-file'

const ruleIds = z
  .array(
    z
      .number()
      .int()
      .min(1)
      .max(2 ** 31 - 1)
  )
  .max(MAX_DYNAMIC_RULES)
const rulesetId = z.string().min(1).max(256)
const rulesPatch = z.object({
  removeRuleIds: ruleIds.optional(),
  addRules: z.array(z.unknown()).max(MAX_DYNAMIC_RULES).optional()
})
const rulesFilter = z.union([z.tuple([]), z.tuple([z.object({ ruleIds: ruleIds.optional() })])])
const matchedFilter = z.object({
  tabId: z.number().int().min(-1).optional(),
  minTimeStamp: z.number().nonnegative().optional()
})
const call = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('declarativeNetRequest.isRegexSupported'),
    args: z.tuple([
      z.object({
        regex: z.string(),
        isCaseSensitive: z.boolean().optional(),
        requireCapturing: z.boolean().optional()
      })
    ])
  }),
  z.object({ method: z.literal('declarativeNetRequest.getDynamicRules'), args: rulesFilter }),
  z.object({ method: z.literal('declarativeNetRequest.getSessionRules'), args: rulesFilter }),
  z.object({
    method: z.literal('declarativeNetRequest.updateDynamicRules'),
    args: z.tuple([rulesPatch])
  }),
  z.object({
    method: z.literal('declarativeNetRequest.updateSessionRules'),
    args: z.tuple([rulesPatch])
  }),
  z.object({ method: z.literal('declarativeNetRequest.getEnabledRulesets'), args: z.tuple([]) }),
  z.object({
    method: z.literal('declarativeNetRequest.getAvailableStaticRuleCount'),
    args: z.tuple([])
  }),
  z.object({
    method: z.literal('declarativeNetRequest.getMatchedRules'),
    args: z.union([z.tuple([]), z.tuple([matchedFilter])])
  }),
  z.object({
    method: z.literal('declarativeNetRequest.updateEnabledRulesets'),
    args: z.tuple([
      z.object({
        disableRulesetIds: z.array(rulesetId).max(100).optional(),
        enableRulesetIds: z.array(rulesetId).max(100).optional()
      })
    ])
  }),
  z.object({
    method: z.literal('declarativeNetRequest.getDisabledRuleIds'),
    args: z.tuple([z.object({ rulesetId })])
  }),
  z.object({
    method: z.literal('declarativeNetRequest.updateStaticRules'),
    args: z.tuple([
      z.object({
        rulesetId,
        enableRuleIds: ruleIds.max(MAX_DISABLED_STATIC_RULES).optional(),
        disableRuleIds: ruleIds.max(MAX_DISABLED_STATIC_RULES).optional()
      })
    ])
  })
])

type RuleReply = { ok: true; value?: unknown } | { ok: false; error: string }

export async function dispatchDnrCall(
  permissions: ReadonlySet<string>,
  pendingRules: Promise<DnrExtensionRules | undefined> | undefined,
  request: unknown,
  current: () => boolean
): Promise<RuleReply> {
  if (!hasDeclarativeNetRequestPermission(permissions)) {
    return { ok: false, error: 'The declarativeNetRequest permission is required' }
  }
  const parsed = call.safeParse(request)
  if (!parsed.success) {
    return { ok: false, error: 'Unsupported declarativeNetRequest method or invalid arguments' }
  }
  const message = parsed.data
  if (message.method === 'declarativeNetRequest.isRegexSupported') {
    return { ok: true, value: isDnrRegexSupported(message.args[0]) }
  }
  const rules = await pendingRules
  if (!rules || !rules.current || !current()) {
    return { ok: false, error: 'The extension’s network rules are not loaded' }
  }
  try {
    switch (message.method) {
      case 'declarativeNetRequest.getDynamicRules':
      case 'declarativeNetRequest.getSessionRules':
        return {
          ok: true,
          value: await rules.getRules(
            message.method === 'declarativeNetRequest.getDynamicRules' ? 'dynamic' : 'session',
            message.args[0]?.ruleIds
          )
        }
      case 'declarativeNetRequest.updateDynamicRules':
      case 'declarativeNetRequest.updateSessionRules':
        await rules.updateRules(
          message.method === 'declarativeNetRequest.updateDynamicRules' ? 'dynamic' : 'session',
          message.args[0].removeRuleIds ?? [],
          message.args[0].addRules ?? []
        )
        return { ok: true }
      case 'declarativeNetRequest.getEnabledRulesets':
        return { ok: true, value: await rules.getEnabledRulesets() }
      case 'declarativeNetRequest.getAvailableStaticRuleCount':
        return { ok: true, value: await rules.getAvailableStaticRuleCount() }
      case 'declarativeNetRequest.getMatchedRules': {
        const result = rules.getMatchedRules(message.args[0] ?? {})
        return result
          ? { ok: true, value: result }
          : { ok: false, error: 'Too many getMatchedRules calls' }
      }
      case 'declarativeNetRequest.updateEnabledRulesets':
        await rules.updateEnabledRulesets(
          message.args[0].enableRulesetIds ?? [],
          message.args[0].disableRulesetIds ?? []
        )
        return { ok: true }
      case 'declarativeNetRequest.getDisabledRuleIds':
        return { ok: true, value: await rules.getDisabledRuleIds(message.args[0].rulesetId) }
      case 'declarativeNetRequest.updateStaticRules':
        await rules.updateStaticRules(
          message.args[0].rulesetId,
          message.args[0].enableRuleIds ?? [],
          message.args[0].disableRuleIds ?? []
        )
        return { ok: true }
    }
  } catch (error) {
    if (error instanceof DnrApiError) {
      return { ok: false, error: error.message }
    }
    throw error
  }
}
