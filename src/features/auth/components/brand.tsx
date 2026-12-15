import { ChartNoAxesCombined } from 'lucide-react'

export function BrandMark() {
  return (
    <span className="flex items-center gap-2.5 text-base font-semibold tracking-tight">
      <span className="grid size-9 place-items-center rounded-xl bg-[#e3d4ff] text-[#382359]">
        <ChartNoAxesCombined aria-hidden="true" className="size-5" />
      </span>
      Expense Tracker
    </span>
  )
}

/** A decorative landscape, independent of account data. */
export function BrandPanel() {
  return (
    <aside className="relative isolate flex flex-col overflow-hidden bg-linear-to-b from-[#261939] via-[#503779] to-[#9878ae] px-6 py-6 text-[#fff9ec] lg:w-[48%] lg:rounded-[1.75rem] lg:p-12 xl:p-16">
      <BrandMark />
      <div className="z-10 hidden max-w-xl pt-[10vh] lg:block">
        <p className="font-display text-5xl leading-[1.06] tracking-tight xl:text-6xl">
          The little things
          <br />
          <em className="text-[#f4d49e]">add up.</em>
        </p>
        <p className="mt-6 max-w-xs text-base leading-relaxed text-[#eee5fc]">
          Track daily spending, plan for bills and see your savings grow over
          time.
        </p>
      </div>
      <svg
        aria-hidden="true"
        viewBox="0 0 600 450"
        preserveAspectRatio="xMidYMax slice"
        className="absolute right-0 bottom-0 -z-10 h-full w-36 [mask-image:linear-gradient(to_right,transparent,black_48%)] lg:[mask-image:none] lg:relative lg:mt-auto lg:-mx-12 lg:-mb-12 lg:h-auto lg:w-[calc(100%+6rem)] xl:-mx-16 xl:-mb-16 xl:w-[calc(100%+8rem)]"
      >
        <g fill="none" stroke="#f9e3bb" strokeOpacity=".38">
          {[80, 104, 128].map((r) => (
            <circle key={r} cx="424" cy="180" r={r} />
          ))}
        </g>
        <circle cx="424" cy="180" r="61" fill="#ffdfa5" />
        <path fill="#b4a0ce" d="M0 215 Q120 285 283 227 T600 185 V450 H0Z" />
        <path fill="#72578f" d="M0 152 C166 158 205 310 600 230 V450 H0Z" />
        <path fill="#47766e" d="M0 370 C210 265 310 356 600 195 V450 H0Z" />
        <path fill="#254949" d="M0 260 C190 277 300 440 600 292 V450 H0Z" />
        <path fill="#201832" d="M0 410 C190 327 400 458 600 316 V450 H0Z" />
        <g stroke="#ffedcb" fill="none" opacity=".35">
          {Array.from({ length: 12 }, (_, i) => (
            <path
              key={i}
              transform={`translate(0 ${i * 7})`}
              d="M0 270 C190 287 300 450 600 302"
            />
          ))}
        </g>
      </svg>
    </aside>
  )
}
