import type { EntryRow } from '@/data/types'
import { fingerprintText, parseCsv, serializeCsvSync } from '@/utils/csv'

/**
 * 碳库发布单领域模型与规则。
 *
 * 业务红线（来自验收场景）：
 * 1. 一张发布单 = 一套完整估算；快照在一次同步读取中完成，占用的行必须来自
 *    同一个版本，绝不能把更正前后的行拼进同一张单。
 * 2. 生成中途若有「更正」生效（更正序号超过快照基准序号），该单进入更正冲突，
 *    不交付、不可被年度汇总采用。
 * 3. 只有「已交付」且快照完整的发布单才能被年度汇总采用；生成中/冲突中的旧单
 *    不能作为本年度的新采用。
 * 4. 已足额交付并已采用的发布单，其发布编号与当时内容（冻结快照+指纹）永久保留；
 *    同号发布在更正前后交错时，靠 revision / deliveryId / 指纹区分。
 */

export const CARBON_KEY = 'carbon'
export const SUMMARY_KEY = 'summary'
export const CARBON_FIELDS = ['碳库类型', '碳密度', '估算方法', '登记编号', '负责人', '生效版本', '附注'] as const

export const RELEASE_NO_PREFIX = 'CB'
export const DEFAULT_YEAR = String(new Date().getFullYear())

export type ReleaseStatus = 'generating' | 'conflict' | 'delivered' | 'adopted'
export type ReleaseStage = 'queued' | 'collect' | 'encode' | 'check' | 'deliver' | 'done'

export type ReleaseTag = '生成中' | '更正冲突' | '本次可采用' | '已采用' | '历史发布'

export interface CorrectionChange {
  field: string
  rowKey: string
  rowId: number
  from: string
  to: string
}

export interface CorrectionEvent {
  id: string
  correctionNo: string
  seq: number
  note: string
  changes: CorrectionChange[]
  appliedAt: number
  /** 更正一旦登记即生效（本地数据层没有审批中状态）。 */
  status: 'effective'
}

export interface ReleaseSnapshot {
  /** 冻结的完整行集（深拷贝），历史发布重新下载时据此还原当时内容。 */
  rows: EntryRow[]
  rowCount: number
  firstKey: string
  lastKey: string
  lastId: number
  fingerprint: string
  /** 当时完整文件的字节数（UTF-8 BOM 后的字符长度近似由调用方补全）。 */
  csvLength: number
  capturedAt: number
  baseCorrectionSeq: number
}

export interface FileReceipt {
  id: string
  filename: string
  releaseId?: string
  releaseNo?: string
  revision?: number
  source: 'full-library' | 'release-snapshot'
  rowCount: number
  firstKey: string
  lastKey: string
  includesLastRow: boolean
  fingerprint: string
  bytes: number
  handedAt: number
  /** 浏览器下载是否已由锚点触发（真正文件接收以 Playwright/浏览器下载事件为准）。 */
  handedToBrowser: boolean
  note?: string
}

export interface CarbonRelease {
  id: string
  /** 发布编号：同一年度同一张发布单在更正前后可以同号，用 revision 区分。 */
  releaseNo: string
  /** 同发布编号的第几版（1 = 更正前首次交付）。 */
  revision: number
  year: string
  title: string
  estimator: string
  note?: string
  status: ReleaseStatus
  stage: ReleaseStage
  progress: number
  createdAt: number
  updatedAt: number
  startedAt?: number
  deliveredAt?: number
  conflictAt?: number
  conflictReason?: string
  correctionId?: string
  baseCorrectionSeq: number
  snapshot?: ReleaseSnapshot
  receiptId?: string
  adoptionId?: string
  adoptedAt?: number
  /** 被哪个更新的同号发布取代（仅作展示线索， adoption 记录本身不可变）。 */
  supersededById?: string
}

export interface SummaryAdoption {
  id: string
  year: string
  releaseId: string
  releaseNo: string
  revision: number
  fingerprint: string
  rowCount: number
  lastKey: string
  adoptedBy: string
  adoptedAt: number
  /** 本次采用对应的文件回执（若采用前已实际下载）。 */
  receiptId?: string
  note?: string
}

export interface ReleaseInput {
  releaseNo?: string
  year?: string
  estimator?: string
  title?: string
  note?: string
}

let idCounter = 0
export function uid(prefix: string): string {
  idCounter += 1
  const rand = Math.random().toString(36).slice(2, 8)
  return `${prefix}-${Date.now().toString(36)}-${idCounter}-${rand}`
}

/** 发布编号：CB-2026-001（年份 + 年度序号）。 */
export function allocateReleaseNo(year: string, existing: CarbonRelease[]): string {
  const prefix = `${RELEASE_NO_PREFIX}-${year}-`
  let maxSeq = 0
  for (const release of existing) {
    if (!release.releaseNo.startsWith(prefix)) continue
    const tail = release.releaseNo.slice(prefix.length)
    const seq = Number.parseInt(tail, 10)
    if (Number.isFinite(seq)) maxSeq = Math.max(maxSeq, seq)
  }
  return `${prefix}${String(maxSeq + 1).padStart(3, '0')}`
}

/** 同一发布编号下的下一修订号。 */
export function nextRevision(existing: CarbonRelease[], releaseNo: string): number {
  return existing.filter((r) => r.releaseNo === releaseNo).reduce((max, r) => Math.max(max, r.revision), 0) + 1
}

/**
 * 原子快照：对当前碳库行做一次同步深拷贝并计算指纹。
 * 一次读取、一份内容，不存在跨版本拼行。
 */
export function createSnapshot(rows: EntryRow[], baseCorrectionSeq: number, now = Date.now()): ReleaseSnapshot {
  const frozen = JSON.parse(JSON.stringify(rows)) as EntryRow[]
  // 指纹口径与实际下载文件一致（业务字段 + 当前状态列）。
  const csv = serializeCsvSync(frozen, [...CARBON_FIELDS, 'status'])
  const keys = frozen.map((row) => String(row['登记编号'] ?? ''))
  const lastRow = frozen[frozen.length - 1]
  return {
    rows: frozen,
    rowCount: frozen.length,
    firstKey: keys[0] ?? '',
    lastKey: keys[keys.length - 1] ?? '',
    lastId: Number(lastRow?.id ?? 0),
    fingerprint: fingerprintText(csv),
    csvLength: csv.length,
    capturedAt: now,
    baseCorrectionSeq,
  }
}

export interface AdoptionGateResult {
  ok: boolean
  reason?: string
}

/** 年度汇总采用闸门：只有完整交付、且快照基准不落后于已生效更正的发布可采用。 */
export function adoptionGate(
  release: CarbonRelease,
  corrections: CorrectionEvent[],
): AdoptionGateResult {
  if (release.status === 'generating') {
    return { ok: false, reason: `发布单 ${release.releaseNo} 仍在生成中，不能作为本年度的新采用` }
  }
  if (release.status === 'conflict') {
    return { ok: false, reason: `发布单 ${release.releaseNo} 生成途中遭遇更正冲突且未交付，不能采用` }
  }
  if (release.status !== 'delivered' && release.status !== 'adopted') {
    return { ok: false, reason: `发布单 ${release.releaseNo} 当前状态为「${release.status}」，尚未足额交付` }
  }
  const snapshot = release.snapshot
  if (!snapshot || snapshot.rowCount === 0 || snapshot.rows.length !== snapshot.rowCount) {
    return { ok: false, reason: `发布单 ${release.releaseNo} 缺少一套完整估算，不能采用` }
  }
  const currentSeq = corrections.reduce((max, c) => Math.max(max, c.seq), 0)
  if (currentSeq > release.baseCorrectionSeq && release.status === 'delivered') {
    // 更正已生效而该单基于更正前快照：它是旧版本，不能充当本年度新采用。
    return {
      ok: false,
      reason: `更正已生效（第 ${currentSeq} 次），发布单 ${release.releaseNo} 基于更正前版本（第 ${release.baseCorrectionSeq} 次），请采用更正后重新交付的发布`,
    }
  }
  if (release.status === 'adopted' && release.adoptionId) {
    return { ok: false, reason: `发布单 ${release.releaseNo} 修订 ${release.revision} 已被年度汇总采用，原采用记录保留` }
  }
  return { ok: true }
}

/**
 * 审核员视角的辨认标签。
 * 历史发布 = 已采用、且同编号同年度存在更晚的发布（更正前后交错）；
 * 本次可采用 = 已交付、闸门通过、尚未采用。
 */
export function releaseTag(
  release: CarbonRelease,
  allReleases: CarbonRelease[],
  corrections: CorrectionEvent[],
): ReleaseTag {
  if (release.status === 'generating') return '生成中'
  if (release.status === 'conflict') return '更正冲突'
  const hasLaterSameNumber = allReleases.some(
    (other) =>
      other.id !== release.id &&
      other.releaseNo === release.releaseNo &&
      other.year === release.year &&
      other.createdAt > release.createdAt &&
      (other.status === 'delivered' || other.status === 'adopted'),
  )
  if (release.status === 'adopted' || release.adoptionId) {
    return hasLaterSameNumber ? '历史发布' : '已采用'
  }
  const gate = adoptionGate(release, corrections)
  if (!gate.ok) return '更正冲突'
  if (hasLaterSameNumber) return '历史发布'
  return '本次可采用'
}

/** 该发布是否属于审定人可再次打开的历史档案（已采用过或已被同号新版取代）。 */
export function isHistoricalArchive(release: CarbonRelease, allReleases: CarbonRelease[]): boolean {
  if (release.status === 'adopted' || release.adoptionId) return true
  return allReleases.some(
    (other) =>
      other.id !== release.id &&
      other.releaseNo === release.releaseNo &&
      other.year === release.year &&
      other.createdAt > release.createdAt &&
      (other.status === 'delivered' || other.status === 'adopted'),
  )
}

/** 构造一次更正：默认更正第 4300 条（末条）碳库的碳密度，保证批量下载可核对。 */
export function buildCorrection(
  rows: EntryRow[],
  existing: CorrectionEvent[],
  input: { targetKey?: string; field?: string; to?: string; note?: string } = {},
  now = Date.now(),
): { correction: CorrectionEvent; nextRows: EntryRow[]; target: EntryRow | undefined } {
  const seq = existing.reduce((max, c) => Math.max(max, c.seq), 0) + 1
  const field = input.field?.trim() || '碳密度'
  const targetKey = input.targetKey?.trim() || 'CARB-4300'
  let target = rows.find((row) => String(row['登记编号'] ?? '') === targetKey)
  if (!target) {
    // 兜底：按最大 id 的末条，保证「第 4300 条」场景在不同播种编号下也能命中。
    target = [...rows].sort((a, b) => Number(b.id) - Number(a.id))[0]
  }
  const to = input.to?.trim() || (field === '碳密度' ? '999.99' : '更正后取值')
  const from = target ? String(target[field] ?? '') : ''
  const changes: CorrectionChange[] = target
    ? [{ field, rowKey: String(target['登记编号'] ?? target.id), rowId: Number(target.id), from, to }]
    : []
  const correction: CorrectionEvent = {
    id: uid('COR'),
    correctionNo: `COR-${new Date(now).getFullYear()}-${String(seq).padStart(3, '0')}`,
    seq,
    note: input.note?.trim() || `更正${field}：${changes[0]?.rowKey ?? ''} 由 ${from} 改为 ${to}`,
    changes,
    appliedAt: now,
    status: 'effective',
  }
  const nextRows = rows.map((row) => {
    if (!target || Number(row.id) !== Number(target.id)) return row
    return {
      ...row,
      [field]: to,
      生效版本: `更正v${seq}`,
      附注: `${String(row['附注'] ?? '')}｜${correction.correctionNo}生效`.slice(0, 120),
    }
  })
  return { correction, nextRows, target }
}

/** 校验一份实际下载得到的 CSV 文本是否与快照的行数/末条编号一致。 */
export function verifyCsvAgainstSnapshot(csvText: string, snapshot: ReleaseSnapshot): {
  ok: boolean
  rowCount: number
  lastKey: string
  fingerprint: string
  problems: string[]
} {
  const records = parseCsv(csvText)
  const header = records[0] ?? []
  const data = records.slice(1)
  const keyIndex = header.indexOf('登记编号')
  const lastRecord = data[data.length - 1] ?? []
  const lastKey = keyIndex >= 0 ? lastRecord[keyIndex] ?? '' : ''
  const fingerprint = fingerprintText(csvText)
  const problems: string[] = []
  if (data.length !== snapshot.rowCount) problems.push(`行数 ${data.length} 与封存 ${snapshot.rowCount} 不一致`)
  if (lastKey !== snapshot.lastKey) problems.push(`末条编号 ${lastKey} 与封存 ${snapshot.lastKey} 不一致`)
  return { ok: problems.length === 0, rowCount: data.length, lastKey, fingerprint, problems }
}

export function countCsvDataRows(csvText: string): number {
  return Math.max(0, parseCsv(csvText).length - 1)
}
