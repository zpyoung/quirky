/**
 * Stateful BEL detector that correctly ignores BEL (0x07) bytes
 * occurring inside OSC escape sequences.
 *
 * Shared between the renderer transport processor and main's per-PTY
 * side-effect tracker: bell semantics must not drift between the two parsing
 * authorities.
 *
 * Why stateful: PTY data arrives in arbitrary chunks, so an OSC sequence
 * may span multiple calls. The detector tracks in-progress escape state
 * across invocations so a BEL used as an OSC terminator is never
 * misinterpreted as a terminal bell.
 *
 * CAN (0x18) / SUB (0x1A) handling: per ECMA-48, these bytes cancel any
 * in-progress escape sequence. Without this, a malformed or truncated OSC
 * string (e.g. from a crashed TUI) would pin `inOsc = true` indefinitely
 * and silently drop the next real BEL as if it were an OSC terminator.
 *
 * reset(): callers should invoke this whenever the underlying byte stream
 * is replaced (e.g. on PTY detach/attach) so state from a previous stream
 * that ended mid-escape does not leak into the next stream.
 */
export type BellDetector = {
  /** `hints.containsOscIntroducer` lets a caller that already scanned for
   *  `\x1b]` (the title-extraction gate) share the result instead of paying
   *  a second includes() pass per chunk on the hot path. */
  chunkContainsBell(data: string, hints?: { containsOscIntroducer?: boolean }): boolean
  reset(): void
}

export function createBellDetector(): BellDetector {
  let pendingEscape = false
  let inOsc = false

  return {
    chunkContainsBell(data: string, hints: { containsOscIntroducer?: boolean } = {}): boolean {
      if (!inOsc && !pendingEscape && !data.includes('\x07')) {
        // Why: CSI/plain chunks with no BEL and no OSC start cannot affect
        // bell state; avoid walking every byte of normal terminal output.
        if (!(hints.containsOscIntroducer ?? data.includes('\x1b]'))) {
          pendingEscape = data.endsWith('\x1b')
          return false
        }
      }

      for (let i = 0; i < data.length; i += 1) {
        const char = data[i]

        if (inOsc) {
          // after ESC only a backslash terminates the string; CAN and SUB always cancel it.
          const terminates = pendingEscape ? char === '\\' : char === '\x07'
          if (terminates || char === '\x18' || char === '\x1a') {
            inOsc = false
          }
        } else if (char === '\x07') {
          // a bare ESC cannot consume a real bell.
          pendingEscape = false
          return true
        } else if (pendingEscape && char === ']') {
          inOsc = true
        }
        pendingEscape = char === '\x1b'
      }

      return false
    },
    reset(): void {
      pendingEscape = false
      inOsc = false
    }
  }
}
