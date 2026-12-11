import { readFileSync } from 'node:fs'

const OUTBOX_FILE = 'test-results/e2e-mail-outbox.jsonl'
const APP_ORIGIN = 'http://localhost:3100'

interface OutboxMail {
  to: string
  subject: string
  text: string
}

/** Poll the asynchronous file outbox for the current test's recipient. */
export async function readMail(
  matches: (mail: OutboxMail) => boolean,
): Promise<OutboxMail> {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const lines = readFileSync(OUTBOX_FILE, 'utf8')
        .split('\n')
        .filter((line) => line.trim() !== '')
      const mails = lines
        .map((line) => JSON.parse(line) as OutboxMail)
        .filter(matches)
      const last = mails.at(-1)
      if (last) return last
    } catch {
      // Not written yet — the mailer appends asynchronously.
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`No matching mail appeared in ${OUTBOX_FILE} within 10s`)
}

/** Use the preview origin if a developer's .env points mailed links at dev. */
export function linkFrom(mail: OutboxMail): string {
  const raw = mail.text.match(/https?:\/\/\S+/)?.[0]
  if (!raw) throw new Error(`No link found in mail "${mail.subject}"`)
  const url = new URL(raw)
  url.protocol = 'http:'
  url.host = new URL(APP_ORIGIN).host
  return url.toString()
}
