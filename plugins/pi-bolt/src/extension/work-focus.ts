import { list, member, text } from './pi-event-values'

const WORDS = 96
const FILES = 48
const SYMBOLS = 96
const WRITES_A_FILE = new Set(['edit', 'write'])
/** Names a reader would search for: mixed case, joined words, or something that is called. */
const NAMES = /[A-Za-z_$][\w$]*(?=\s*\()|[A-Za-z_$]*(?:[a-z\d][A-Z]|[A-Za-z\d]_[A-Za-z\d])[\w$]*/g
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

function wordsOf(prompt: string): string[] {
  const words = (prompt.match(/[\p{L}\p{N}]{2,64}/gu) ?? []).map((word) => word.toLowerCase())
  const names = prompt.match(NAMES)?.filter((name) => name.length <= 64) ?? []
  return [...new Set([...names, ...words])].slice(0, WORDS)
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
  private words: string[] = []
  private readonly files = new Set<string>()
  private readonly symbols = new Set<string>()

  asked(prompt: string): void {
    this.words = wordsOf(prompt)
  }

  /** Whether the call changed a file. */
  changed(toolName: string, args: unknown): boolean {
    const path = text(member(args, 'path'))
    if (!WRITES_A_FILE.has(toolName) || !path || path.length > 1024) {
      return false
    }
    add(this.files, [path], FILES)
    const names = changedText(args).match(NAMES) ?? []
    add(
      this.symbols,
      names.filter((name) => name.length > 2 && name.length <= 128 && !KEYWORDS.has(name)),
      SYMBOLS
    )
    return true
  }

  report() {
    return { words: this.words, files: [...this.files], symbols: [...this.symbols] }
  }
}
