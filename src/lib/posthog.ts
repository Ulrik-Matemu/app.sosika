import posthog from 'posthog-js'
import { isImpersonating } from './impersonation'

let initialized = false

// Admin and the vendor link pages aren't customer traffic: keep them out of
// the web analytics the admin console reads back (workers/src/lib/posthogQuery.ts).
const EXCLUDED_PATHS = /^\/(admin|v)(\/|$)/

export function initPostHog() {
  if (initialized) return
  if (!import.meta.env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN) {
    console.warn('Missing PostHog token')
    return
  }

  posthog.init(import.meta.env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN, {
    api_host: import.meta.env.VITE_PUBLIC_POSTHOG_HOST,
    defaults: '2026-01-30',
    // SPA page views on every route change (visitors, top pages, sources).
    capture_pageview: 'history_change',
    autocapture: true,
    // JS errors -> PostHog error tracking ($exception events).
    capture_exceptions: true,
    // Core Web Vitals ($web_vitals events: LCP, INP, CLS, FCP).
    capture_performance: { web_vitals: true },
    persistence: 'localStorage+cookie',
    debug: import.meta.env.DEV,
    before_send: (event) => {
      if (!event) return null
      // An admin logged in as a customer isn't customer traffic.
      if (isImpersonating()) return null
      const path = typeof window !== 'undefined' ? window.location.pathname : ''
      return EXCLUDED_PATHS.test(path) ? null : event
    },
  })

  initialized = true
}

export default posthog
