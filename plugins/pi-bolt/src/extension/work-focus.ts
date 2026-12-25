import { list, member, text } from './pi-event-values'

const WORDS = 96
const FILES = 48
const SYMBOLS = 96
/** Of one message or one edit. The rest of a longer one adds little to what it is about. */
const SCANNED = 200_000
const WRITES_A_FILE = new Set(['edit', 'write'])
// Each letter is read once: the chat's agent waits for this, and what it wrote can be one long run.
const NAMES = /([A-Za-z_$][\w$]*)(\s*\()?/g
const JOINED = /[a-z\d][A-Z]|[A-Za-z\d]_[A-Za-z\d]/
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'await'])

/** The last `limit` of what was added, each once. */
function add(kept: Set<string>, added: Iterable<string>, limit: number): void {
  for (const each of added) {
    kept.delete(each)
    kept.add(each)
  }
  for (const oldest of kept) {
    if (kept.size <= limit) {
      break
    }
    kept.delete(oldest)
  }
}

/** Names a reader would search for: mixed case, joined words, or something that is called. */
function namesIn(said: string, longest: number): string[] {
  return [...said.matchAll(NAMES)].flatMap(([, name = '', called]) =>
    name.length <= longest && (called || JOINED.test(name)) ? [name] : []
  )
}

function wordsOf(message: string): string[] {
  const prompt = message.slice(0, SCANNED)
  const words = (prompt.match(/[\p{L}\p{N}]{2,64}/gu) ?? []).map((word) => word.toLowerCase())
  return [...new Set([...namesIn(prompt, 64), ...words])].slice(0, WORDS)
}

/** The text an `edit` or `write` call puts in, or takes out. */
function changedText(args: unknown): string {
  const edits = [args, ...list(member(args, 'edits'))]
  return edits
    .flatMap((edit) => ['oldText', 'newText', 'content'].map((name) => text(member(edit, name))))
    .filter((part) => part !== undefined)
    .join('\n')
}

/** What a chat is working on, in names only: nothing here holds a sentence anyone wrote. */
export class WorkFocus {
  /** Null until a message was read, so even an empty one replaces what an earlier process reported. */
  private words: string[] | null = null
  private readonly files = new Set<string>()
  private readonly symbols = new Set<string>()

  /** Whether the message is about something else than the last one. */
  asked(message: string): boolean {
    const words = wordsOf(message)
    const isNews = words.join(' ') !== this.words?.join(' ')
    this.words = words
    return isNews
  }

  /** Whether the call changed a file. */
  changed(toolName: string, args: unknown): boolean {
    const path = text(member(args, 'path'))
    if (!WRITES_A_FILE.has(toolName) || !path || path.length > 1024) {
      return false
    }
    add(this.files, [path], FILES)
    const names = namesIn(changedText(args).slice(0, SCANNED), 128)
    add(
      this.symbols,
      names.filter((name) => name.length > 2 && !KEYWORDS.has(name)),
      SYMBOLS
    )
    return true
  }

  report() {
    return { words: this.words ?? [], files: [...this.files], symbols: [...this.symbols] }
  }
}
