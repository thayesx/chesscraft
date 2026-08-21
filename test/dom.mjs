/**
 * Shared jsdom harness.
 *
 * Four suites boot the real pages, and each needs the same set of globals. Kept
 * in one place so a new global (this file grew `location` when PvP mode started
 * reading the URL) is added once rather than in four drifting copies.
 */
import { JSDOM } from 'jsdom'
import { readFileSync } from 'node:fs'

export function bootDom(htmlPath, { url, clientId = null } = {}) {
  const dom = new JSDOM(readFileSync(htmlPath, 'utf8'), { url, pretendToBeVisual: true })
  const errors = []
  dom.window.addEventListener('error', (e) => errors.push(e.message))
  if (clientId) dom.window.localStorage.setItem('chesscraft.clientId', clientId)

  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.location = dom.window.location
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 0)
  // Node 22 exposes `navigator` as a getter-only global, so define rather than assign.
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })

  return { dom, errors, doc: dom.window.document }
}

/** Route relative URLs at the test server and stamp every request with a client id. */
export function stubFetch(base, clientId) {
  const real = globalThis.fetch
  globalThis.fetch = (u, opts = {}) =>
    real(String(u).startsWith('http') ? u : base + u, {
      ...opts,
      headers: { ...(opts.headers || {}), 'X-Client-Id': clientId },
    })
  return real // callers that must speak as a DIFFERENT client need the original
}
