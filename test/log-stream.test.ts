/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { ConnectionState } from '../src/shared/types.ts'
import { HomebridgeApi } from '../src/server/homebridge/api-client.ts'
import { LogStream } from '../src/server/homebridge/log-stream.ts'
import { stripAnsiText } from '../src/server/logs/line-parser.ts'
import { openDatabase } from '../src/server/store/database.ts'
import { LogStore } from '../src/server/store/log-store.ts'
import { FAKE_PIN, FAKE_SETUP_URI, FakeHomebridge, homebridgeLine, type FakeHomebridgeOptions } from './helpers/fake-homebridge.ts'
import { memoryLogger, waitFor } from './helpers/util.ts'

const TIMING = { replayQuietMs: 50, replayMaxMs: 1000, connectTimeoutMs: 1000 }
/** A whole second a little before the test runs, so stamped times are close to arrival. */
const BASE = Math.floor(Date.now() / 1000) * 1000 - 60_000

/** How Homebridge on a US-English host in `timeZone` stamps a line written `second` seconds after BASE. */
function at(second: number, timeZone = 'UTC'): string {
  return new Date(BASE + second * 1000).toLocaleString('en-US', { timeZone })
}

async function setup(t: { after: (fn: () => Promise<void> | void) => void }, log: string[], options: FakeHomebridgeOptions = {}, timing = TIMING) {
  const homebridge = await new FakeHomebridge({ log, ...options }).start()
  const store = new LogStore(openDatabase(':memory:'))
  const states: ConnectionState[] = []
  const errors: string[] = []
  const api = new HomebridgeApi({ baseUrl: homebridge.url, username: homebridge.username, password: homebridge.password })
  const stream = new LogStream({
    instance: 'example-1', api, logger: memoryLogger(), timing, random: () => 0,
    recentLines: () => store.recentPlain('example-1', 2000),
    onLines: (lines) => store.append(lines),
    onState: (state, error) => {
      states.push(state)
      if (error) errors.push(error)
    },
  })
  t.after(async () => {
    stream.stop()
    await homebridge.stop()
  })
  const messages = (): string[] => store.after(0, 1000).map((line) => stripAnsiText(line.message))
  return { homebridge, store, stream, states, errors, messages }
}

describe('LogStream', () => {
  it('stores the replay without the UI banner or blank lines, then live lines', async (t) => {
    const { homebridge, stream, states, messages } = await setup(t, [
      homebridgeLine(at(1), null, 'Homebridge is running'),
      '',
      '\u001b[39m  ',
      homebridgeLine(at(2), 'Example', 'Device offline', 'error'),
    ])
    stream.start()
    await waitFor(() => messages().length === 2)
    homebridge.append(homebridgeLine(at(3), 'Example', 'Device online'))
    await waitFor(() => messages().length === 3)
    assert.deepEqual(messages(), ['Homebridge is running', 'Device offline', 'Device online'])
    assert.ok(states.includes('connected'))
  })

  it('reads log times in the time zone that Homebridge UI reports', async (t) => {
    const zone = 'Asia/Kolkata'
    const { stream, store } = await setup(t, [homebridgeLine(at(1, zone), 'Example', 'hello')], { timeZone: zone })
    stream.start()
    const [line] = await waitFor(() => store.after(0, 10).length === 1 && store.after(0, 10))
    assert.equal(line?.ts, BASE + 1000)
  })

  it('learns the date order from the log, and stamps an entry whose date it cannot place with its arrival', async (t) => {
    const today = new Date(BASE)
    const proving = Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 2, 21, 8)
    const ambiguous = Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 3, 8)
    const ug = (instant: number): string => new Date(instant).toLocaleString('ug', { timeZone: 'UTC' })
    const { stream, store } = await setup(t, [
      homebridgeLine(ug(proving), 'Example', 'proves the order'),
      homebridgeLine(ug(ambiguous), 'Example', 'reads both ways'),
      homebridgeLine('1/2/1900, 10:00:00', 'Example', 'no calendar has this year'),
    ], { timeZone: 'UTC' })
    const started = Date.now()
    stream.start()
    const lines = await waitFor(() => store.after(0, 10).length === 3 && store.after(0, 10))
    assert.deepEqual(lines.map((line) => line.plugin), ['Example', 'Example', 'Example'])
    assert.equal(lines[0]?.ts, proving)
    assert.equal(lines[1]?.ts, ambiguous)
    assert.ok((lines[2]?.ts ?? 0) >= started && (lines[2]?.ts ?? 0) <= Date.now())
  })

  it('drops the cut-off line that a first replay starts with', async (t) => {
    const cut = homebridgeLine(at(1), 'Example', 'cut off').slice(12)
    const { stream, messages } = await setup(t, [cut, homebridgeLine(at(2), 'Example', 'whole')])
    stream.start()
    await waitFor(() => messages().length > 0)
    assert.deepEqual(messages(), ['whole'])
  })

  it('stores only the missed lines after a reconnect, between system lines', async (t) => {
    const { homebridge, stream, store, messages } = await setup(t, [1, 2, 3, 4].map((s) => homebridgeLine(at(s), 'Example', `line ${s}`)))
    stream.start()
    await waitFor(() => messages().length === 4)
    homebridge.dropLogSockets()
    homebridge.append(homebridgeLine(at(5), 'Example', 'line 5'))
    await waitFor(() => messages().includes('Log stream reconnected'), 8000)
    assert.deepEqual(messages(), ['line 1', 'line 2', 'line 3', 'line 4', 'Log stream lost (io server disconnect); reconnecting', 'line 5', 'Log stream reconnected'])
    const system = store.page({}, 100).lines.filter((line) => line.system)
    assert.deepEqual(system.map((line) => line.level), ['warn', 'info'])
  })

  it('masks the pairing codes that Homebridge prints at start, and still finds those lines in a replay', async (t) => {
    const qrRow = '\u001b[47m  \u001b[0m\u001b[40m  \u001b[0m'.repeat(15)
    const { homebridge, stream, messages } = await setup(t, [
      homebridgeLine(at(1), null, 'Homebridge is starting'), 'Setup Payload:', FAKE_SETUP_URI, qrRow, `    │ ${FAKE_PIN} │     `,
    ])
    stream.start()
    const masked = ['Homebridge is starting', 'Setup Payload:', 'X-HM://*************', '    │ ********** │     ']
    await waitFor(() => messages().length === 4)
    assert.deepEqual(messages(), masked)
    homebridge.append(`Setup Code: ${FAKE_PIN}`)
    await waitFor(() => messages().length === 5)
    homebridge.dropLogSockets()
    await waitFor(() => messages().includes('Log stream reconnected'), 8000)
    assert.deepEqual(messages(), [...masked, 'Setup Code: **********', 'Log stream lost (io server disconnect); reconnecting', 'Log stream reconnected'])
  })

  it('offers no compression, drops a socket that sends a huge message, and connects again', async (t) => {
    const { homebridge, stream, messages } = await setup(t, [homebridgeLine(at(1), null, 'start')])
    stream.start()
    await waitFor(() => messages().length === 1)
    assert.deepEqual(homebridge.offeredExtensions, [undefined])
    homebridge.append('y'.repeat(2 * 1024 * 1024))
    await waitFor(() => messages().some((text) => text.startsWith('yyy')))
    assert.ok(!messages().some((text) => text.startsWith('Log stream lost')), 'a very long line is cut, not refused')
    homebridge.append('x'.repeat(17 * 1024 * 1024))
    // So the replay after the reconnect does not hold the huge lines again.
    homebridge.log.length = 1
    await waitFor(() => messages().includes('Log stream reconnected'), 8000)
    assert.ok(messages().some((text) => text.startsWith('Log stream lost')))
    assert.ok(!messages().some((text) => text.startsWith('xxx')))
  })

  it('ends a replay that grows too large at once, without waiting for the log to go quiet', async (t) => {
    const endless = { ...TIMING, replayQuietMs: 60_000, replayMaxMs: 60_000 }
    const { homebridge, stream, states, store } = await setup(t, [homebridgeLine(at(1), null, 'start')], {}, endless)
    stream.start()
    await waitFor(() => states.includes('connected'))
    homebridge.append(...Array.from({ length: 510 }, () => 'x'.repeat(64 * 1024)))
    await waitFor(() => store.latestId() === 511)
  })

  it('says it reconnected even when the log is empty', async (t) => {
    const { homebridge, stream, states, messages } = await setup(t, [])
    stream.start()
    await waitFor(() => states.includes('connected'))
    homebridge.dropLogSockets()
    await waitFor(() => messages().includes('Log stream reconnected'), 8000)
  })

  it('logs in again when Homebridge forgets its tokens', async (t) => {
    const { homebridge, stream, messages } = await setup(t, [homebridgeLine(at(1), null, 'start')])
    stream.start()
    await waitFor(() => messages().length === 1)
    const logins = homebridge.logins
    homebridge.revokeTokens()
    homebridge.dropLogSockets()
    await waitFor(() => homebridge.logins > logins, 8000)
    homebridge.append(homebridgeLine(at(2), null, 'after'))
    await waitFor(() => messages().includes('after'), 8000)
  })

  it('names the likely setting when the log is refused twice in a row', async (t) => {
    const { homebridge, stream, states, errors } = await setup(t, [homebridgeLine(at(1), null, 'start')])
    homebridge.logsRestricted = true
    stream.start()
    await waitFor(() => states.includes('unauthorized'), 8000)
    assert.equal(states.filter((state) => state === 'unreachable').length, 1)
    assert.match(errors.at(-1) ?? '', /restrictLogsToAdmins/)
  })

  it('gives up on a socket that connects but never sends anything', async (t) => {
    const { homebridge, stream, states, errors } = await setup(t, [])
    homebridge.logsSilent = true
    stream.start()
    await waitFor(() => states.includes('unreachable'), 5000)
    assert.ok(!states.includes('connected'))
    assert.equal(errors[0], 'no log data')
  })

  it('warns once while the stream stays down, and keeps the failed state between tries', async (t) => {
    const homebridge = await new FakeHomebridge().start()
    const url = homebridge.url
    await homebridge.stop()
    const states: ConnectionState[] = []
    const logger = memoryLogger()
    const api = new HomebridgeApi({ baseUrl: url, username: 'example', password: 'test-password' })
    const stream = new LogStream({
      instance: 'example-1', api, logger, timing: { ...TIMING, retryBaseMs: 20 }, random: () => 0,
      recentLines: () => [], onLines: () => undefined, onState: (state) => states.push(state),
    })
    t.after(() => stream.stop())
    stream.start()
    await waitFor(() => logger.records.filter((record) => record.msg === 'log stream still unavailable').length >= 2)
    assert.equal(logger.records.filter((record) => record.msg === 'log stream unavailable').length, 1)
    assert.deepEqual([...new Set(states)], ['connecting', 'unreachable'])
    assert.equal(states.indexOf('connecting'), 0, 'only the first try reports connecting')
  })

  it('reports a wrong password as unauthorized', async (t) => {
    const homebridge = await new FakeHomebridge().start()
    const states: ConnectionState[] = []
    const api = new HomebridgeApi({ baseUrl: homebridge.url, username: 'example', password: 'wrong' })
    const stream = new LogStream({
      instance: 'example-1', api, logger: memoryLogger(), timing: TIMING, random: () => 0,
      recentLines: () => [], onLines: () => undefined, onState: (state) => states.push(state),
    })
    t.after(async () => {
      stream.stop()
      await homebridge.stop()
    })
    stream.start()
    await waitFor(() => states.includes('unauthorized'))
  })
})
