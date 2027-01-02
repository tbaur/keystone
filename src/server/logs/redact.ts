/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 *
 * Homebridge prints its pairing codes in its log at every start. Anyone who
 * has one can add the bridge, and in insecure mode (-I) the HomeKit PIN alone
 * is enough to control accessories. So the codes are masked before a line is
 * compared, stored or shown.
 */
import { stripAnsiText } from './line-parser.ts'

/**
 * In turn: a HomeKit PIN (`031-45-154`), a PIN in another form in the box that
 * Homebridge draws around it, a Matter manual code
 * (`0000-000-0000`, or 11 or 21 digits after its label), and the payloads that
 * the HomeKit and Matter QR codes hold.
 */
const CODES = new RegExp([
  String.raw`(?<!\d)\d{3}-\d{2}-\d{3}(?!\d)`,
  String.raw`(?<=│ )\d[\d -]{6,}\d(?= │)`,
  String.raw`(?<!\d)\d{4}-\d{3}-\d{4}(?!\d)`,
  String.raw`(?<=Manual (?:Pairing )?Code: )\d{11,21}`,
  String.raw`(?<=X-HM:\/\/)[0-9A-Z]+`,
  String.raw`(?<=\bMT:)[0-9A-Z.-]{10,}`,
].join('|'), 'g')
/** One row of a QR code drawn with block characters. The smallest QR code is 21 wide. */
const QR_ROW = /^(?=.*[█▀▄])[█▀▄ ]{21,}$/
const QR_CELL = /[█▀▄ ]/g

/**
 * The line with every pairing code replaced by asterisks. Each mask is as long
 * as what it hides, so an offset into the line stays right.
 */
export function redactCodes(raw: string): string {
  const masked = raw.replace(CODES, (code) => '*'.repeat(code.length))
  return QR_ROW.test(stripAnsiText(masked)) ? masked.replace(QR_CELL, '*') : masked
}
