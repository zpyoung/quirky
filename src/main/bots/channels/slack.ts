import { SlackApiError, slackChannelId, slackRecord, slackRequest, slackUserId } from './slack-api'
import {
  pollSlack,
  scanSlackOlderThreads,
  slackTimestamp,
  type SlackHistoryReader,
  type SlackIdentity,
  type SlackMessage,
  type SlackOlderThreadScan,
  type SlackPollInput,
  type SlackReplyTarget
} from './slack-poll'

export { SlackApiError } from './slack-api'
export { slackTimestampFromMs } from './slack-poll'
export type { SlackIdentity, SlackMessage, SlackPollInput, SlackReplyTarget } from './slack-poll'

export type SlackCredentials = { botToken: string; userToken: string }

const REFUSAL = 'Please ask my owner to make this request or add you to my who-may-ask list.'

export function parseSlackTokenDocument(document: unknown): SlackCredentials {
  if (typeof document === 'string') {
    try {
      document = JSON.parse(document)
    } catch {
      throw new Error('Invalid Slack token document')
    }
  }
  if (!slackRecord(document)) {
    throw new Error('Invalid Slack token document')
  }
  const { botToken, userToken } = document
  const keys = Object.keys(document)
  if (
    keys.length !== 2 ||
    !keys.includes('botToken') ||
    !keys.includes('userToken') ||
    typeof botToken !== 'string' ||
    !/^xoxb-[A-Za-z0-9-]{1,512}$/.test(botToken) ||
    typeof userToken !== 'string' ||
    !/^xoxp-[A-Za-z0-9-]{1,512}$/.test(userToken)
  ) {
    throw new Error(
      'Slack token document must contain a botToken (xoxb) and owner userToken (xoxp)'
    )
  }
  return { botToken, userToken }
}

function checkScopes(headers: Headers, role: 'bot' | 'user'): void {
  const scopes = (headers.get('x-oauth-scopes') ?? '').split(',').map((scope) => scope.trim())
  const valid =
    role === 'bot'
      ? scopes.includes('chat:write') &&
        scopes.includes('im:write') &&
        scopes.every((scope) => scope === 'chat:write' || scope === 'im:write')
      : scopes.every((scope) => scope === 'channels:history' || scope === 'groups:history')
  if (!valid) {
    throw new Error(
      role === 'bot'
        ? 'Slack bot token must grant only chat:write and im:write'
        : 'Slack user token must grant only channels:history and/or groups:history'
    )
  }
}

function labeledText(botName: string, text: string): string {
  const name = botName.replace(/\s+/g, ' ').trim()
  if (!name || !text.trim()) {
    throw new Error('Slack replies require a bot name and text')
  }
  const labeled = `[${name}] ${text}`
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
  if (labeled.length > 40_000) {
    throw new Error('Slack reply exceeds the message size limit')
  }
  return labeled
}

export class SlackClient {
  readonly #botToken: string
  readonly #userToken: string
  readonly #fetch: typeof fetch
  readonly #identity: Readonly<SlackIdentity>

  private constructor(
    credentials: SlackCredentials,
    identity: SlackIdentity,
    fetcher: typeof fetch
  ) {
    this.#botToken = credentials.botToken
    this.#userToken = credentials.userToken
    this.#identity = Object.freeze(identity)
    this.#fetch = fetcher
  }

  get identity(): Readonly<SlackIdentity> {
    return this.#identity
  }

  static async connect(
    document: unknown,
    {
      fetch: fetcher = globalThis.fetch,
      signal
    }: { fetch?: typeof fetch; signal?: AbortSignal } = {}
  ): Promise<SlackClient> {
    const credentials = parseSlackTokenDocument(document)
    const [bot, user] = await Promise.all([
      slackRequest(fetcher, 'auth.test', credentials.botToken, {}, signal),
      slackRequest(fetcher, 'auth.test', credentials.userToken, {}, signal)
    ])
    const workspaceId = bot.data.team_id
    const botUserId = bot.data.user_id
    const ownerUserId = user.data.user_id
    if (
      typeof workspaceId !== 'string' ||
      !/^T[A-Z0-9]+$/.test(workspaceId) ||
      workspaceId !== user.data.team_id ||
      typeof bot.data.bot_id !== 'string' ||
      !/^B[A-Z0-9]+$/.test(bot.data.bot_id) ||
      user.data.bot_id !== undefined ||
      !slackUserId(botUserId) ||
      !slackUserId(ownerUserId) ||
      botUserId === ownerUserId
    ) {
      throw new Error('Slack tokens must authenticate a user and a bot in the same workspace')
    }
    checkScopes(bot.headers, 'bot')
    checkScopes(user.headers, 'user')
    const enterpriseId = user.data.enterprise_id
    return new SlackClient(
      credentials,
      {
        workspaceId,
        ownerUserId,
        botUserId,
        ...(typeof enterpriseId === 'string' &&
          /^E[A-Z0-9]+$/.test(enterpriseId) &&
          enterpriseId === bot.data.enterprise_id && { enterpriseId })
      },
      fetcher
    )
  }

  #readHistory(signal: AbortSignal | undefined): SlackHistoryReader {
    return async (method, query) => {
      const { data } = await slackRequest(this.#fetch, method, this.#userToken, { query }, signal)
      return data
    }
  }

  poll(input: SlackPollInput): Promise<string> {
    return pollSlack(this.identity, this.#readHistory(input.signal), input)
  }

  scanOlderThreads(input: SlackOlderThreadScan): Promise<string | null> {
    return scanSlackOlderThreads(this.identity, this.#readHistory(input.signal), input)
  }

  async postThreadReply(
    target: SlackReplyTarget,
    botName: string,
    text: string,
    signal?: AbortSignal
  ): Promise<void> {
    this.#checkTarget(target)
    await this.#post(target.channelId, labeledText(botName, text), target.threadTs, signal)
  }

  async sendPrivateRefusal(
    message: SlackMessage,
    botName: string,
    signal?: AbortSignal
  ): Promise<void> {
    this.#checkTarget(message.replyTo)
    if (!slackUserId(message.senderUserId)) {
      throw new Error('Invalid Slack refusal recipient')
    }
    const text = labeledText(botName, REFUSAL)
    const { data } = await slackRequest(
      this.#fetch,
      'conversations.open',
      this.#botToken,
      {
        body: { users: message.senderUserId }
      },
      signal
    )
    const channel = slackRecord(data.channel) ? data.channel.id : undefined
    if (typeof channel !== 'string' || !/^D[A-Z0-9]+$/.test(channel)) {
      throw new SlackApiError('conversations.open', 'invalid_response')
    }
    await this.#post(channel, text, undefined, signal)
  }

  #checkTarget(target: SlackReplyTarget): void {
    if (
      target.workspaceId !== this.identity.workspaceId ||
      !slackChannelId(target.channelId) ||
      !slackTimestamp(target.threadTs)
    ) {
      throw new Error('Invalid Slack reply target')
    }
  }

  async #post(
    channel: string,
    text: string,
    threadTs: string | undefined,
    signal?: AbortSignal
  ): Promise<void> {
    await slackRequest(
      this.#fetch,
      'chat.postMessage',
      this.#botToken,
      {
        body: {
          channel,
          text,
          ...(threadTs && { thread_ts: threadTs }),
          mrkdwn: false,
          parse: 'none',
          unfurl_links: false,
          unfurl_media: false
        }
      },
      signal
    )
  }
}
