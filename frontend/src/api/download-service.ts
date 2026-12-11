import type { EntryRow } from '@/data/types'
import { handOffBrowserDownload, fingerprintText, serializeCsvChunked } from '@/utils/csv'
import { scheduler } from '@/data/scheduler'

/**
 * 全库 CSV 下载任务：点击处理函数只负责「入队」，序列化在分块任务片中完成，
 * 因此点击到下一个定时任务之间不会被 4300 行的同步拼接阻塞（目标 ≤20ms）。
 */

export interface CsvDownloadRequest {
  filename: string
  rows: EntryRow[]
  fields: string[]
  chunkSize?: number
  /** 点击触发时间戳（performance.now 时间基），用于性能核对。 */
  triggeredAt?: number
  onProgress?: (progress: number, done: number, total: number) => void
}

export interface CsvDownloadResult {
  filename: string
  content: string
  rowCount: number
  firstKey: string
  lastKey: string
  fingerprint: string
  bytes: number
  triggeredAt: number
  handedAt: number
  /** 从触发到锚点点击交付浏览器的总耗时（含分块序列化）。 */
  totalMs: number
  /** 点击关键路径上的同步耗时（入队即返回，应远小于 20ms）。 */
  triggerDispatchMs: number
}

export interface CsvDownloadJob {
  id: string
  filename: string
  state: 'building' | 'handed' | 'error'
  progress: number
  done: Promise<CsvDownloadResult>
  error?: string
}

interface JobRecord extends CsvDownloadJob {
  resolve: (result: CsvDownloadResult) => void
  reject: (error: Error) => void
}

let jobSeq = 0
// 任务登记表为普通 Map：任务对象携带 Promise，不需要 Vue 深响应式。
const jobRegistry = new Map<string, JobRecord>()
export const lastDownload: { jobId: string | null; result: CsvDownloadResult | null } = {
  jobId: null,
  result: null,
}

export function getDownloadJob(id: string): CsvDownloadJob | undefined {
  return jobRegistry.get(id)
}

function byteLength(text: string): number {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length
  return Buffer.byteLength(text, 'utf8')
}

/**
 * 触发一次分块 CSV 下载。同步返回 job（点击处理器应立即结束）。
 * 真正的序列化在第一个宏任务片之后开始。
 */
export function startCsvDownload(request: CsvDownloadRequest): CsvDownloadJob {
  const dispatchStart = typeof performance !== 'undefined' ? performance.now() : Date.now()
  const id = `dl-${Date.now().toString(36)}-${(jobSeq += 1)}`
  let resolve!: (result: CsvDownloadResult) => void
  let reject!: (error: Error) => void
  const done = new Promise<CsvDownloadResult>((res, rej) => {
    resolve = res
    reject = rej
  })
  const record: JobRecord = {
    id,
    filename: request.filename,
    state: 'building',
    progress: 0,
    done,
    resolve,
    reject,
  }
  jobRegistry.set(id, record)

  const triggerDispatchMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - dispatchStart
  const triggeredAt = request.triggeredAt ?? (typeof performance !== 'undefined' ? performance.now() : Date.now())

  // 先让出一个宏任务：确保点击事件任务本身快速结束，页面定时任务可接起。
  void scheduler
    .yieldToEventLoop()
    .then(async () => {
      try {
        const content = await serializeCsvChunked(request.rows, {
          fields: request.fields,
          chunkSize: request.chunkSize ?? 64,
          onProgress: (progress, doneRows, total) => {
            record.progress = progress
            request.onProgress?.(progress, doneRows, total)
          },
        })
        const fingerprint = fingerprintText(content)
        handOffBrowserDownload(request.filename, content)
        const handedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
        const dataRows = request.rows.length
        const firstKey = String(request.rows[0]?.['登记编号'] ?? request.rows[0]?.id ?? '')
        const lastRow = request.rows[dataRows - 1]
        const lastKey = String(lastRow?.['登记编号'] ?? lastRow?.id ?? '')
        const result: CsvDownloadResult = {
          filename: request.filename,
          content,
          rowCount: dataRows,
          firstKey,
          lastKey,
          fingerprint,
          bytes: byteLength(content),
          triggeredAt,
          handedAt,
          totalMs: handedAt - triggeredAt,
          triggerDispatchMs,
        }
        record.state = 'handed'
        record.progress = 1
        lastDownload.jobId = id
        lastDownload.result = result
        record.resolve(result)
      } catch (error) {
        record.state = 'error'
        record.error = error instanceof Error ? error.message : '下载生成失败'
        record.reject(error instanceof Error ? error : new Error(record.error))
      }
    })

  return record
}
