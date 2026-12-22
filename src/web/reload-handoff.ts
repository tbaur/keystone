/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * Carries what the dashboard shows across a reload. The old page leaves its
 * overview and newest log lines in the tab's sessionStorage as it goes away.
 * The new page draws them before its first paint, and then loads everything
 * from the server as usual, so a reload never shows an empty page.
 *
 * Only people who are signed in may see the log. So the copy is used once,
 * counts for a few seconds, and goes on sign-out and on the login page.
 */

import type { LogPage, Overview } from '../shared/types.ts'
import { readLogPage, readOverview } from './validate.ts'

const KEY = 'keystone.reload'
/** Long enough for a slow reload. An older copy is from a page that was left, not reloaded. */
const MAX_AGE_MS = 10_000

export interface Handoff {
  overview: Overview
  page: LogPage
  isLive: boolean
}

let isDropped = false

/** Leave a copy for the next page. `query` is the URL's, because the filters in it decide which lines show. */
export function leaveHandoff(query: string, handoff: Handoff, now = Date.now()): void {
  if (isDropped) {
    return
  }
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify({ ...handoff, query, savedAt: now }))
  } catch {
    // Storage is full or turned off. The next page starts empty and loads from the server.
  }
}

/** The copy from the page before this one, or null when there is none that fits. It is removed either way. */
export function takeHandoff(query: string, now = Date.now()): Handoff | null {
  try {
    const text = window.sessionStorage.getItem(KEY)
    window.sessionStorage.removeItem(KEY)
    const saved: unknown = JSON.parse(text ?? 'null')
    if (typeof saved !== 'object' || saved === null || !('savedAt' in saved) || typeof saved.savedAt !== 'number') {
      return null
    }
    const age = now - saved.savedAt
    if (age < 0 || age > MAX_AGE_MS || !('query' in saved) || saved.query !== query || !('overview' in saved) || !('page' in saved)) {
      return null
    }
    return { overview: readOverview(saved.overview), page: readLogPage(saved.page), isLive: 'isLive' in saved && saved.isLive === true }
  } catch {
    // Storage is turned off, or the copy is from another version of Keystone and has another shape.
    return null
  }
}

/** Remove the copy and leave no new one, because the session has ended. */
export function dropHandoff(): void {
  isDropped = true
  try {
    window.sessionStorage.removeItem(KEY)
  } catch {
    // Storage is turned off, so there is no copy.
  }
}
