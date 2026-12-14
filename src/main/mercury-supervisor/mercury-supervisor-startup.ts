// Binds the host's Mercury profiles to the Avatar and Bots runtimes that run on them: their engine
// choice and launch gate, which sessions are theirs, and what an engine switch does to their chats.

import type { MercuryEngine, MercuryProfileTarget } from '../../shared/mercury-profiles'
import type { BotChat } from '../../shared/bots/bot-types'
import type { BotMercuryPort } from '../bots/bot-mercury-admission'
import { parseSoul, soulText } from '../bots/bot-home'
import type { BotSoul } from '../bots/bot-soul'
import type { BotStore } from '../bots/bot-store'
import type { AvatarMercuryPort } from '../avatar/avatar-runtime-ports'
import { mercuryReleaseInstalled } from '../mercury/mercury-managed-runtime'
import type { MercuryProfileSlot } from '../mercury/mercury-profile-registry'
import { getMercuryProfiles, installMercuryProfiles } from '../mercury/mercury-profiles-host'
import { bindMercuryLearningGrants } from '../mercury-learning/mercury-learning-grant'
import { getProfileUserDataPath } from '../quirky-profiles/profile-storage-paths'
import type { MercuryToolScope } from '../mercury-tools/mercury-tool-contract'
import { bindMercurySupervisorSessions } from './mercury-supervisor-sessions'
import type { BotDeliveryBudget } from '../bots/bot-delivery-drain'
import { mercuryToolFreeBotOf } from '../bots/bot-tool-free-run'

export const AVATAR_MERCURY_TITLE = 'Avatar'

/** What switching a supervisor's engine needs of the runtime that runs it. */
type SupervisorBinding = {
  avatar: { switchEngine(): Promise<void>; currentSessionId(): string | null } | null
  bots: {
    store: BotStore
    closeChat(sessionId: string): Promise<void>
    log(botId: string, body: Record<string, unknown>): void
  } | null
}

const binding: SupervisorBinding = { avatar: null, bots: null }

function slotFor(target: MercuryProfileTarget): MercuryProfileSlot | null {
  const host = getMercuryProfiles()
  if (!host) {
    return null
  }
  return target.role === 'bot'
    ? { quirkyProfileId: host.quirkyProfileId, role: 'bot', botId: target.botId }
    : { quirkyProfileId: host.quirkyProfileId, role: 'avatar' }
}

export function mercurySlotFor(target: MercuryProfileTarget): MercuryProfileSlot | null {
  return slotFor(target)
}

/** Builds the host's profiles once Bots exist, since a bot's SOUL.md review runs through them. */
export function startMercurySupervision(
  profileStorageDirectory: string,
  bots: NonNullable<SupervisorBinding['bots']> & { soul: BotSoul }
): void {
  bindMercuryLearningGrants(getProfileUserDataPath())
  installMercuryProfiles(getProfileUserDataPath(), profileStorageDirectory, {
    installed: () => mercuryReleaseInstalled(getProfileUserDataPath()),
    confirmedSoul: (botId) => {
      const bot = bots.store.getBot(botId)
      return bot && bot.deletedAt === null ? soulText(bot) : null
    },
    offerSoul: async (botId, text) => {
      const bot = bots.store.getBot(botId)
      return bot !== null && bot.deletedAt === null
        ? bots.soul.offer(bot, parseSoul(text).instructions)
        : false
    },
    conversationCount: (slot) =>
      slot.role === 'bot'
        ? bots.store.listChats(slot.botId).length
        : binding.avatar?.currentSessionId()
          ? 1
          : 0
  })
  binding.bots = bots
  bindMercurySupervisorSessions('bot', (sessionId) => {
    const chat = bots.store.chatBySession(sessionId)
    const tidyUp = chat ? null : mercuryToolFreeBotOf(sessionId)
    if (tidyUp !== null) {
      const owner = bots.store.getBot(tidyUp)
      const tidySlot = owner ? slotFor({ role: 'bot', botId: owner.id }) : null
      return owner && tidySlot && getMercuryProfiles()?.service.engine(tidySlot) === 'mercury'
        ? { slot: tidySlot, title: `${owner.name} · Tidy-up`, tools: 'none' as const }
        : null
    }
    const bot = chat ? bots.store.getBot(chat.botId) : null
    const slot = bot ? slotFor({ role: 'bot', botId: bot.id }) : null
    if (!chat || !bot || !slot || getMercuryProfiles()?.service.engine(slot) !== 'mercury') {
      return null
    }
    return { slot, title: `${bot.name} · ${chat.title}`, tools: botChatToolScope(chat) }
  })
}

/** A review chat runs tool-free; a channel chat may read but never propose; your own chats may. */
function botChatToolScope(chat: BotChat): MercuryToolScope {
  if (chat.kind === 'review') {
    return 'none'
  }
  return chat.channel === undefined ? 'propose' : 'read'
}

export function bindAvatarMercurySupervision(
  avatar: NonNullable<SupervisorBinding['avatar']>
): void {
  binding.avatar = avatar
  bindMercurySupervisorSessions('avatar', (sessionId) => {
    const slot = slotFor({ role: 'avatar' })
    if (
      !slot ||
      sessionId !== avatar.currentSessionId() ||
      getMercuryProfiles()?.service.engine(slot) !== 'mercury'
    ) {
      return null
    }
    return { slot, title: AVATAR_MERCURY_TITLE, tools: 'propose' }
  })
}

export function avatarMercuryPort(): AvatarMercuryPort {
  const slot = () => slotFor({ role: 'avatar' })
  return {
    engine: () => {
      const current = slot()
      return current ? (getMercuryProfiles()?.service.engine(current) ?? 'claude') : 'claude'
    },
    blocked: () => blockedReason(slot()),
    unattendedReady: () => {
      const current = slot()
      const service = getMercuryProfiles()?.service
      return Boolean(
        current &&
        service &&
        blockedReason(current) === null &&
        service.spending.unattendedReady(current)
      )
    }
  }
}

/**
 * The spend side of a Bot delivery: unattended Mercury work is admitted only while its profile may
 * spend without you. Money is metered per call by the relay, so nothing is charged or held here.
 */
export function botMercuryDeliveryBudget(port: BotMercuryPort): BotDeliveryBudget {
  return {
    reserve: (row) => {
      if (port.engine(row.botId) !== 'mercury' || port.unattendedReady?.(row.botId) === true) {
        return { ok: true }
      }
      return { ok: false, reason: 'unattended-unmetered' }
    },
    commit: () => {},
    release: () => {}
  }
}

export function botMercuryPort(): BotMercuryPort {
  const slot = (botId: string) => slotFor({ role: 'bot', botId })
  return {
    engine: (botId) => {
      const current = slot(botId)
      return current ? (getMercuryProfiles()?.service.engine(current) ?? 'claude') : 'claude'
    },
    blocked: (botId) => blockedReason(slot(botId)),
    unattendedReady: (botId) => {
      const current = slot(botId)
      const service = getMercuryProfiles()?.service
      return Boolean(
        current &&
        service &&
        blockedReason(current) === null &&
        service.spending.unattendedReady(current)
      )
    },
    refused: (botId, reason) => binding.bots?.log(botId, { event: 'mercury-refused', reason })
  }
}

function blockedReason(slot: MercuryProfileSlot | null): ReturnType<AvatarMercuryPort['blocked']> {
  const service = getMercuryProfiles()?.service
  if (!slot || !service) {
    return 'runtime-unavailable'
  }
  const readiness = service.readiness(slot)
  return readiness.state === 'ready' ? null : readiness.reason
}

/**
 * Your engine choice for one supervisor. The Avatar keeps its current chat as that engine's last
 * one and comes back on the new engine; a bot's chats on the old engine stay readable and its next
 * turn starts a chat on the new one.
 */
export async function switchSupervisorEngine(
  target: MercuryProfileTarget,
  engine: MercuryEngine
): Promise<void> {
  const service = getMercuryProfiles()?.service
  const slot = slotFor(target)
  if (!service || !slot) {
    throw new Error('Mercury profiles are not available on this host.')
  }
  if (service.engine(slot) === engine) {
    return
  }
  service.setEngine(slot, engine)
  if (target.role === 'avatar') {
    await binding.avatar?.switchEngine()
    return
  }
  const bots = binding.bots
  if (!bots) {
    return
  }
  for (const chat of bots.store.listChats(target.botId)) {
    if (chat.sessionId !== null) {
      await bots.closeChat(chat.sessionId)
      bots.store.retireSession(chat)
    }
  }
  bots.log(target.botId, { event: 'engine-switched', engine })
}
