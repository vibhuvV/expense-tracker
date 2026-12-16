// Run with `node scripts/generate-app-icons.ts` after changing the sidebar brand.
import { ChartNoAxesCombined } from 'lucide-react'
import { chromium } from 'playwright'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  for (const [name, size, rounded] of [
    ['icon-192', 192, true],
    ['icon-512', 512, true],
    // Let the OS apply its own mask to full-bleed icons.
    ['icon-maskable-512', 512, false],
    ['apple-touch-icon', 180, false],
  ] as const) {
    const chart = renderToStaticMarkup(
      createElement(ChartNoAxesCombined, {
        color: '#fffcf7',
        size: size * (20 / 32),
      }),
    )
    await page.setViewportSize({ width: size, height: size })
    await page.setContent(`
      <style>
        body { margin: 0 }
        main { display: grid; place-items: center; height: 100vh;
               background: #573989; border-radius: ${rounded ? '50%' : '0'} }
      </style>
      <main>${chart}</main>
    `)
    await page.screenshot({
      path: `public/${name}.png`,
      omitBackground: true,
    })
  }
} finally {
  await browser.close()
}
