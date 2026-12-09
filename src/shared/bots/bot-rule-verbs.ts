export const OUTSIDER_RULE_VERBS: Readonly<Partial<Record<string, true>>> = {
  bot_item_open: true,
  bot_item_update: true,
  bot_item_close: true,
  bot_ask: true,
  bot_wait: true,
  bot_remind: true,
  bot_wait_cancel: true,
  bot_report: true
}

export const BOT_ONLY_RULE_VERBS: Readonly<Partial<Record<string, true>>> = {
  ...OUTSIDER_RULE_VERBS,
  bot_forget: true,
  bot_remember: true,
  bot_schedule_propose: true,
  bot_slack_reply: true,
  bot_gmail_draft: true,
  bot_gmail_send: true
}
