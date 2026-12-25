import { createHash } from 'node:crypto'

const FENCE = /^\s*(?:```|~~~)/
const HEADING = /^ {0,3}(#{1,6})\s+/
const THEMATIC_BREAK = /^ {0,3}([-*_])\1{2,}\s*$/
const LIST_MARK = /^(?:[-*+]|\d{1,3}[.)])\s+(?:\[[ xX]\]\s+)?/
const BOLD = /^(?:\*\*|__)/
const SCENARIO = /^scenario(?: outline)?\s*(?:\*\*|__)?\s*:/i
const EXPLICIT_ID =
  /^[[(]?([A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*-\d+)[\])]?(?=[:.)—–]|\*\*|__|\s|$)/
const ID_LENGTH_MAX = 64
const COLON = /^(?:\*\*|__)?\s*:/
const SEPARATOR = /^(?:\*\*|__)?\s*[:.)—–-]?\s*(?:\*\*|__)?\s*/
const STEP = /^(?:\*\*|__)?(given|when|then|and|but|examples)\b/i
const BOLD_STEP = /(?:\*\*|__)(?:given|when|then)\b/i
const DATA_SECTION = /^(?:\*\*|__)(?:data before|walkthrough|data after)\s*(?:\*\*|__)?\s*:/i
const SENTENCE_END = /[.!?]["”'’)*_]{0,3}$/
const PROHIBITS =
  /\b(?:(?:must|may|can|could|will|shall|should|do|does|is|are)(?:\s+not|n[’']t)|can[’']t|cannot|won[’']t|never|nothing|without\s+\w+ing)\b/i

const LINE_START = '^[ \\t]*(?:(?:[-*+]|\\d{1,3}[.)])[ \\t]+)?'
/** From the clearest way to mark a step to the loosest, so prose with "when" in it splits last. */
const STEP_STYLES = [
  (word) => `(?:${LINE_START})?(?:\\*\\*|__)${word}[:,]?(?:\\*\\*|__)[:,]?`,
  (word) => `${LINE_START}(?:\\*\\*|__)?${word}\\b[:,]?(?:\\*\\*|__)?[:,]?`,
  (word) =>
    `(?:${LINE_START})?(?:\\*\\*|__)${word}[:,]?(?:\\*\\*|__)[:,]?` +
    `|${LINE_START}(?:\\*\\*|__)?${word}\\b[:,]?(?:\\*\\*|__)?[:,]?` +
    `|\\b${word}\\b(?<=[,;:.!?)]\\s+(?:and\\s+)?${word})[:,]?`
]
const LOOSE = (word) => `\\b${word}\\b[:,]?`

const pattern = (source) => new RegExp(source, 'gim')
const steps = (...styles) =>
  ['given', 'when', 'then'].map((word, index) => pattern(styles[index](word)))
const STYLES = STEP_STYLES.map((style) => steps(style, style, style))
const LOOSE_STYLE = steps(STEP_STYLES[2], LOOSE, LOOSE)

const digest = (value) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)

const plain = (text) =>
  text
    .replaceAll(/\*\*|__/g, '')
    .replaceAll(/\s+/g, ' ')
    .trim()

/** Reads what the marks at the start of a line say, and whether a scenario could start there. */
function readLine(text, fenced) {
  const trimmed = text.trimStart()
  const heading = fenced ? null : HEADING.exec(text)
  const mark = heading ? null : LIST_MARK.exec(trimmed)
  const body = heading
    ? text.slice(heading[0].length).trimEnd().replace(/ #+$/, '')
    : trimmed.slice(mark ? mark[0].length : 0)
  const line = {
    text,
    blank: trimmed === '',
    fenced,
    indent: text.length - trimmed.length,
    level: heading ? heading[1].length : null,
    listed: mark !== null,
    body,
    step: fenced ? undefined : STEP.exec(body)?.[1].toLowerCase(),
    data: !fenced && DATA_SECTION.test(body),
    start: null
  }
  return fenced ? line : { ...line, start: startOf(line) }
}

function startOf({ body, level }) {
  const bold = BOLD.test(body)
  const words = body.replace(BOLD, '')
  const label = SCENARIO.exec(words)
  const named = label
    ? words.slice(label[0].length).replace(BOLD, '').trimStart().replace(BOLD, '')
    : words
  const id = EXPLICIT_ID.exec(named)
  const rest = id ? named.slice(id[0].length) : named
  const colon = id !== null && COLON.test(rest)
  // "Scenario: UTF-8 names" has a title, "Scenario: SC-2: Keep an edit" has an ID as well
  const numbered = id !== null && id[1].length <= ID_LENGTH_MAX && (!label || colon)
  if (!label && !numbered) {
    return null
  }
  return {
    id: numbered ? id[1].toUpperCase() : null,
    named: label !== null,
    colon: numbered && colon,
    clear: label !== null || level !== null || bold || colon,
    rest: numbered ? rest.replace(SEPARATOR, '') : named
  }
}

function readLines(text) {
  let fenced = false
  return text.split(/\r?\n/).map((line) => {
    const inside = fenced
    if (FENCE.test(line)) {
      fenced = !fenced
    }
    return readLine(line, inside)
  })
}

/** What each line is by the rules that find scenarios. Every line in a code block is text. */
export function lineKindsIn(text) {
  return readLines(text).map(({ text: line, blank, fenced, level }) => {
    if (blank) {
      return 'blank'
    }
    if (!fenced && THEMATIC_BREAK.test(line)) {
      return 'break'
    }
    return level === null ? 'text' : 'heading'
  })
}

/** Text that may or may not belong to a scenario stays outside it, where it still counts. */
function endsBlock(line, first, seen) {
  if (THEMATIC_BREAK.test(line.text)) {
    return true
  }
  if (line.level !== null) {
    // a level 1 heading titles the whole document, which is not one scenario
    return first.level === null || first.level === 1 || line.level <= first.level
  }
  if (line.indent <= first.indent && line.start?.colon) {
    return true
  }
  if (first.level !== null || line.indent > first.indent) {
    return false
  }
  if (!seen.outcome) {
    return (seen.blank || line.listed) && !line.step && !line.data
  }
  if (line.step === 'given' || line.step === 'when') {
    return true
  }
  if (line.step || line.data) {
    return seen.deeper
  }
  return seen.blank || seen.deeper || line.listed || SENTENCE_END.test(seen.previous)
}

/** The index after the last line of the scenario that starts at `at`. */
function blockEnd(lines, at, limit) {
  const first = lines[at]
  const seen = {
    outcome: /\bthen\b/i.test(first.start.rest),
    blank: false,
    deeper: false,
    previous: first.text.trimEnd()
  }
  let end = at + 1
  for (let index = at + 1; index < limit; index += 1) {
    const line = lines[index]
    if (line.blank) {
      seen.blank = true
      continue
    }
    if (!line.fenced && endsBlock(line, first, seen)) {
      break
    }
    seen.outcome ||= !line.fenced && /\bthen\b/i.test(line.text)
    seen.deeper ||= line.indent > first.indent
    seen.blank = false
    seen.previous = line.text.trimEnd()
    end = index + 1
  }
  return end
}

/** Example data and the walkthrough illustrate a scenario; they aren't part of what it requires. */
function withoutDataSections(lines) {
  let section = null
  return lines.filter((line) => {
    if (line.data) {
      section = line
      return false
    }
    if (section && !line.blank) {
      const inside =
        line.fenced ||
        line.indent > section.indent ||
        (!section.listed && line.listed && line.indent === section.indent && !line.step)
      section = inside ? section : null
    }
    return section === null
  })
}

function trimStep(text) {
  let start = 0
  let end = text.length
  while (start < end && /[\s:,]/.test(text[start])) {
    start += 1
  }
  while (end > start && /[\s,;]/.test(text[end - 1])) {
    end -= 1
  }
  const [first, ...rest] = text.slice(start, end).split('\n')
  const indents = rest
    .filter((line) => line.trim() !== '')
    .map((line) => line.length - line.trimStart().length)
  const shared = indents.reduce((least, indent) => Math.min(least, indent), Infinity)
  // renumbering a list indents its entries differently, which changes nothing they say
  return [first.trimEnd(), ...rest.map((line) => line.slice(shared).trimEnd())].join('\n')
}

function findSteps(text, from, style) {
  const found = []
  let position = from
  for (const step of style) {
    step.lastIndex = position
    const match = step.exec(text)
    if (match) {
      position = match.index + match[0].length
    }
    found.push(match ? { at: match.index, end: position } : null)
  }
  return found
}

/** The best split into Given, When and Then. A step that isn't there is empty. */
function readSteps(rest, lines) {
  const text = [rest, ...withoutDataSections(lines).map((line) => line.text)].join('\n')
  const split = (found) => {
    const parts = found.map((step, index) => {
      const next = found.slice(index + 1).find((later) => later !== null)
      return step ? trimStep(text.slice(step.end, next?.at)) : ''
    })
    const [title, ...before] = text
      .slice(0, found.find((step) => step !== null)?.at ?? rest.length)
      .split('\n')
    // words between the title and Given set the scene, so they are kept with it
    const scene = trimStep(before.join('\n'))
    return {
      title: plain(title),
      given: parts[0] && scene ? `${scene}\n${parts[0]}` : parts[0],
      when: parts[1],
      outcome: parts[2],
      complete: parts.every((part) => part !== '')
    }
  }
  const afterTitle = rest.length + 1
  for (const [from, style] of [
    ...STYLES.map((each) => [afterTitle, each]),
    ...STYLES.map((each) => [0, each]),
    [afterTitle, LOOSE_STYLE],
    [0, LOOSE_STYLE]
  ]) {
    const found = findSteps(text, from, style)
    if (found.every((step) => step !== null)) {
      const parts = split(found)
      if (parts.complete) {
        return parts
      }
    }
  }
  return { ...split(findSteps(text, 0, STYLES[2])), complete: false }
}

function prohibitions(text) {
  const passages = []
  let open = false
  for (const line of text.split('\n')) {
    const words = HEADING.test(line) ? '' : line.trim()
    const mark = LIST_MARK.exec(words)
    if (mark || !open) {
      passages.push(words.slice(mark ? mark[0].length : 0))
    } else {
      passages[passages.length - 1] += ` ${words}`
    }
    open = words !== ''
  }
  return passages
    .flatMap((passage) => passage.split(/(?<=[.!?]["”'’)*_]{0,3})\s+/))
    .filter((sentence) => PROHIBITS.test(sentence))
}

function read(text) {
  const lines = readLines(text)
  const starts = lines.flatMap((line, at) => (line.start ? [at] : []))
  const stated = starts.filter((at, index) => {
    const { start } = lines[at]
    const block = lines.slice(at + 1, blockEnd(lines, at, starts[index + 1] ?? lines.length))
    // an ID alone is an ordinary requirement, and a wrapped line can begin with one
    return (
      start.named ||
      (start.clear
        ? STEP.test(start.rest) ||
          BOLD_STEP.test(start.rest) ||
          block.some((line) => !line.fenced && (line.step || BOLD_STEP.test(line.body)))
        : readSteps(start.rest, block).complete)
    )
  })
  return stated.map((at, index) => {
    const end = blockEnd(lines, at, stated[index + 1] ?? lines.length)
    const { start } = lines[at]
    const parts = readSteps(start.rest, lines.slice(at + 1, end))
    return {
      id: start.id ?? (parts.title ? `scenario:${digest(parts.title.toLowerCase())}` : null),
      ...parts,
      mustNot: prohibitions(parts.outcome),
      range: { startLine: at + 1, endLine: end }
    }
  })
}

/** An ID that two scenarios carry names neither, and a position would change when they move. */
export function scenariosAcross(texts) {
  const found = texts.map(read)
  const holders = new Map()
  for (const { id, complete } of found.flat()) {
    const held = holders.get(id) ?? { complete: 0, incomplete: 0 }
    held[complete ? 'complete' : 'incomplete'] += 1
    holders.set(id, held)
  }
  return found.map((scenarios) =>
    scenarios.map((scenario) => {
      const { id, title, given, when, outcome, complete } = scenario
      const held = holders.get(id)
      const unique = complete ? held.complete === 1 : held.complete === 0 && held.incomplete === 1
      return {
        ...scenario,
        id: id !== null && unique ? id : `scenario:${digest([title, given, when, outcome])}`
      }
    })
  )
}

export function scenariosIn(text) {
  return scenariosAcross([text])[0]
}
