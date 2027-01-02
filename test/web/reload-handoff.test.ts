/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 */

import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

import type { LogPage, Overview } from '../../src/shared/types.ts'
import { ApiError, fetchOverview, signOut } from '../../src/web/api.ts'
import type * as ReloadHandoff from '../../src/web/reload-handoff.ts'
import { leaveHandoff, takeHandoff, type Handoff } from '../../src/web/reload-handoff.ts'

const NOW = 1_700_000_000_000
const OVERVIEW: Overview = { instances: [], logCounts: [], store: 'ok' }
const PAGE: LogPage = {
  lines: [{ id: 7, instance: 'example-1', ts: NOW, plugin: 'Example', level: 'info', message: 'Door opened', system: false }],
  hasMore: true, latestId: 9,
}
const HANDOFF: Handoff = { overview: OVERVIEW, page: PAGE, isLive: true }

let stored: Map<string, string>
let visited: string[]

beforeEach(() => {
  stored = new Map()
  visited = []
  Object.assign(globalThis, {
    window: {
      location: { assign: (path: string) => visited.push(path) },
      sessionStorage: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => stored.set(key, value),
        removeItem: (key: string) => stored.delete(key),
      },
    },
  })
})

describe('what a page leaves for the next one', () => {
  it('comes back once, and only for the same filters', () => {
    leaveHandoff('?level=error', HANDOFF, NOW)
    assert.deepEqual(takeHandoff('?level=error', NOW + 300), HANDOFF)
    assert.equal(takeHandoff('?level=error', NOW + 300), null, 'it is used once')

    leaveHandoff('?level=error', HANDOFF, NOW)
    assert.equal(takeHandoff('', NOW + 300), null, 'the lines are from other filters')
    assert.equal(stored.size, 0, 'a copy that does not fit goes too')
  })

  it('counts for a few seconds', () => {
    leaveHandoff('', HANDOFF, NOW)
    assert.equal(takeHandoff('', NOW + 10_001), null)
    leaveHandoff('', HANDOFF, NOW)
    assert.equal(takeHandoff('', NOW - 1), null, 'the clock was set back')
    assert.equal(stored.size, 0)
  })

  it('is checked like an answer from the server', () => {
    for (const text of ['not JSON', '7', '{}', JSON.stringify({ savedAt: NOW, query: '', overview: {}, page: PAGE })]) {
      stored.set('keystone.reload', text)
      assert.equal(takeHandoff('', NOW), null, text)
      assert.equal(stored.size, 0)
    }
  })

  it('is left out when the browser has no storage for it', () => {
    const refuse = (): never => {
      throw new DOMException('no storage', 'SecurityError')
    }
    Object.assign(globalThis.window, { sessionStorage: { getItem: refuse, setItem: refuse, removeItem: refuse } })
    leaveHandoff('', HANDOFF, NOW)
    assert.equal(takeHandoff('', NOW), null)
  })
})

describe('the end of a session', () => {
  /** A page of its own, as after a load: once a page has dropped the copy, it leaves no other. */
  let loads = 0
  const freshPage = async (): Promise<typeof ReloadHandoff> =>
    await import(`../../src/web/reload-handoff.ts?load=${++loads}`) as typeof ReloadHandoff

  it('removes the copy, and the page leaves no new one on its way out', async () => {
    const { dropHandoff, leaveHandoff: leave } = await freshPage()
    leave('', HANDOFF, NOW)
    assert.equal(stored.size, 1)
    dropHandoff()
    assert.equal(stored.size, 0)
    leave('', HANDOFF, NOW)
    assert.equal(stored.size, 0)
  })

  it('is seen by a request that the server refuses, and by a sign-out', async () => {
    globalThis.fetch = () => Promise.resolve(new Response('{}', { status: 401 }))
    leaveHandoff('', HANDOFF, NOW)
    await assert.rejects(fetchOverview(), ApiError)
    assert.deepEqual([stored.size, visited], [0, ['/login']])

    stored.set('keystone.reload', 'left by another page')
    let sentType: string | null = null
    globalThis.fetch = (_url, init) => {
      sentType = new Headers(init?.headers).get('content-type')
      return Promise.reject(new TypeError('offline'))
    }
    await signOut()
    assert.equal(sentType, 'application/json', 'the server refuses a sign-out without it')
    assert.deepEqual([stored.size, visited], [0, ['/login', '/login']])
  })
})
