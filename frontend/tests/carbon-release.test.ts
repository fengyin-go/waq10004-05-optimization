import { describe, it, expect, beforeEach } from 'vitest'
import {
  serializeCsvSync,
  serializeCsvChunked,
  parseCsv,
  fingerprintText,
} from '@/utils/csv'
import {
  adoptionGate,
  allocateReleaseNo,
  buildCorrection,
  createSnapshot,
  nextRevision,
  releaseTag,
  type CarbonRelease,
  type CorrectionEvent,
} from '@/domain/carbon-release'
import { saveRows, resetRows, listRows } from '@/data/local-store'
import { MODULES } from '@/data/modules'
import {
  submitRelease,
  adoptRelease,
  applyCarbonCorrection,
  reissueRelease,
  resetCarbonReleaseData,
  carbonReleaseState,
  getRelease,
  setGenerationPacing,
} from '@/data/carbon-release-store'
import type { EntryRow } from '@/data/types'

function makeCarbonRows(count: number): EntryRow[] {
  return Array.from({ length: count }, (_, index) => {
    const i = index + 1
    return {
      id: i,
      status: '已确认',
      pending: false,
      abnormal: false,
      碳库类型: `碳库类型-${String(i).padStart(4, '0')}`,
      碳密度: (i * 0.12).toFixed(2),
      估算方法: '生物量法',
      登记编号: `CARB-${String(i).padStart(4, '0')}`,
      负责人: '估算员甲',
      生效版本: 'v1',
      附注: `第${i}条`,
    }
  })
}

async function waitForStatus(id: string, statuses: string[], timeoutMs = 8000): Promise<CarbonRelease> {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const release = getRelease(id)
    if (release && statuses.includes(release.status)) return release
    await new Promise((resolve) => setTimeout(resolve, 30))
  }
  const release = getRelease(id)
  throw new Error(`release ${id} 未进入 ${statuses.join('/')}，当前 ${release?.status} ${release?.conflictReason ?? ''}`)
}

describe('分块 CSV 流水线', () => {
  it('4300 行分块产物与同步产物逐字节一致，且包含第 4300 条', async () => {
    const rows = makeCarbonRows(4300)
    const fields = ['碳库类型', '碳密度', '估算方法', '登记编号', '负责人', '生效版本', '附注']
    const sync = serializeCsvSync(rows, fields)
    const chunked = await serializeCsvChunked(rows, { fields, chunkSize: 128 })
    expect(chunked).toBe(sync)
    const records = parseCsv(chunked)
    expect(records).toHaveLength(4301) // 表头 + 4300 条
    const last = records[records.length - 1]
    expect(last[0]).toBe('4300')
    expect(last[4]).toBe('CARB-4300')
    expect(chunked.charCodeAt(0)).toBe(0xfeff)
  })

  it('正确转义引号与公式前缀', () => {
    const rows: EntryRow[] = [
      { id: 1, status: '草稿', pending: true, abnormal: false, 碳库类型: '=1+1', 碳密度: '5', 估算方法: 'x', 登记编号: 'A"1', 负责人: '', 生效版本: '', 附注: '' },
    ]
    const csv = serializeCsvSync(rows, ['碳库类型', '碳密度', '估算方法', '登记编号', '负责人', '生效版本', '附注'])
    const records = parseCsv(csv)
    expect(records[1][1]).toBe("'=1+1")
    expect(records[1][4]).toBe('A"1')
  })

  it('指纹确定且对内容敏感', () => {
    expect(fingerprintText('abc')).toBe(fingerprintText('abc'))
    expect(fingerprintText('abc')).not.toBe(fingerprintText('abd'))
  })
})

describe('发布单领域规则', () => {
  it('发布编号分配与同号修订号', () => {
    const existing: CarbonRelease[] = [
      { id: 'a', releaseNo: 'CB-2026-001', revision: 1 } as CarbonRelease,
      { id: 'b', releaseNo: 'CB-2026-002', revision: 1 } as CarbonRelease,
    ]
    expect(allocateReleaseNo('2026', existing)).toBe('CB-2026-003')
    expect(nextRevision(existing, 'CB-2026-001')).toBe(2)
  })

  it('快照是一次一致读取，末条为 CARB-4300 且带指纹', () => {
    const snapshot = createSnapshot(makeCarbonRows(4300), 0)
    expect(snapshot.rowCount).toBe(4300)
    expect(snapshot.lastKey).toBe('CARB-4300')
    expect(snapshot.lastId).toBe(4300)
    expect(snapshot.fingerprint).toHaveLength(14)
    // 冻结副本与原数组脱钩
    snapshot.rows[4299]['碳密度'] = 'CHANGED'
    expect(makeCarbonRows(4300)[4299]['碳密度']).toBe('516.00')
  })

  it('采用闸门拒绝生成中、冲突、更正后旧基准与重复采用', () => {
    const corrections: CorrectionEvent[] = [{ seq: 1 } as CorrectionEvent]
    const generating = { status: 'generating', releaseNo: 'CB-2026-001', baseCorrectionSeq: 0 } as CarbonRelease
    const conflict = { status: 'conflict', releaseNo: 'CB-2026-001', baseCorrectionSeq: 0 } as CarbonRelease
    const staleDelivered = {
      status: 'delivered', releaseNo: 'CB-2026-001', baseCorrectionSeq: 0,
      snapshot: { rowCount: 4300, rows: new Array(4300) },
    } as CarbonRelease
    const current = {
      status: 'delivered', releaseNo: 'CB-2026-001', baseCorrectionSeq: 1,
      snapshot: { rowCount: 4300, rows: new Array(4300) },
    } as CarbonRelease
    const adopted = {
      status: 'adopted', adoptionId: 'A1', releaseNo: 'CB-2026-001', baseCorrectionSeq: 1,
      snapshot: { rowCount: 4300, rows: new Array(4300) },
    } as CarbonRelease
    expect(adoptionGate(generating, corrections).ok).toBe(false)
    expect(adoptionGate(conflict, corrections).ok).toBe(false)
    expect(adoptionGate(staleDelivered, corrections).ok).toBe(false)
    expect(adoptionGate(current, corrections).ok).toBe(true)
    expect(adoptionGate(adopted, corrections).ok).toBe(false)
  })

  it('标签能区分历史发布与本次可采用', () => {
    const r1 = { id: 'r1', releaseNo: 'CB-2026-001', year: '2026', revision: 1, status: 'adopted', adoptionId: 'a1', createdAt: 1 } as CarbonRelease
    const r2 = { id: 'r2', releaseNo: 'CB-2026-001', year: '2026', revision: 2, status: 'delivered', createdAt: 2, baseCorrectionSeq: 1, snapshot: { rowCount: 1, rows: [{}] } } as CarbonRelease
    const corrections = [{ seq: 1 }] as CorrectionEvent
    expect(releaseTag(r1, [r1, r2], corrections)).toBe('历史发布')
    expect(releaseTag(r2, [r1, r2], corrections)).toBe('本次可采用')
  })

  it('更正默认命中第 4300 条且只改目标行', () => {
    const rows = makeCarbonRows(4300)
    const { correction, nextRows } = buildCorrection(rows, [], {})
    expect(correction.correctionNo).toContain('COR-')
    expect(correction.changes[0].rowKey).toBe('CARB-4300')
    expect(nextRows[4299]['碳密度']).toBe('999.99')
    expect(nextRows[4298]['碳密度']).toBe('515.88') // id=4299 未被更正
    expect(rows[4299]['碳密度']).toBe('516.00') // 原数组不被原地修改
  })
})

describe('发布单存储编排（node 内存仓储）', () => {
  beforeEach(() => {
    setGenerationPacing({ initialMs: 0, stepMs: 0, finalMs: 0 })
    MODULES.forEach((m) => resetRows(m.key))
    resetCarbonReleaseData()
    saveRows('carbon', makeCarbonRows(4300))
  })

  it('完整链路：提交→交付 4300 条→年度采用，summary 待确认行保持不变', async () => {
    const pendingBefore = listRows('summary').filter((r) => r.status === '待确认').length

    const submitted = submitRelease({ year: '2026', estimator: '估算员甲' })
    expect(submitted.ok).toBe(true)
    const r1 = await waitForStatus(submitted.releaseId!, ['delivered'])
    expect(r1.releaseNo).toBe('CB-2026-001')
    expect(r1.revision).toBe(1)
    expect(r1.snapshot?.rowCount).toBe(4300)
    expect(r1.snapshot?.lastKey).toBe('CARB-4300')

    const adopted = adoptRelease(r1.id, { year: '2026', adoptedBy: '审定人甲' })
    expect(adopted.ok).toBe(true)
    const again = adoptRelease(r1.id, { year: '2026' })
    expect(again.ok).toBe(false)

    // 年度汇总原有待确认项数量与状态不变
    expect(listRows('summary').filter((r) => r.status === '待确认').length).toBe(pendingBefore)
    expect(carbonReleaseState().adoptions).toHaveLength(1)
  })

  it('生成途中更正冲突 → 中断不可采用；同号重新生成的更正版可采用，旧单保留原编号与内容', async () => {
    // 第一张：更正前的完整发布并已采用
    const first = submitRelease({ releaseNo: 'CB-2026-001', year: '2026' })
    const r1 = await waitForStatus(first.releaseId!, ['delivered'])
    const originalFingerprint = r1.snapshot!.fingerprint
    const originalLastDensity = r1.snapshot!.rows[4299]['碳密度']
    expect(adoptRelease(r1.id, { year: '2026' }).ok).toBe(true)

    // 发起更正（CARB-4300 密度改为 999.99）
    const correction = applyCarbonCorrection({})
    expect(correction.ok).toBe(true)

    // 同号第二张在生成途中遇到更正冲突：提交后立即登记的更正序号已超过开单基准
    const conflicted = submitRelease({ releaseNo: 'CB-2026-001', year: '2026' })
    // 再补一次更正，确保运行期间序号变化被中点闸门捕获
    applyCarbonCorrection({ targetKey: 'CARB-4299', to: '888.00', note: '第二次更正' })
    const r2 = await waitForStatus(conflicted.releaseId!, ['conflict'])
    expect(r2.status).toBe('conflict')
    expect(r2.conflictReason).toContain('更正冲突')
    expect(adoptRelease(r2.id, { year: '2026' }).ok).toBe(false)

    // 冲突后按已生效更正重新生成同号发布
    const reissued = reissueRelease(r2.id)
    expect(reissued.ok).toBe(true)
    const r3 = await waitForStatus(reissued.releaseId!, ['delivered'])
    expect(r3.releaseNo).toBe('CB-2026-001') // 同号
    expect(r3.revision).toBeGreaterThan(r2.revision)
    expect(r3.snapshot?.rowCount).toBe(4300)
    // 新快照含更正后内容
    expect(r3.snapshot!.rows[4299]['碳密度']).toBe('999.99')
    // 旧采用单的原编号、原指纹、当时内容原样保留
    const r1Again = getRelease(r1.id)!
    expect(r1Again.releaseNo).toBe('CB-2026-001')
    expect(r1Again.adoptionId).toBeTruthy()
    expect(r1Again.snapshot?.fingerprint).toBe(originalFingerprint)
    expect(r1Again.snapshot?.rows[4299]['碳密度']).toBe(originalLastDensity)

    // 更正后的新版可以被本年度采用；采用后旧单被识别为历史发布
    const adoptNew = adoptRelease(r3.id, { year: '2026', adoptedBy: '审定人乙' })
    expect(adoptNew.ok).toBe(true)
    const tags = carbonReleaseState().releases.map((r) => ({ id: r.id, tag: releaseTag(r, carbonReleaseState().releases, carbonReleaseState().corrections) }))
    const r1Tag = tags.find((t) => t.id === r1.id)!.tag
    const r3Tag = tags.find((t) => t.id === r3.id)!.tag
    expect(r1Tag).toBe('历史发布')
    expect(r3Tag).toBe('已采用')
  })
})
