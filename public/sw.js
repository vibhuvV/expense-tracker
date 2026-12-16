// Only handle launches. Never cache authenticated HTML, API results or writes.
self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET' || request.mode !== 'navigate') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || url.pathname !== '/dashboard')
    return

  event.respondWith(fetch(request).catch(offlineScreen))
})

function offlineScreen() {
  return new Response(
    `<!doctype html>
    <html lang="en">
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <title>Expense Tracker · Offline</title>
      <style>
        body { margin: 0; display: grid; place-items: center; min-height: 100dvh;
               background: #f9f6ee; color: #211a2b; font: 1rem/1.5 system-ui; }
        main { padding: 1.5rem; text-align: center; }
        a { display: inline-block; padding: .75rem 1.5rem; border-radius: .5rem;
            color: #fffcf7; background: #573989; font-weight: 600; text-decoration: none; }
      </style>
      <main>
        <h1>You're offline</h1>
        <p>Reconnect to open Expense Tracker.</p>
        <a href="/dashboard">Try again</a>
      </main>
    </html>`,
    {
      status: 503,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy':
          "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
        'Referrer-Policy': 'no-referrer',
      },
    },
  )
}
