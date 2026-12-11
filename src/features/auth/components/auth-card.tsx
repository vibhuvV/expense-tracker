/**
 * Shared frame for the auth pages (sign-in, sign-up, forgot/reset password,
 * e-mail verification and their success states): a brand showcase panel sits
 * beside the form on large screens; below `lg` everything folds into a single
 * centred column under a compact brand header — still scroll-free at 375 px.
 *
 * The card is glassy (translucent + blur) over an ambient backdrop, and both
 * the backdrop wash and the dot grid derive from theme variables, so they
 * follow light and dark automatically. Children own their headings so each
 * page states its intent.
 */
import type { ReactNode } from 'react'

import { BrandMark, BrandPanel } from './brand'

export function AuthCard({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh bg-base-100 text-base-content">
      <BrandPanel />

      <div className="relative flex min-w-0 flex-1 flex-col">
        {/* Ambient backdrop: one violet wash plus a faint dot grid, both
            fading towards the edges so the card stays the focal point. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(90%_60%_at_50%_0%,color-mix(in_oklab,var(--color-primary)_9%,transparent),transparent)]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(var(--color-base-300)_1px,transparent_1px)] opacity-40 [background-size:24px_24px] [mask-image:radial-gradient(70%_60%_at_50%_35%,black,transparent)]"
        />

        <header className="relative z-10 flex justify-center pt-10 lg:hidden">
          <BrandMark />
        </header>

        <main className="relative z-10 flex flex-1 items-center justify-center px-4 py-10 sm:px-6">
          <div className="auth-rise w-full max-w-sm">
            <div className="card rounded-2xl border border-base-300/70 bg-base-100/85 shadow-[0_24px_70px_-32px_rgb(87_57_137/0.45)] backdrop-blur-sm">
              <div className="card-body gap-6">{children}</div>
            </div>
            <p className="mt-6 text-center text-xs text-base-content/50">
              Expense Tracker — calm bookkeeping for busy people.
            </p>
          </div>
        </main>
      </div>
    </div>
  )
}

/**
 * The page's single h1, optionally preceded by a small uppercase eyebrow
 * ("Welcome back") that sets the tone without changing the accessible name.
 */
export function AuthTitle({
  children,
  eyebrow,
}: {
  children: ReactNode
  eyebrow?: string
}) {
  return (
    <div className="space-y-1.5">
      {eyebrow && (
        <p className="text-[11px] font-semibold tracking-[0.2em] text-primary uppercase">
          {eyebrow}
        </p>
      )}
      <h1 className="text-2xl font-bold tracking-tight">{children}</h1>
    </div>
  )
}
