import {
  Check,
  ChevronDown,
  Copy,
  MessageCircle,
  CircleHelp,
} from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'

import { ConfirmDialog } from '../../../components/confirm-dialog'
import { formatDay } from '../../../components/format'
import { scopeLabel } from './scope-copy'
import { useFlash } from '../../../hooks/use-flash'
import type { DateFormat } from '../../auth/contracts'

export interface ChatGptConsentSummary {
  id: string
  clientId: string
  /** Raw OAuth scopes granted, e.g. ['transactions:create', 'transactions:read']. */
  scopes: readonly string[]
  /** ISO timestamp of when the consent was granted (server-provided). */
  createdAt: string
}

export interface ChatGptPanelStatus {
  /**
   * Master switch for the ADD tool (the backend slice owns the source;
   * false until it is wired up). Reads asked for in chat are unaffected.
   */
  writesEnabled: boolean
  /** The user's consents, already filtered to MCP clients by the caller. */
  consents: readonly ChatGptConsentSummary[]
}

interface ChatGptPanelProps {
  status: ChatGptPanelStatus
  /** The user's date format for the "Connected <day>" line. */
  dateFormat: DateFormat
  /** Revokes one consent via the consent-management endpoint. Returns a user-facing error to keep the dialog open. */
  onDisconnect: (id: string) => Promise<void | string>
}

/**
 * The FAQ required by plan step 4, with the read-scope wording (FE-1
 * contract update). Entries stay plain strings so tests can assert them.
 */
const FAQ: ReadonlyArray<{ question: string; answer: string }> = [
  {
    question: 'Who can connect ChatGPT?',
    answer:
      'Custom remote MCP connections with write support need an eligible ChatGPT workspace — Business or Enterprise. Personal plans may not support writes; reading still works wherever custom MCP connections are available.',
  },
  {
    question: 'How do I add this to ChatGPT?',
    answer:
      'In ChatGPT, open Plugins → Add custom MCP server, paste the endpoint URL above, choose OAuth, sign in to Expense Tracker and review the permissions before allowing.',
  },
  {
    question: 'How do I use it in chat?',
    answer:
      'Invoke the connector with @ in a chat, then ask in plain language. Expense example: "Add ₹450 for groceries yesterday". Income example: "Record ₹12,000 salary income for today under Salary".',
  },
  {
    question: 'What data is shared in chat?',
    answer:
      'When you ask for transactions, ChatGPT can see matching entries, including notes and tags. Summaries include spending, monthly totals, budgets, savings goals and your health score. Try “How much did I spend last week?” When you add an entry, ChatGPT receives its amount, category, date and ID. It cannot edit or delete entries.',
  },
  {
    question: 'What dates does it use?',
    answer:
      'Your own time zone. "Today" is the default; "yesterday" and real dates (for example 2026-12-14) work.',
  },
  {
    question: 'What if the category is unclear?',
    answer:
      'Nothing is saved. Entries must name one of your exact, active categories; ChatGPT asks again when the category is missing, matches more than one, or is not active.',
  },
  {
    question: 'Not sure whether a save worked?',
    answer:
      'Check the Transactions page (or ask ChatGPT to read it back) before retrying. The same request never creates a second entry — the tool is idempotent, so a retry returns the original receipt.',
  },
  {
    question: 'How do I correct or remove an entry?',
    answer:
      'ChatGPT cannot edit or delete entries. Fix them on the Transactions page, or move them to Trash from there.',
  },
  {
    question: 'How do I revoke access?',
    answer:
      'Use Disconnect in this panel — the grant is revoked on the spot and ChatGPT loses access immediately. Nothing you already saved changes.',
  },
  {
    question: 'What happens when I disconnect?',
    answer:
      'Disconnect stops new saves immediately; connect again from ChatGPT to re-authorize.',
  },
]

/**
 * Settings → Integrations → ChatGPT (plan step 2 + the step-4 FAQ).
 * Presentational like the rest of the Settings composition: the route
 * supplies the status (consents come from the consent-management
 * endpoints, writesEnabled from the backend slice's server function) and
 * the disconnect handler, so this renders standalone in tests.
 */
export function ChatGptPanel({
  status,
  dateFormat,
  onDisconnect,
}: ChatGptPanelProps) {
  const id = useId()
  const [note, setNote] = useFlash()
  const heading = useRef<HTMLHeadingElement>(null)
  const [copied, flashCopied] = useFlash()
  const [copyFailed, setCopyFailed] = useState(false)
  // The origin is browser-only; keep the server render stable (no hydration
  // drift) by filling it in after mount. Until then the row shows a placeholder.
  const [endpointUrl, setEndpointUrl] = useState('')

  useEffect(() => {
    setEndpointUrl(`${window.location.origin}/mcp`)
  }, [])

  const connected = status.consents.length > 0

  const copyEndpoint = async () => {
    try {
      await navigator.clipboard.writeText(endpointUrl)
      setCopyFailed(false)
      flashCopied('Copied.')
    } catch {
      // Clipboard permission denied (or unsupported): the URL stays
      // selectable text right above, so copying by hand still works.
      flashCopied('')
      setCopyFailed(true)
    }
  }

  return (
    <section
      aria-labelledby={`${id}-heading`}
      className="rounded-box border border-base-300 bg-base-100 p-4 sm:p-5"
    >
      <h2 id={`${id}-heading`} className="text-lg font-semibold">
        Integrations
      </h2>

      <div className="mt-4 flex items-start gap-3">
        <div className="grid size-10 shrink-0 place-items-center rounded-field bg-base-200 text-primary">
          <MessageCircle aria-hidden="true" className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h3 ref={heading} tabIndex={-1} className="font-semibold">
              ChatGPT
            </h3>
            <span
              className={`badge badge-sm ${!connected ? 'badge-ghost' : status.writesEnabled ? 'badge-soft badge-success' : 'badge-soft badge-warning'}`}
            >
              {!connected
                ? 'Not connected'
                : status.writesEnabled
                  ? 'Connected'
                  : 'Connected — saving off'}
            </span>
          </div>
          <p className="mt-1 text-sm text-base-content/75">
            Ask about your spending or record income and expenses in chat.
          </p>
        </div>
      </div>
      <p role="status" className="text-sm text-success empty:hidden mt-3">
        {note}
      </p>
      {connected && !status.writesEnabled && (
        <p
          role="status"
          className="alert alert-warning alert-soft mt-4 text-sm"
        >
          Saving from ChatGPT is temporarily off. You can still read
          transactions and summaries with read access.
        </p>
      )}
      {connected && (
        <ul className="mt-4 divide-y divide-base-300">
          {status.consents.map((consent) => (
            <li
              key={consent.id}
              className="flex flex-col items-start gap-3 py-3 sm:flex-row sm:items-center"
            >
              <div className="min-w-0 space-y-1.5 sm:flex-1">
                <p className="text-sm font-medium">
                  Connected{' '}
                  {consent.createdAt.slice(0, 10).length === 10 &&
                    formatDay(consent.createdAt.slice(0, 10), dateFormat)}
                </p>
                <p className="text-xs break-all text-base-content/70">
                  {consent.clientId}
                </p>
                <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  {consent.scopes.map((scope) => (
                    <li
                      key={scope}
                      className="flex items-start gap-1.5 wrap-anywhere"
                    >
                      <Check
                        aria-hidden="true"
                        className="mt-0.5 size-4 shrink-0 text-primary"
                      />
                      {scopeLabel(scope)}
                    </li>
                  ))}
                </ul>
              </div>
              <ConfirmDialog
                trigger={
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    className="btn btn-outline btn-error btn-sm"
                  >
                    Disconnect
                  </button>
                }
                title="Disconnect ChatGPT"
                body="This connection will lose access immediately. Your saved transactions will stay in Expense Tracker. You can reconnect from ChatGPT at any time."
                confirmLabel="Disconnect"
                destructive
                onConfirm={() => onDisconnect(consent.id)}
                onConfirmed={(wasOpen) => {
                  if (wasOpen) heading.current?.focus()
                  setNote('ChatGPT connection removed.')
                }}
              />
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 rounded-field bg-base-200/60 p-3 sm:p-4">
        <h4 className="text-sm font-semibold">MCP server URL</h4>
        <div className="mt-2 flex items-center gap-2">
          <code className="min-w-0 flex-1 select-all rounded-field border border-base-300 bg-base-100 px-3 py-2.5 text-xs wrap-anywhere">
            {endpointUrl || '…'}
          </code>
          <button
            type="button"
            aria-label="Copy endpoint URL"
            className="btn btn-primary btn-sm h-10"
            disabled={!endpointUrl}
            onClick={() => void copyEndpoint()}
          >
            {copied ? (
              <Check aria-hidden="true" className="size-4" />
            ) : (
              <Copy aria-hidden="true" className="size-4" />
            )}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <span role="status" className="sr-only">
          {copied}
        </span>
        {copyFailed && (
          <p role="alert" className="mt-2 text-sm text-error">
            Copy failed. Select the URL and copy it manually.
          </p>
        )}
        {!connected && (
          <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-base-content/80 marker:font-semibold marker:text-primary">
            <li>
              In ChatGPT, open <strong>Plugins → Add custom MCP server</strong>.
            </li>
            <li>
              Paste the URL above, select <strong>OAuth</strong> and sign in to
              Expense Tracker.
            </li>
            <li>Review the permissions and approve the connection.</li>
          </ol>
        )}
      </div>
      <details className="group/help mt-4 border-t border-base-300">
        <summary className="flex cursor-pointer list-none items-center gap-2 pt-4 text-sm font-medium text-primary [&::-webkit-details-marker]:hidden">
          <CircleHelp aria-hidden="true" className="size-4" />
          Frequently asked questions
          <ChevronDown
            aria-hidden="true"
            className="ml-auto size-4 group-open/help:rotate-180"
          />
        </summary>
        <div className="mt-3 divide-y divide-base-300">
          {FAQ.map((entry) => (
            <details key={entry.question} className="group/question">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-3 py-3 text-sm font-medium hover:text-primary [&::-webkit-details-marker]:hidden">
                {entry.question}
                <ChevronDown
                  aria-hidden="true"
                  className="size-4 shrink-0 group-open/question:rotate-180"
                />
              </summary>
              <p className="max-w-prose pb-3 text-sm leading-relaxed text-base-content/75">
                {entry.answer}
              </p>
            </details>
          ))}
        </div>
      </details>
    </section>
  )
}
