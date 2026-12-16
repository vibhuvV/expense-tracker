import { useEffect, useState, type ReactNode } from 'react'

import { BrandPanel } from './brand'

export function AuthCard({ children }: { children: ReactNode }) {
  // A native form submission before hydration would just reload this page.
  const [ready, setReady] = useState(false)
  useEffect(() => setReady(true), [])

  return (
    <div className="flex h-dvh flex-col bg-base-100 text-base-content lg:flex-row lg:p-5">
      <BrandPanel />
      <main
        inert={!ready}
        aria-busy={!ready}
        className="flex min-h-0 min-w-0 flex-1 flex-col items-center overflow-y-auto px-5 py-6 sm:px-10 lg:py-8"
      >
        <div className="auth-rise my-auto w-full shrink-0 max-w-[24rem] space-y-6">
          {children}
        </div>
      </main>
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
      <h1 className="font-display text-4xl tracking-tight sm:text-5xl">
        {children}
      </h1>
    </div>
  )
}
