/**
 * Copyright (c) 2026 tbaur
 *
 * Licensed under the Apache License, Version 2.0
 * See LICENSE file for full license text
 */

import type { LogLine } from '../../shared/types.ts'
import type { Logger } from '../logger.ts'
import type { LogStore, NewLogLine } from '../store/log-store.ts'

export interface PipelineOptions {
  store: LogStore
  logger: Logger
  onStored: (lines: LogLine[]) => void
  /** Called when writes start failing and when they work again. */
  onFailingChange?: (isFailing: boolean) => void
  flushMs?: number
  maxPending?: number
  now?: () => number
}

/** While the store keeps failing, its error is logged this often, with the lines lost since. */
const FAILURE_LOG_MS = 60_000
const MAX_PENDING_LINES = 20_000
const MAX_PENDING_CHARS = 8 * 1024 * 1024

/**
 * Collects new lines from every instance and writes them in one transaction
 * every `flushMs`. A burst such as a replay becomes a few writes, not hundreds.
 * A burst within one `flushMs` is limited in lines (`maxPending`) and in text:
 * lines past either limit are dropped and counted.
 * If `onStored` throws, the error is logged and the process keeps running.
 * The lines are already stored, so the store is not marked as failing.
 */
export class LogPipeline {
  private readonly options: PipelineOptions
  private readonly now: () => number
  private pending: NewLogLine[] = []
  private pendingChars = 0
  private timer: NodeJS.Timeout | null = null
  private dropped = 0
  private failure: { lost: number, loggedAt: number } | null = null

  constructor(options: PipelineOptions) {
    this.options = options
    this.now = options.now ?? Date.now
  }

  /** True while the last write to the store failed. */
  get isFailing(): boolean {
    return this.failure !== null
  }

  push(lines: readonly NewLogLine[]): void {
    const maxLines = this.options.maxPending ?? MAX_PENDING_LINES
    for (const line of lines) {
      if (this.pending.length >= maxLines || this.pendingChars + line.raw.length > MAX_PENDING_CHARS) {
        this.dropped += 1
      } else {
        this.pending.push(line)
        this.pendingChars += line.raw.length
      }
    }
    this.timer ??= setTimeout(() => this.flush(), this.options.flushMs ?? 100)
  }

  /** Write what is pending now. Safe to call at any time. */
  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.dropped > 0) {
      this.options.logger.warn('log lines dropped; more arrived at once than the pipeline holds', { dropped: this.dropped })
      this.dropped = 0
    }
    const batch = this.pending
    this.pending = []
    this.pendingChars = 0
    if (batch.length === 0) {
      return
    }
    let stored: LogLine[]
    try {
      stored = this.options.store.append(batch)
    } catch (error) {
      this.failed(error, batch.length)
      return
    }
    if (this.failure) {
      this.options.logger.info('log lines stored again', { lost: this.failure.lost })
      this.failure = null
      this.options.onFailingChange?.(false)
    }
    try {
      this.options.onStored(stored)
    } catch (error) {
      this.options.logger.error('could not publish stored log lines', { error, lines: stored.length })
    }
  }

  private failed(error: unknown, lines: number): void {
    const now = this.now()
    if (!this.failure) {
      this.failure = { lost: 0, loggedAt: -Infinity }
      this.options.onFailingChange?.(true)
    }
    this.failure.lost += lines
    if (now - this.failure.loggedAt >= FAILURE_LOG_MS) {
      this.options.logger.error('could not store log lines', { error, lost: this.failure.lost })
      this.failure.loggedAt = now
    }
  }
}
