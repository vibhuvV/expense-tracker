/**
 * Shared frame for the five auth pages: a calm, centered card that fits at
 * 375 px with no horizontal scroll and works in both themes (plain base
 * colors only). Children own their headings so each page states its intent.
 */
import type { ReactNode } from 'react'

export function AuthCard({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-sm flex-col justify-center px-4 py-10">
      <p className="mb-6 text-center text-lg font-semibold tracking-tight">
        Expense Tracker
      </p>
      <div className="card border border-base-300 bg-base-100 shadow-sm">
        <div className="card-body gap-5">{children}</div>
      </div>
    </div>
  )
}

export function AuthTitle({ children }: { children: ReactNode }) {
  return <h1 className="text-xl font-semibold tracking-tight">{children}</h1>
}
