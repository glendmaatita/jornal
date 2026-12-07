import { afterAll, beforeAll, expect, test } from "bun:test"
import { chromium, type Browser } from "@playwright/test"

// Include browser checks with RUN_OAUTH_BROWSER_TESTS=1; set
// PLAYWRIGHT_CHANNEL=chrome to use an installed Chrome instead of Chromium.
let upstream: ReturnType<typeof Bun.serve>
let proxy: ReturnType<typeof Bun.spawn>
let browser: Browser
let origin: string
let dashboardRequests = 0
const runBrowserTests = process.env.RUN_OAUTH_BROWSER_TESTS === "1"

beforeAll(async () => {
  upstream = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/api/oauth2-redirect") {
        const outcome = url.searchParams.get("outcome") || "success"
        return new Response(null, {
          status: 302,
          headers: {
            Location: `/_/#/auth/oauth2-redirect-${outcome}`,
            "Cross-Origin-Opener-Policy": "same-origin",
          },
        })
      }
      dashboardRequests++
      // The old proxy silently followed the redirect and returned this page.
      return new Response("Dashboard without a working close script")
    },
  })
  proxy = Bun.spawn([process.execPath, "run", "server.ts"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, PORT: "0", POCKETBASE_INTERNAL_URL: `http://127.0.0.1:${upstream.port}` },
    stdout: "pipe",
    stderr: "inherit",
  })
  const reader = (proxy.stdout as ReadableStream<Uint8Array>).getReader()
  let output = ""
  while (!output.includes("Jornal is listening")) {
    const { value, done } = await reader.read()
    if (done) throw new Error("Proxy stopped before listening")
    output += new TextDecoder().decode(value)
  }
  reader.releaseLock()
  const port = output.match(/http:\/\/[^:]+:(\d+)/)?.[1]
  if (!port) throw new Error("Proxy did not report its port")
  origin = `http://127.0.0.1:${port}`
  if (runBrowserTests) browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || undefined })
})

afterAll(async () => {
  await browser?.close()
  proxy?.kill()
  if (proxy) await proxy.exited
  upstream?.stop(true)
})

for (const outcome of ["success", "failure"]) {
  test(`OAuth ${outcome} returns the close document without loading the dashboard`, async () => {
    const response = await fetch(`${origin}/pb/api/oauth2-redirect?outcome=${outcome}`)
    expect(response.status).toBe(200)
    expect(response.headers.get("cache-control")).toBe("no-store")
    expect(response.headers.get("cross-origin-opener-policy")).toBe("same-origin-allow-popups")
    expect(await response.text()).toContain("window.close()")
    expect(dashboardRequests).toBe(0)
  })

  test.skipIf(!runBrowserTests)(`OAuth ${outcome} closes a real browser popup`, async () => {
    const context = await browser.newContext()
    try {
      const page = await context.newPage()
      await page.goto(`${origin}/healthz`)
      const popupPromise = page.waitForEvent("popup")
      await page.evaluate('window.open("about:blank", "oauth"); undefined')
      const popup = await popupPromise
      const closed = popup.waitForEvent("close")
      // A self-closing document may interrupt Playwright's navigation wait.
      await popup.goto(`${origin}/pb/api/oauth2-redirect?outcome=${outcome}`).catch((error) => {
        if (!popup.isClosed()) throw error
      })
      await closed
      expect(popup.isClosed()).toBe(true)
      expect(dashboardRequests).toBe(0)
    } finally {
      await context.close()
    }
  })
}
