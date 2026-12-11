/**
 * Brand identity for the auth screens: a compact mark (gradient wallet tile +
 * wordmark) shown above the form on small screens, and a full-height showcase
 * panel shown beside the form on large ones.
 *
 * The panel keeps ONE fixed brand palette (the light theme's violet/cream/
 * sage trio) instead of theme variables: a marketing surface reads best when
 * it is identical in light and dark, and every text-on-gradient pair holds
 * WCAG AA. Everything here is static display copy — no live data.
 */
import {
  Repeat,
  ShieldCheck,
  Sparkles,
  Target,
  Wallet,
  type LucideIcon,
} from 'lucide-react'

/** Logo tile + wordmark. `onDark` puts the wordmark on the brand gradient. */
export function BrandMark({ onDark = false }: { onDark?: boolean }) {
  return (
    <span className="flex items-center gap-2.5">
      <span className="grid size-9 place-items-center rounded-xl bg-gradient-to-br from-[#6a4a9e] to-[#573989] text-[#fffcf7] shadow-lg shadow-[#573989]/30 ring-1 ring-[#d6bafa]/40">
        <Wallet aria-hidden="true" className="size-4" />
      </span>
      <span
        className={`text-[15px] font-semibold tracking-tight ${
          onDark ? 'text-[#fffcf7]' : 'text-base-content'
        }`}
      >
        Expense Tracker
      </span>
    </span>
  )
}

const FEATURES: Array<{ icon: LucideIcon; title: string; copy: string }> = [
  {
    icon: ShieldCheck,
    title: 'Private by design',
    copy: 'Your ledger is yours alone — nothing is sold, shared or mined.',
  },
  {
    icon: Repeat,
    title: 'Recurring, handled',
    copy: 'Rent, salary, subscriptions — repeats post themselves on time.',
  },
  {
    icon: Target,
    title: 'Goals that land',
    copy: 'Budgets and savings targets with a clear line of sight.',
  },
]

/** The left-hand showcase: texture, glows, pitch and a mock overview card. */
export function BrandPanel() {
  return (
    <aside className="relative hidden select-none flex-col justify-between overflow-hidden p-10 text-[#f4edf4] lg:flex lg:w-[46%] xl:p-14 bg-[linear-gradient(165deg,#6a4a9e_0%,#573989_38%,#302642_100%)]">
      {/* Texture and glow — purely decorative. */}
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-[radial-gradient(rgb(255_255_255/0.07)_1px,transparent_1px)] [background-size:22px_22px]"
      />
      <div
        aria-hidden="true"
        className="absolute -top-32 -right-24 size-96 rounded-full bg-[#d6bafa] opacity-25 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="absolute -bottom-36 -left-28 size-[26rem] rounded-full bg-[#7fb9a3] opacity-20 blur-3xl"
      />

      <div className="relative">
        <BrandMark onDark />
      </div>

      <div className="relative max-w-md space-y-8">
        <div className="space-y-4">
          <p className="inline-flex items-center gap-2 rounded-full bg-white/10 px-3 py-1 text-xs font-medium tracking-wide text-[#e9ddfa] ring-1 ring-white/15">
            <Sparkles aria-hidden="true" className="size-3.5" />
            Personal finance, calm and clear
          </p>
          {/* A paragraph, not a heading: the page's only h1 lives in the
              form column, so the outline stays ordered for screen readers. */}
          <p className="text-3xl font-semibold tracking-tight text-[#fffcf7] xl:text-4xl xl:leading-[1.15]">
            Every rupee, quietly accounted for.
          </p>
          <p className="text-sm leading-relaxed text-[#f4edf4]/70">
            Expenses, recurring bills, budgets and goals — one calm place for
            the whole picture.
          </p>
        </div>

        <ul className="space-y-4">
          {FEATURES.map(({ icon: Icon, title, copy }) => (
            <li key={title} className="flex gap-3.5">
              <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg bg-white/10 ring-1 ring-white/15">
                <Icon aria-hidden="true" className="size-4 text-[#d6bafa]" />
              </span>
              <div>
                <p className="text-sm font-semibold text-[#fffcf7]">{title}</p>
                <p className="mt-0.5 text-[13px] leading-relaxed text-[#f4edf4]/65">
                  {copy}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <div className="relative">
        <div className="rounded-xl border border-white/15 bg-white/10 p-4 backdrop-blur-sm">
          <div className="flex items-baseline justify-between text-xs text-[#f4edf4]/70">
            <span>December budget</span>
            <span>₹5,750 left</span>
          </div>
          <p className="mt-1 text-lg font-semibold tracking-tight text-[#fffcf7]">
            ₹18,250{' '}
            <span className="text-sm font-normal text-[#f4edf4]/60">
              of ₹24,000
            </span>
          </p>
          <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-white/15">
            <div className="h-full w-[76%] rounded-full bg-gradient-to-r from-[#d6bafa] to-[#9f7fd1]" />
          </div>
        </div>
        <p className="mt-6 text-xs text-[#f4edf4]/50">
          Calm bookkeeping for busy people.
        </p>
      </div>
    </aside>
  )
}
