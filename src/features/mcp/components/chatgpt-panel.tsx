import { useEffect, useId, useState } from 'react'

import { ConfirmDialog } from '../../../components/confirm-dialog'
import { formatDay } from '../../../components/format'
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
      'Only what you ask for — nothing is read unless you ask in chat. add_transaction returns a small receipt: amount, category, date and the saved id (scope transactions:create). get_transactions returns matching saved transactions, including any notes and tags you saved (scope transactions:read). get_dashboard_summary returns the same summary numbers the dashboard page shows — today and last-7-days spend, month totals, budget status, goal progress and health score. Example reads: "How much did I spend last week?" or "Show last month\'s grocery spend". ChatGPT can never edit or delete anything.',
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
  const [note, setNote] = useState<string>()
  const [copyState, setCopyState] = useState<'copied' | 'error'>()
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
      setCopyState('copied')
    } catch {
      // Clipboard permission denied (or unsupported): the URL stays
      // selectable text right above, so copying by hand still works.
      setCopyState('error')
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

      <div
        aria-labelledby={`${id}-card`}
        className="mt-3 space-y-3 rounded-field border border-base-300 p-3 sm:p-4"
        role="group"
      >
        <h3 id={`${id}-card`} className="text-sm font-semibold">
          ChatGPT
        </h3>
        <p className="text-sm text-base-content/70">
          Save expenses and income from a chat, and ask for your numbers.
        </p>

        <div className="flex items-center gap-2">
          {connected ? (
            status.writesEnabled ? (
              <span className="badge badge-success badge-sm">Connected</span>
            ) : (
              <span className="badge badge-warning badge-sm">
                Connected — saving off
              </span>
            )
          ) : (
            <span className="badge badge-ghost badge-sm">Not connected</span>
          )}
        </div>

        {connected && !status.writesEnabled && (
          <div role="status" className="alert alert-warning text-sm">
            <span>
              Saving from ChatGPT is temporarily off. You can still ask ChatGPT
              to read your transactions and summaries; new saves are paused.
            </span>
          </div>
        )}

        <p aria-live="polite" role="status" className="sr-only">
          {note}
        </p>

        <div>
          <p
            className="text-xs font-medium text-base-content/60"
            id={`${id}-endpoint-label`}
          >
            Endpoint URL — paste this into ChatGPT
          </p>
          <div className="mt-1 flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate rounded bg-base-200 px-2 py-1 text-xs">
              {endpointUrl || '…'}
            </code>
            <button
              type="button"
              aria-label="Copy endpoint URL"
              className="btn btn-outline btn-xs"
              disabled={!endpointUrl}
              onClick={() => void copyEndpoint()}
            >
              Copy
            </button>
          </div>
          {copyState === 'copied' && (
            <p role="status" className="mt-1 text-xs text-success">
              Copied.
            </p>
          )}
          {copyState === 'error' && (
            <p role="alert" className="mt-1 text-xs text-error">
              Copy failed — select the URL above and copy it by hand.
            </p>
          )}
        </div>

        {connected ? (
          <ul className="space-y-3">
            {status.consents.map((consent) => (
              <li
                key={consent.id}
                className="space-y-2 rounded-field border border-base-300 p-3"
              >
                <div className="flex flex-wrap gap-1">
                  {consent.scopes.map((scope) => (
                    <span
                      key={scope}
                      className="badge badge-outline badge-sm tabular-nums"
                    >
                      {scope}
                    </span>
                  ))}
                </div>
                <p className="text-xs break-all text-base-content/60">
                  {consent.clientId}
                </p>
                {consent.createdAt.slice(0, 10).length === 10 && (
                  <p className="text-sm text-base-content/70">
                    Connected{' '}
                    {formatDay(consent.createdAt.slice(0, 10), dateFormat)}
                  </p>
                )}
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
                  body="ChatGPT immediately loses access — it can no longer add or read anything on your account. Disconnect stops new saves immediately; connect again from ChatGPT to re-authorize."
                  confirmLabel="Disconnect"
                  destructive
                  onConfirm={() => onDisconnect(consent.id)}
                  onConfirmed={() => {
                    setCopyState(undefined)
                    setNote(
                      'ChatGPT disconnected. Connect again from ChatGPT to re-authorize.',
                    )
                  }}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-base-content/70">
            ChatGPT is not connected yet. In ChatGPT: Plugins → Add custom MCP
            server — paste the endpoint URL above, choose OAuth, sign in and
            review the permissions before allowing.
          </p>
        )}
      </div>

      <div
        aria-labelledby={`${id}-faq`}
        className="mt-4 space-y-1"
        role="group"
      >
        <h3 id={`${id}-faq`} className="text-sm font-semibold">
          Frequently asked questions
        </h3>
        {FAQ.map((entry) => (
          <details
            key={entry.question}
            className="collapse collapse-arrow rounded-field border border-base-300"
          >
            <summary className="collapse-title text-sm font-medium">
              {entry.question}
            </summary>
            <div className="collapse-content text-sm text-base-content/70">
              <p>{entry.answer}</p>
            </div>
          </details>
        ))}
      </div>
    </section>
  )
}
