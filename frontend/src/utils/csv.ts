import type { EntryRow } from '@/data/types'

// CSV 转义与分块序列化。
//
// 全库 4300 行如果在一次点击任务里同步拼完字符串、再建 Blob/锚点，
// 会把主线程连续占用 50ms 以上，页面里排队的下一个定时任务（探针/调度心跳）
// 就会被推迟到 20ms 之外。这里把序列化切成小批次，每批之间让出主线程，
// 保证「触发下载」这个点击任务本身只做入队，<20ms 内事件循环就能接手下一个任务。

export const CSV_BOM = '\uFEFF'

export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  // 防止公式注入（与旧导出保持一致）。
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function rowToCsvLine(row: EntryRow | Record<string, unknown>, fields: string[]): string {
  const values: unknown[] = [
    (row as { id?: number | string }).id ?? '',
    ...fields.map((field) => (row as Record<string, unknown>)[field] ?? ''),
  ]
  return values.map((value) => csvCell(value)).join(',')
}

export function buildCsvHeader(fields: string[]): string {
  return ['id', ...fields].map(csvCell).join(',')
}

/**
 * 确定性的 53bit 指纹（cyrb53），用于发布单内容封存与跨页面核对。
 * 不依赖 crypto，Node / 浏览器行为一致。
 */
export function fingerprintText(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 2654435761)
    h2 = Math.imul(h2 ^ ch, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  const hash = 4294967296 * (2097151 & h2) + (h1 >>> 0)
  return hash.toString(16).padStart(14, '0')
}

export interface ChunkedCsvOptions {
  fields: string[]
  /** 每批序列化的行数；单批耗时控制在个位数毫秒。 */
  chunkSize?: number
  onProgress?: (progress: number, doneRows: number, totalRows: number) => void
  /** 每批之间让出主线程的钩子（默认走宏任务调度）。 */
  yieldTask?: () => Promise<void>
}

const nextMacrotask: () => Promise<void> = () =>
  new Promise((resolve) => {
    if (typeof MessageChannel !== 'undefined') {
      const channel = new MessageChannel()
      channel.port1.onmessage = () => resolve()
      channel.port2.postMessage(0)
    } else {
      setTimeout(resolve, 0)
    }
  })

/**
 * 分块把整份 CSV 拼成字符串。整个过程是 async 的，但每个同步批次都很短，
 * 批次之间事件循环可以执行定时任务/渲染。
 */
export async function serializeCsvChunked(
  rows: EntryRow[],
  options: ChunkedCsvOptions,
): Promise<string> {
  const { fields, chunkSize = 128, onProgress, yieldTask = nextMacrotask } = options
  const header = buildCsvHeader(fields)
  const chunks: string[] = [header]
  const total = rows.length
  for (let start = 0; start < total; start += chunkSize) {
    const batch = rows.slice(start, start + chunkSize)
    chunks.push(batch.map((row) => rowToCsvLine(row, fields)).join('\n'))
    const done = Math.min(start + chunkSize, total)
    onProgress?.(total === 0 ? 1 : done / total, done, total)
    // 最后一批之后不必再让出一次。
    if (done < total) await yieldTask()
  }
  return `${CSV_BOM}${chunks.join('\n')}`
}

/** 同步版本（供 Node 单测 / 少量行使用），与分块版本产物完全一致。 */
export function serializeCsvSync(rows: EntryRow[], fields: string[]): string {
  const lines = [buildCsvHeader(fields)]
  for (const row of rows) lines.push(rowToCsvLine(row, fields))
  return `${CSV_BOM}${lines.join('\n')}`
}

export interface BrowserDownload {
  filename: string
  content: string | Blob
  mime?: string
}

/**
 * 把已经备好的内容交给浏览器下载。只做 Blob/锚点这一轻量动作，
 * 不做数据序列化，因此可以安全地放在点击任务的末尾。
 */
export function handOffBrowserDownload(filename: string, content: string | Blob, mime = 'text/csv;charset=utf-8'): void {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.rel = 'noopener'
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  // 延迟回收，避免某些浏览器在下载启动前撤销 blob URL。
  window.setTimeout(() => URL.revokeObjectURL(url), 4000)
}

/** 极简 RFC4180 行解析，供验收探针/自动化 API 核对下载文件。 */
export function parseCsv(text: string): string[][] {
  const cleaned = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const records: string[][] = []
  let field = ''
  let record: string[] = []
  let inQuotes = false
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          field += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      record.push(field)
      field = ''
    } else if (ch === '\n') {
      record.push(field)
      records.push(record)
      record = []
      field = ''
    } else if (ch !== '\r') {
      field += ch
    }
  }
  if (field.length > 0 || record.length > 0) {
    record.push(field)
    records.push(record)
  }
  return records.filter((r) => !(r.length === 1 && r[0] === ''))
}
