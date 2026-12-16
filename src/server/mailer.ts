/**
 * Pluggable mailer (ADR-0014): ONE function callers use, ONE place that knows
 * how email is delivered. The provider is selected once by `EMAIL_PROVIDER`:
 *
 * - `console` (development default): logs recipient + link. The verification
 *   and reset links carry their single-use token by design; nothing beyond
 *   the link itself is logged.
 * - `file` (tests, end-to-end): appends one JSON line per mail to the outbox
 *   file (`MAIL_OUTBOX_FILE`, default `.mail-outbox.jsonl`) — the test
 *   harness reads assertions out of it. Written only in test/e2e runs.
 *
 * - `resend` (production): sends mail through the Resend API.
 */
import { appendFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'

import { env } from '../lib/env'
import { logger } from '../lib/logger'

export interface MailInput {
  to: string
  subject: string
  text: string
  html?: string
}

type Provider = (mail: MailInput) => Promise<void>

const consoleProvider: Provider = async (mail) => {
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'The console mail provider is only available in development.',
    )
  }
  // ADR-0014 exception to the logging redaction rules: the dev console must
  // show the verification/reset link or authentication cannot be exercised
  // at all. Recipient + subject + body; nothing else (no headers, no tokens).
  logger.info(`mail to=${mail.to} subject="${mail.subject}" ${mail.text}`)
}

const fileProvider: Provider = async (mail) => {
  const line = JSON.stringify({
    at: new Date().toISOString(),
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
  })
  await mkdir(dirname(env.mailOutboxFile), { recursive: true })
  await appendFile(env.mailOutboxFile, `${line}\n`, 'utf8')
}

const resendProvider: Provider = async (mail) => {
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.resendApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ from: env.resendFrom, ...mail }),
    signal: AbortSignal.timeout(10_000),
  })

  await response.body?.cancel()
  if (!response.ok) {
    throw new Error(`Resend failed to send email (HTTP ${response.status}).`)
  }
}

const providers: Record<typeof env.emailProvider, Provider> = {
  console: consoleProvider,
  file: fileProvider,
  resend: resendProvider,
}

export function sendMail(mail: MailInput): Promise<void> {
  return providers[env.emailProvider](mail)
}
