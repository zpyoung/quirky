import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { TYPESCRIPT_LANGUAGE_LIBRARIES } from '../../shared/quirkyd-artifacts'

const LIBRARY_NAME = /^lib(?:\.[a-z0-9.]+)?\.d\.ts$/

/** The declarations of the JavaScript standard library that ship beside the compiler. */
export class CompilerLibraries {
  private readonly texts = new Map<string, string>()
  private readonly names: ReadonlySet<string>

  constructor(private readonly directory: string) {
    const packed = join(directory, TYPESCRIPT_LANGUAGE_LIBRARIES)
    if (existsSync(packed)) {
      const texts = z.record(z.string(), z.string()).parse(JSON.parse(readFileSync(packed, 'utf8')))
      this.texts = new Map(Object.entries(texts))
      this.names = new Set(this.texts.keys())
    } else {
      this.names = new Set(readdirSync(directory).filter((name) => LIBRARY_NAME.test(name)))
    }
  }

  has(name: string): boolean {
    return this.names.has(name)
  }

  read(name: string): string | undefined {
    if (!this.names.has(name)) {
      return undefined
    }
    const text = this.texts.get(name) ?? readFileSync(join(this.directory, name), 'utf8')
    this.texts.set(name, text)
    return text
  }
}
