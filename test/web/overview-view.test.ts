/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { InstanceSnapshot, NodeJsSummary, Overview, PluginSummary } from '../../src/shared/types.ts'
import { CORE_PLUGIN, type Filters } from '../../src/web/filters.ts'
import { renderInstances } from '../../src/web/overview-view.ts'
import { FakeBrowser, FakeElement } from './fake-dom.ts'

const NOW = 10 * 60_000

function snapshot(overrides: Partial<InstanceSnapshot> = {}): InstanceSnapshot {
  return {
    name: 'example-1', uiUrl: 'https://example-1.example.com',
    api: { state: 'connected', since: 0, error: null }, logs: { state: 'connected', since: 0, error: null },
    homebridge: { status: 'ok', bridgeName: 'Example Bridge', version: '1.11.0', latestVersion: null, updateAvailable: false },
    nodeJs: { version: '24.1.0', latestVersion: '24.1.0', updateAvailable: false, unsupported: false },
    childBridges: [], plugins: [], pluginsError: null, accessories: null, accessoriesError: null, host: null, updatedAt: 0,
    ...overrides,
  }
}

function nodeJs(overrides: Partial<NodeJsSummary>): NodeJsSummary {
  return { version: '24.1.0', latestVersion: '24.1.0', updateAvailable: false, unsupported: false, ...overrides }
}

function plugin(name: string, displayName: string, version: string): PluginSummary {
  return { name, displayName, version, latestVersion: version, updateAvailable: false, disabled: false }
}

const UI = plugin('homebridge-config-ui-x', 'Homebridge UI', '5.29.0')

/** Each row under Platform, as its name and its version. */
function platformRows(card: FakeElement): string[][] {
  return (card.findAll('platform')[0]?.children ?? []).map((row) => row.children.map((cell) => cell.textContent))
}

function overview(instance: InstanceSnapshot, logCounts: Overview['logCounts'] = []): Overview {
  return { instances: [instance], logCounts, store: 'ok' }
}

function render(container: FakeElement, value: Overview, focused: Array<Partial<Filters>> = []): FakeElement {
  // renderInstances only uses the parts of an element that the fake has.
  renderInstances(container as unknown as HTMLElement, value, { focus: (filters) => focused.push(filters), colourOf: () => 0 }, NOW)
  const card = container.children[0]
  assert.ok(card)
  return card
}

describe('instance cards', () => {
  new FakeBrowser()

  it('keeps a card that shows the same thing, and redraws it when that changes', () => {
    const container = new FakeElement('div')
    const first = render(container, overview(snapshot({ name: 'example-cache' })))
    assert.equal(render(container, overview(snapshot({ name: 'example-cache' }))), first)
    const down = snapshot({ name: 'example-cache', logs: { state: 'unreachable', since: NOW - 5 * 60_000, error: 'no log data' } })
    assert.notEqual(render(container, overview(down)), first)
  })

  it('says how long the log stream has been down', () => {
    const down = snapshot({ name: 'example-down', logs: { state: 'unreachable', since: NOW - 5 * 60_000, error: 'no log data' } })
    const notice = render(new FakeElement('div'), overview(down)).findAll('notice')[0]
    assert.equal(notice?.textContent, 'Log stream: no log data (5 min ago); retrying')
  })

  it('lists Homebridge, Homebridge UI and Node.js under Platform, and the other plugins under Plugins', () => {
    const plugins = [UI, plugin('homebridge-example', 'Example', '2.0.0')]
    const card = render(new FakeElement('div'), overview(snapshot({ name: 'example-platform', plugins, accessories: { total: 118, lowBattery: [] } })))
    assert.deepEqual(platformRows(card), [['Homebridge', '1.11.0'], ['Homebridge UI', '5.29.0'], ['Node.js', '24.1.0']])
    const list = card.findAll('plugins')[0]
    assert.ok(list?.parent)
    assert.deepEqual(list.children.map((row) => row.children[0]?.textContent), ['Example'])
    assert.equal(list.parent.children[0]?.nodes[0]?.textContent, 'Plugins', 'no child bridge runs a plugin, so the list is not "Other plugins"')
    assert.equal(card.findAll('card-sub')[0]?.textContent, '118 accessories')
  })

  it('shows no Plugins section when Homebridge UI is the only plugin outside the child bridges', () => {
    const card = render(new FakeElement('div'), overview(snapshot({ name: 'example-ui-only', plugins: [UI] })))
    assert.equal(card.findAll('plugins').length, 0)
    assert.deepEqual(platformRows(card)[1], ['Homebridge UI', '5.29.0'])
  })

  it('marks a Node.js update in the version column, with the version to update to', () => {
    const card = render(new FakeElement('div'), overview(snapshot({ name: 'example-node-update', nodeJs: nodeJs({ latestVersion: '24.2.0', updateAvailable: true }) })))
    const updates = card.findAll('update')
    assert.deepEqual(updates.map((update) => update.textContent), ['24.1.0 → 24.2.0'])
    assert.equal(updates[0]?.getAttribute('title'), 'Update available')
  })

  it('leaves Node.js out until Homebridge UI has reported it', () => {
    const card = render(new FakeElement('div'), overview(snapshot({ name: 'example-node-unknown', nodeJs: null })))
    assert.deepEqual(platformRows(card), [['Homebridge', '1.11.0']])
  })

  it('leaves Platform out while no version is known', () => {
    const homebridge = { status: 'ok' as const, bridgeName: null, version: null, latestVersion: null, updateAvailable: false }
    const card = render(new FakeElement('div'), overview(snapshot({ name: 'example-no-versions', homebridge, nodeJs: null })))
    assert.equal(card.findAll('platform').length, 0)
  })

  it('warns under Investigate when Homebridge UI does not support the Node.js version', () => {
    const card = render(new FakeElement('div'), overview(snapshot({ name: 'example-node-old', nodeJs: nodeJs({ version: '18.20.4', latestVersion: '18.20.4', unsupported: true }) })))
    const warning = card.findAll('attention')[0]?.children[0]
    assert.equal(warning?.textContent, 'Node.js 18 is not supported')
    assert.ok(warning.classList.contains('warn'))
    const supported = render(new FakeElement('div'), overview(snapshot({ name: 'example-node-current' })))
    assert.equal(supported.findAll('attention').length, 0)
  })

  it('narrows the log to Homebridge itself from its error count', () => {
    const focused: Array<Partial<Filters>> = []
    const counts: Overview['logCounts'] = [{ instance: 'example-core', plugin: null, level: 'error', count: 3 }]
    const card = render(new FakeElement('div'), overview(snapshot({ name: 'example-core' }), counts), focused)
    const link = card.findAll('link').find((button) => button.textContent === 'Homebridge · 3')
    assert.ok(link)
    link.click()
    assert.deepEqual(focused, [{ instances: ['example-core'], level: 'error', plugin: CORE_PLUGIN }])
  })
})
