import { reactive } from 'vue'

import { listRows, saveRows } from '@/data/local-store'
import { startCsvDownload, type CsvDownloadJob, type CsvDownloadResult } from '@/api/download-service'
import { scheduler } from '@/data/scheduler'
import type { EntryRow } from '@/data/types'
import {
  adoptionGate,
  allocateReleaseNo,
  buildCorrection,
  createSnapshot,
  nextRevision,
  uid,
  CARBON_KEY,
  CARBON_FIELDS,
  DEFAULT_YEAR,
  type CarbonRelease,
  type CorrectionEvent,
  type FileReceipt,
  type ReleaseInput,
  type ReleaseSnapshot,
  type ReleaseStage,
  type SummaryAdoption,
} from '@/domain/carbon-release'

/**
 * 碳库发布单 / 更正 / 冻结快照 / 文件回执 / 年度采用 的本地持久化仓储。
 * 数据保存在 localStorage，刷新或跨页面（/carbon ↔ /summary）后状态仍在；
 * 发布单的完整行快照单独存键，发布列表本身保持轻量。
 */

const RELEASES_KEY = 'eco-monitor:carbon-releases:v1'
const SNAPSHOTS_KEY = 'eco-monitor:carbon-snapshots:v1'
const ADOPTIONS_KEY = 'eco-monitor:carbon-adoptions:v1'
const CORRECTIONS_KEY = 'eco-monitor:carbon-corrections:v1'
const RECEIPTS_KEY = 'eco-monitor:carbon-receipts:v1'
const MAX_RECEIPTS = 60

export interface ActionOutcome {
  ok: boolean
  message: string
}

interface PersistedSnapshotMeta extends Omit<ReleaseSnapshot, 'rows'> {
  hasRows?: boolean
}

const state = reactive({
  loaded: false,
  releases: [] as CarbonRelease[],
  adoptions: [] as SummaryAdoption[],
  corrections: [] as CorrectionEvent[],
  receipts: [] as FileReceipt[],
  busy: {} as Record<string, boolean>,
  storageError: '',
  lastActionMessage: '',
})

// 完整冻结快照不放进 Vue 深响应式，避免 4300 行被代理拖慢；下载时取原始数组。
const snapshotStore = new Map<string, ReleaseSnapshot>()

function storageAvailable(): boolean {
  return typeof window !== 'undefined' && !!window.localStorage
}

function readJson<T>(key: string, fallback: T): T {
  if (!storageAvailable()) return fallback
  try {
    const raw = window.localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown): boolean {
  if (!storageAvailable()) return false
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch (error) {
    state.storageError = error instanceof Error ? error.message : '本地存储写入失败'
    console.warn('[carbon-release-store] persist failed', key, error)
    return false
  }
}

function stripSnapshot(snapshot: ReleaseSnapshot | undefined): PersistedSnapshotMeta | undefined {
  if (!snapshot) return undefined
  const { rows: _rows, ...meta } = snapshot
  return { ...meta, hasRows: true }
}

function persistReleases(): void {
  const payload = state.releases.map((release) => ({ ...release, snapshot: stripSnapshot(release.snapshot) }))
  writeJson(RELEASES_KEY, payload)
}

function persistSnapshots(): void {
  const payload: Record<string, ReleaseSnapshot> = {}
  snapshotStore.forEach((snapshot, id) => {
    payload[id] = snapshot
  })
  writeJson(SNAPSHOTS_KEY, payload)
}

function persistAdoptions(): void {
  writeJson(ADOPTIONS_KEY, state.adoptions)
}

function persistCorrections(): void {
  writeJson(CORRECTIONS_KEY, state.corrections)
}

function persistReceipts(): void {
  writeJson(RECEIPTS_KEY, state.receipts)
}

let loaded = false
export function ensureCarbonReleaseLoaded(): void {
  if (loaded) return
  loaded = true
  state.loaded = true

  const releases = readJson<CarbonRelease[]>(RELEASES_KEY, [])
  const snapshotMap = readJson<Record<string, ReleaseSnapshot>>(SNAPSHOTS_KEY, {})
  for (const [id, snapshot] of Object.entries(snapshotMap)) {
    if (snapshot && Array.isArray(snapshot.rows)) snapshotStore.set(id, snapshot)
  }
  state.releases = releases
  for (const release of state.releases) {
    const full = snapshotStore.get(release.id)
    if (full) {
      release.snapshot = { ...full }
    } else if (release.snapshot) {
      // 只有元数据：保留展示字段，下载时会提示快照缺失。
      release.snapshot = release.snapshot as ReleaseSnapshot
    }
    // 刷新后不可能还有「正在生成」的内存流水线，统一落到冲突/中断可辨认状态。
    if (release.status === 'generating') {
      release.status = 'conflict'
      release.stage = 'check'
      release.conflictAt = release.updatedAt
      release.conflictReason = '页面刷新导致生成流水线中断，该发布单未交付，请按当前版本重新生成'
    }
  }
  state.adoptions = readJson<SummaryAdoption[]>(ADOPTIONS_KEY, [])
  state.corrections = readJson<CorrectionEvent[]>(CORRECTIONS_KEY, [])
  state.receipts = readJson<FileReceipt[]>(RECEIPTS_KEY, [])
}

export function carbonReleaseState() {
  ensureCarbonReleaseLoaded()
  return state
}

export function getRelease(id: string): CarbonRelease | undefined {
  ensureCarbonReleaseLoaded()
  return state.releases.find((release) => release.id === id)
}

export function currentCorrectionSeq(): number {
  ensureCarbonReleaseLoaded()
  return state.corrections.reduce((max, correction) => Math.max(max, correction.seq), 0)
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 生成流水线的阶段节奏。界面场景保留百毫秒级停顿，让「生成到一半遇更正冲突」
 * 可被肉眼/脚本观察；单元测试可通过 setGenerationPacing 归零以避免负载敏感。
 */
export const generationPacing = { initialMs: 220, stepMs: 90, finalMs: 120 }

export function setGenerationPacing(pacing: Partial<typeof generationPacing>): void {
  Object.assign(generationPacing, pacing)
}

/**
 * 提交一张碳库发布单。记录立即以「生成中」入列，流水线在后台分阶段执行；
 * 调用方（点击处理器）同步拿到回执，不被 4300 行处理阻塞。
 */
export function submitRelease(input: ReleaseInput = {}): ActionOutcome & { releaseId?: string } {
  ensureCarbonReleaseLoaded()
  const year = input.year?.trim() || DEFAULT_YEAR
  const releaseNo = input.releaseNo?.trim() || allocateReleaseNo(year, state.releases)
  const revision = nextRevision(state.releases, releaseNo)
  const now = Date.now()
  const release: CarbonRelease = {
    id: uid('REL'),
    releaseNo,
    revision,
    year,
    title: input.title?.trim() || `${releaseNo} 碳库完整估算发布单`,
    estimator: input.estimator?.trim() || '估算员甲',
    note: input.note?.trim() || '',
    status: 'generating',
    stage: 'queued',
    progress: 0.02,
    createdAt: now,
    updatedAt: now,
    startedAt: now,
    baseCorrectionSeq: currentCorrectionSeq(),
  }
  state.releases.unshift(release)
  persistReleases()
  void runGeneration(release.id)
  state.lastActionMessage = `发布单 ${releaseNo} 第 ${revision} 版已提交`
  return {
    ok: true,
    message: `碳库发布单 ${releaseNo}（第 ${revision} 版）已提交，正在生成一套完整估算`,
    releaseId: release.id,
  }
}

/** 更正冲突后，按已生效更正重新生成同号发布（编号不变，修订号递增）。 */
export function reissueRelease(conflictId: string): ActionOutcome & { releaseId?: string } {
  ensureCarbonReleaseLoaded()
  const source = getRelease(conflictId)
  if (!source) return { ok: false, message: '找不到需要重新生成的发布单' }
  return submitRelease({
    releaseNo: source.releaseNo,
    year: source.year,
    estimator: source.estimator,
    title: `${source.releaseNo} 更正后完整估算发布单`,
    note: `依据更正冲突 ${source.conflictReason ?? ''} 重新生成`,
  })
}

async function runGeneration(id: string): Promise<void> {
  const release = getRelease(id)
  if (!release) return
  state.busy[id] = true
  try {
    // 先让「生成中」界面绘制出来，并留出「生成到一半」的可干预窗口。
    await wait(generationPacing.initialMs)
    if (getRelease(id)?.status !== 'generating') return

    release.stage = 'collect'
    release.progress = 0.22
    release.updatedAt = Date.now()
    persistReleases()
    await scheduler.yieldToEventLoop()

    // 一次同步读取 + 深拷贝 = 一套一致快照；占用的 4300 行不跨版本拼混。
    const rows = listRows(CARBON_KEY)
    const snapshot = createSnapshot(rows, release.baseCorrectionSeq)
    snapshotStore.set(id, snapshot)
    release.snapshot = { ...snapshot }
    release.progress = 0.55
    release.stage = 'encode'
    release.updatedAt = Date.now()
    persistReleases()
    persistSnapshots()

    // 编制阶段：分块推进进度，期间更正可能生效（场景要求的「生成到一半」）。
    for (const progress of [0.62, 0.72, 0.82]) {
      await wait(generationPacing.stepMs)
      const current = getRelease(id)
      if (!current || current.status !== 'generating') return
      current.progress = progress
      current.updatedAt = Date.now()
      persistReleases()
    }

    // 更正冲突闸门：运行期间任意时刻有更正生效（序号超过开单基准），
    // 都判为冲突中断。中点与交付前各校验一次，覆盖「生成到一半」与收尾窗口。
    const abortOnCorrection = (stage: ReleaseStage): boolean => {
      const latestSeq = currentCorrectionSeq()
      if (latestSeq <= release.baseCorrectionSeq) return false
      const correction = state.corrections.find((c) => c.seq === latestSeq)
      release.status = 'conflict'
      release.stage = stage
      release.progress = 0.95
      release.conflictAt = Date.now()
      release.correctionId = correction?.id
      release.conflictReason = `发布单生成到一半遇到更正冲突：更正 ${correction?.correctionNo ?? `第${latestSeq}次`} 已生效（开单基准第 ${release.baseCorrectionSeq} 次 → 当前第 ${latestSeq} 次）。为保证一张发布单只含同一个版本的一套完整估算、不混用两次版本，本次生成中断且未交付，不能作为本年度的新采用`
      release.updatedAt = Date.now()
      // 冲突单不保留可用快照（避免被当作完整交付物）。
      snapshotStore.delete(id)
      release.snapshot = undefined
      persistReleases()
      persistSnapshots()
      state.lastActionMessage = `发布单 ${release.releaseNo} 遭遇更正冲突，已中断`
      return true
    }

    release.stage = 'check'
    release.progress = 0.92
    release.updatedAt = Date.now()
    persistReleases()
    await scheduler.yieldToEventLoop()
    if (abortOnCorrection('check')) return

    // 交付前的最后一个等待窗口后再校验一次，避免更正恰好在中点之后、交付之前生效。
    await wait(generationPacing.finalMs)
    if (getRelease(id)?.status !== 'generating') return
    if (abortOnCorrection('deliver')) return

    // 交付：完整快照就绪。真正的文件接收发生在点击下载、浏览器落地文件时。
    release.status = 'delivered'
    release.stage = 'done'
    release.progress = 1
    release.deliveredAt = Date.now()
    release.updatedAt = release.deliveredAt
    release.conflictReason = undefined
    persistReleases()
    state.lastActionMessage = `发布单 ${release.releaseNo} 第 ${release.revision} 版已足额交付（${snapshot.rowCount} 条）`
  } catch (error) {
    const current = getRelease(id)
    if (current && current.status === 'generating') {
      current.status = 'conflict'
      current.stage = 'check'
      current.conflictAt = Date.now()
      current.conflictReason = error instanceof Error ? error.message : '生成失败'
      current.updatedAt = Date.now()
      persistReleases()
    }
  } finally {
    state.busy[id] = false
  }
}

/** 发起一次更正并立即生效：改写碳库当前行 + 追加更正事件。 */
export function applyCarbonCorrection(input: {
  targetKey?: string
  field?: string
  to?: string
  note?: string
} = {}): ActionOutcome & { correction?: CorrectionEvent; affectedRowKey?: string } {
  ensureCarbonReleaseLoaded()
  const rows = listRows(CARBON_KEY)
  const { correction, nextRows } = buildCorrection(rows, state.corrections, input)
  saveRows(CARBON_KEY, nextRows)
  state.corrections.push(correction)
  persistCorrections()
  state.lastActionMessage = `更正 ${correction.correctionNo} 已生效`
  return {
    ok: true,
    message: `更正 ${correction.correctionNo} 已生效：${correction.note}`,
    correction,
    affectedRowKey: correction.changes[0]?.rowKey,
  }
}

/** 年度汇总采用一张已交付的发布版本；不改动任何 summary 登记行的状态。 */
export function adoptRelease(
  releaseId: string,
  options: { year?: string; adoptedBy?: string; receiptId?: string } = {},
): ActionOutcome & { adoptionId?: string } {
  ensureCarbonReleaseLoaded()
  const release = getRelease(releaseId)
  if (!release) return { ok: false, message: '没有找到该碳库发布单' }
  const gate = adoptionGate(release, state.corrections)
  if (!gate.ok) {
    state.lastActionMessage = gate.reason ?? '该发布单不可采用'
    return { ok: false, message: gate.reason ?? '该发布单不可采用' }
  }
  const snapshot = snapshotStore.get(release.id) ?? release.snapshot
  if (!snapshot || !snapshot.rowCount) {
    return { ok: false, message: '发布单缺少完整估算快照，不能采用' }
  }
  const year = options.year?.trim() || release.year
  const adoption: SummaryAdoption = {
    id: uid('ADOPT'),
    year,
    releaseId: release.id,
    releaseNo: release.releaseNo,
    revision: release.revision,
    fingerprint: snapshot.fingerprint,
    rowCount: snapshot.rowCount,
    lastKey: snapshot.lastKey,
    adoptedBy: options.adoptedBy?.trim() || '审定人甲',
    adoptedAt: Date.now(),
    receiptId: options.receiptId || release.receiptId,
    note: '年度汇总采用已交付的碳库估算版本',
  }
  state.adoptions.unshift(adoption)
  release.status = 'adopted'
  release.adoptionId = adoption.id
  release.adoptedAt = adoption.adoptedAt
  release.year = year
  for (const older of state.releases) {
    if (
      older.id !== release.id &&
      older.releaseNo === release.releaseNo &&
      older.year === year &&
      older.status === 'adopted' &&
      !older.supersededById
    ) {
      older.supersededById = release.id
    }
  }
  persistAdoptions()
  persistReleases()
  state.lastActionMessage = `年度汇总 ${year} 已采用 ${release.releaseNo} 第 ${release.revision} 版`
  return {
    ok: true,
    message: `年度汇总 ${year} 已采用发布编号 ${release.releaseNo}（第 ${release.revision} 版，${adoption.rowCount} 条，指纹 ${adoption.fingerprint.slice(0, 8)}）`,
    adoptionId: adoption.id,
  }
}

function recordReceipt(meta: Omit<FileReceipt, 'id' | 'handedAt' | 'handedToBrowser'>): FileReceipt {
  const receipt: FileReceipt = {
    id: uid('RCP'),
    handedAt: Date.now(),
    handedToBrowser: true,
    ...meta,
  }
  state.receipts.unshift(receipt)
  if (state.receipts.length > MAX_RECEIPTS) state.receipts = state.receipts.slice(0, MAX_RECEIPTS)
  persistReceipts()
  if (meta.releaseId) {
    const release = getRelease(meta.releaseId)
    if (release) release.receiptId = receipt.id
    persistReleases()
  }
  return receipt
}

/** 全库下载（实时碳库行），走分块快速通道并登记文件回执。 */
export function downloadCarbonLibrary(options: { onProgress?: (progress: number, done: number, total: number) => void } = {}): CsvDownloadJob {
  ensureCarbonReleaseLoaded()
  const rows: EntryRow[] = listRows(CARBON_KEY)
  const job = startCsvDownload({
    filename: 'carbon.csv',
    rows,
    fields: [...CARBON_FIELDS, 'status'],
    triggeredAt: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    onProgress: options.onProgress,
  })
  void job.done.then((result) => {
    recordReceipt({
      filename: result.filename,
      source: 'full-library',
      rowCount: result.rowCount,
      firstKey: result.firstKey,
      lastKey: result.lastKey,
      includesLastRow: result.lastKey === 'CARB-4300' || result.rowCount >= 4300,
      fingerprint: result.fingerprint,
      bytes: result.bytes,
      note: '碳储量全库批量下载',
    })
  })
  return job
}

/** 工作台头部「导出碳储量清单」按钮走通用导出通道，完成后同样登记碳库文件回执。 */
export function recordCarbonFullDownloadResult(result: CsvDownloadResult): FileReceipt {
  ensureCarbonReleaseLoaded()
  return recordReceipt({
    filename: result.filename,
    source: 'full-library',
    rowCount: result.rowCount,
    firstKey: result.firstKey,
    lastKey: result.lastKey,
    includesLastRow: result.lastKey === 'CARB-4300' || result.rowCount >= 4300,
    fingerprint: result.fingerprint,
    bytes: result.bytes,
    note: '碳储量全库批量下载（工作台导出按钮）',
  })
}

/** 下载某张发布单的冻结内容（历史发布据此还原当时编号与内容）。 */
export function downloadReleaseFile(releaseId: string): CsvDownloadJob | null {
  ensureCarbonReleaseLoaded()
  const release = getRelease(releaseId)
  if (!release) return null
  const snapshot = snapshotStore.get(releaseId)
  if (!snapshot) return null
  const filename = `carbon-${release.releaseNo}-r${release.revision}.csv`
  const job = startCsvDownload({
    filename,
    rows: snapshot.rows,
    fields: [...CARBON_FIELDS, 'status'],
    triggeredAt: typeof performance !== 'undefined' ? performance.now() : Date.now(),
  })
  void job.done.then((result) => {
    recordReceipt({
      filename: result.filename,
      releaseId: release.id,
      releaseNo: release.releaseNo,
      revision: release.revision,
      source: 'release-snapshot',
      rowCount: result.rowCount,
      firstKey: result.firstKey,
      lastKey: result.lastKey,
      includesLastRow: result.lastKey === snapshot.lastKey,
      fingerprint: result.fingerprint,
      bytes: result.bytes,
      note: `发布单冻结内容下载：${release.releaseNo} 第 ${release.revision} 版`,
    })
  })
  return job
}

/** 清空发布/采用/更正/回执数据（不动 eco-monitor:entries 里的碳库行）。 */
export function resetCarbonReleaseData(): void {
  snapshotStore.clear()
  state.releases = []
  state.adoptions = []
  state.corrections = []
  state.receipts = []
  state.busy = {}
  for (const key of [RELEASES_KEY, SNAPSHOTS_KEY, ADOPTIONS_KEY, CORRECTIONS_KEY, RECEIPTS_KEY]) {
    if (storageAvailable()) window.localStorage.removeItem(key)
  }
  loaded = true
}

export const CARBON_STORE_KEYS = {
  releases: RELEASES_KEY,
  snapshots: SNAPSHOTS_KEY,
  adoptions: ADOPTIONS_KEY,
  corrections: CORRECTIONS_KEY,
  receipts: RECEIPTS_KEY,
}
