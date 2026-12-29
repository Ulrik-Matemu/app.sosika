import posthog from 'posthog-js'
import { isImpersonating } from './impersonation'
import { scrub } from './analyticsPrivacy'

let initialized = false

// Admin and the vendor link pages aren't customer traffic: keep them out of
// the web analytics the admin console reads back (workers/src/lib/posthogQuery.ts).
// /l/ is a receiver's private link: nothing about that page is recorded.
const EXCLUDED_PATHS = /^\/(admin|impersonate|v|t|l)(\/|$)/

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
    // Clicks are still counted, but without the text or attributes of what was
    // clicked: that is where names, phones and addresses are on screen.
    mask_all_text: true,
    mask_all_element_attributes: true,
    // A replay records the screen itself (saved places, order pages, maps).
    disable_session_recording: true,
    disable_capture_url_hashes: true,
    // The app uses no feature flags, and that request sends the first-visit URL
    // without passing through before_send.
    advanced_disable_feature_flags: true,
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
      if (EXCLUDED_PATHS.test(path)) return null
      return {
        ...event,
        properties: scrub(event.properties),
        ...(event.$set ? { $set: scrub(event.$set) } : {}),
        ...(event.$set_once ? { $set_once: scrub(event.$set_once) } : {}),
      }
    },
  })

  initialized = true
}

export default posthog
