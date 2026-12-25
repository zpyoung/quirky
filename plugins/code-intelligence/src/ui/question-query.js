const TRANSPORTS = [
  [/\b(?:ipc|channels?)\b/i, 'electron-ipc'],
  [/\b(?:push|window messages?)\b/i, 'electron-push'],
  [/\b(?:preload )?bridge\b/i, 'preload-bridge'],
  [/\b(?:rpc|runtime methods?)\b/i, 'runtime-rpc'],
  [/\bevents?\b/i, 'event'],
  [/\b(?:plugin )?commands?\b/i, 'plugin-command'],
  [/\b(?:plugin )?requests?\b/i, 'plugin-request'],
  [/\b(?:plugin )?exports?\b/i, 'plugin-export'],
  [/\b(?:plugin )?jobs?\b/i, 'plugin-job']
]
const SURFACES = {
  mobile: 'mobile',
  phone: 'mobile',
  renderer: 'desktop-renderer',
  window: 'desktop-renderer',
  preload: 'preload',
  cli: 'cli',
  runtime: 'runtime',
  main: 'desktop-main'
}
const ON_SURFACE =
  /\b(?:on|in|from|by|of)\s+(?:the\s+)?(mobile|phone|renderer|window|preload|cli|runtime|main)\b(?:\s+(?:app|process|scripts?))?/i
const QUESTION =
  /^(?:what|which|who|where|how|why|when|does|do|is|are|show|find|list)\b.*\s|\?\s*$/i
/** An index of syntax knows no authors, no history and no reasons. */
const UNANSWERABLE =
  /\b(?:why|when|who (?:wrote|owns|changed)|how (?:many|often|long|fast|much)|should)\b/i
const LEADS_TO =
  /\bwhat (?:does|do|happens)\b|\bleads? to\b|\b(?:reach|reaches|trigger|triggers)\b|\bgoes? to\b/i
const USED_BY = /\b(?:rel(?:y|ies)|depends?|uses?|used|callers?|calls|affect(?:s|ed)?|breaks?)\b/i
const QUOTED = /["'`“”‘’]([^"'`“”‘’]+)["'`“”‘’]/g
/** A name in code has punctuation or a capital inside it: `plugins:list`, `scope.start`, `savePlan`. */
const IN_CODE = /^(?=.*[a-z0-9])(?:.*\w[:./_#@-]\w.*|.*[a-z][A-Z].*)$/
const FILLER = new Set(
  `a an and any anything are at by can code depend depends do does everything find for from get gets
   happens if in into is it its lead leads list me my of on or part parts plugin reach reaches relies
   rely show something system that the then thing things this to trigger triggers use used uses using
   what when where which who will with affect affected affects break breaks call called caller callers
   calls change changes`.split(/\s+/)
)

/**
 * Puts a question into terms the index can answer. It is a list of rules, so the same question
 * always gives the same query. Text that is no question is searched for as it stands.
 */
export function queryFrom(question) {
  const asked = question.trim()
  const query = { text: asked, transport: null, affected: null, entry: null, direction: null }
  if (!QUESTION.test(asked)) {
    return query
  }
  if (UNANSWERABLE.test(asked)) {
    return null
  }
  const quoted = [...asked.matchAll(QUOTED)].map(([, name]) => name)
  const rest = asked.replaceAll(QUOTED, ' ')
  const words = rest.split(/[\s,;()]+/).map((word) => word.replace(/[?!.:]+$/, ''))
  const names = [...quoted, ...words.filter((word) => IN_CODE.test(word))]
  // Taking names out first keeps `jobs:list` from asking for jobs.
  const plain = words.filter((word) => word && !IN_CODE.test(word)).join(' ')
  const direction = LEADS_TO.test(plain) ? 'leads_to' : USED_BY.test(plain) ? 'used_by' : null
  const [phrase = '', surface] = ON_SURFACE.exec(plain) ?? []
  const scoped = plain.replace(phrase, ' ')
  const [pattern, transport = null] = TRANSPORTS.find(([one]) => one.test(scoped)) ?? []
  const left = (pattern ? scoped.replace(pattern, ' ') : scoped)
    .split(/\s+/)
    .filter((word) => word && !FILLER.has(word.toLowerCase()))
  const place = surface ? SURFACES[surface.toLowerCase()] : null
  const text = (names.length > 0 ? names : left).join(' ')
  if (!text && !transport && !place) {
    return null
  }
  return {
    text,
    transport,
    affected: direction === 'leads_to' ? null : place,
    entry: direction === 'leads_to' ? place : null,
    direction
  }
}
