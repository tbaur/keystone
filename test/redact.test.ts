/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { redactCodes } from '../src/server/logs/redact.ts'
import { FAKE_PIN, FAKE_SETUP_URI } from './helpers/fake-homebridge.ts'

describe('redactCodes', () => {
  it('masks every pairing code that Homebridge logs, and keeps the length of the line', () => {
    const cases: Array<[line: string, masked: string]> = [
      [`\u001b[30;47m    │ ${FAKE_PIN} │     \u001b[39;49m`, '\u001b[30;47m    │ ********** │     \u001b[39;49m'],
      [`Please add [Camera] manually in Home app. Setup Code: ${FAKE_PIN}`, 'Please add [Camera] manually in Home app. Setup Code: **********'],
      [`{"pin":"${FAKE_PIN}"}`, '{"pin":"**********"}'],
      ['    │ 00000000 │     ', '    │ ******** │     '],
      [FAKE_SETUP_URI, 'X-HM://*************'],
      ['Manual Pairing Code: 0000-000-0000', 'Manual Pairing Code: *************'],
      ['   Manual Code: 00000000000', '   Manual Code: ***********'],
      ['   QR Code: MT:00000-0000.0000000000', '   QR Code: MT:*********************'],
    ]
    for (const [line, masked] of cases) {
      assert.equal(redactCodes(line), masked)
      assert.equal(masked.length, line.length)
    }
  })

  it('masks a QR code drawn with block characters, blanks included, and keeps its colours', () => {
    assert.equal(redactCodes('\u001b[37m█ ▄▄▄▄▄ █▀ █▀▀█ ▄▄▄▄▄ █\u001b[39m'), `\u001b[37m${'*'.repeat(23)}\u001b[39m`)
    assert.equal(redactCodes('▄'.repeat(23)), '*'.repeat(23))
  })

  it('leaves ordinary lines alone', () => {
    const lines = [
      '[10/20/2026, 8:05:09 PM] [Example] value 123-456, took 031 ms',
      '[2026-10-20 20:05:09] id 00000000-0000-0000-0000-000000000001',
      'serial 1031-45-1540 and 11 digits 00000000000',
      'progress ████████▄ 90% of the download is done',
      '                         ',
      'FORMAT:ABCDEFGHIJKLMNOP',
    ]
    for (const line of lines) {
      assert.equal(redactCodes(line), line)
    }
  })
})
