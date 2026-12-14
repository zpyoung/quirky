import { describe, expect, it } from 'vitest'
import type { MercuryNativeConnection } from '../mercury/mercury-native-connection'
import type { MercuryOwnerLease } from '../mercury/mercury-owner-lease'
import { NO_MERCURY_OWNER_OFFERS } from '../mercury/mercury-owner-offers'
import type { MercuryOwnerSpendMode } from '../mercury/mercury-owner-spend-mode'
import type { MercuryProfileRef } from '../mercury/mercury-profile-store'
import { nativeLearningOwners } from './mercury-learning-owners'

const BOT: MercuryProfileRef = {
  executionHostId: 'host-1',
  quirkyProfileId: 'default',
  role: 'bot',
  botId: 'bot-1'
}

/** A lease that only tracks holds and releases; `retire` stands in for its owner going away. */
function lease(): MercuryOwnerLease & { retire(): void; released: number } {
  const state = { retired: false, released: 0 }
  const fake = {
    get retired() {
      return state.retired
    },
    get released() {
      return state.released
    },
    retire: () => {
      state.retired = true
    },
    runtime: { mcpSessionBinding: null },
    hold: () => () => undefined,
    release: () => {
      state.released += 1
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: use() reads only retired, runtime, hold and release.
  return fake as unknown as MercuryOwnerLease & { retire(): void; released: number }
}

const closed: string[] = []

/** A connection that already verified its policy and metering, as open() returns it. */
function connection(spendMode: MercuryOwnerSpendMode): MercuryNativeConnection {
  const fake = {
    spendMode,
    offers: NO_MERCURY_OWNER_OFFERS,
    request: async () => ({}),
    close: (reason: string) => {
      closed.push(reason)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: use() reads only spendMode, offers, request and close.
  return fake as unknown as MercuryNativeConnection
}

async function readWith(
  leased: MercuryOwnerLease & { retire(): void },
  open: () => Promise<MercuryNativeConnection>
): Promise<{ seen: [MercuryProfileRef, MercuryOwnerSpendMode][]; ran: number; refused: boolean }> {
  const seen: [MercuryProfileRef, MercuryOwnerSpendMode][] = []
  let ran = 0
  const owners = nativeLearningOwners(
    async () => leased,
    open,
    (ref, mode) => seen.push([ref, mode])
  )
  const refused = await owners
    .use(BOT, async () => (ran += 1))
    .then(
      () => false,
      () => true
    )
  return { seen, ran, refused }
}

describe('nativeLearningOwners', () => {
  it("reports the metering each owner's verified handshake showed, for that profile only", async () => {
    expect(await readWith(lease(), async () => connection('hard'))).toEqual({
      seen: [[BOT, 'hard']],
      ran: 1,
      refused: false
    })
    // an owner that can't name its calls is reported as such, never taken for hard
    expect((await readWith(lease(), async () => connection('none'))).seen).toEqual([[BOT, 'none']])
  })

  it('reports nothing for an open that failed', async () => {
    expect(
      await readWith(lease(), async () => {
        throw new Error('the owner failed qualification')
      })
    ).toEqual({ seen: [], ran: 0, refused: true })
  })

  it('closes and refuses a connection whose owner went away while it opened, asking it nothing', async () => {
    closed.length = 0
    const stale = lease()
    expect(
      await readWith(stale, async () => {
        stale.retire()
        return connection('hard')
      })
    ).toEqual({ seen: [], ran: 0, refused: true })
    expect(closed).toEqual(['learning-done'])
    expect(stale.released).toBe(1)
  })
})
