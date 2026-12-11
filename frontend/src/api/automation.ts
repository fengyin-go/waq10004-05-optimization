import { resetRows, saveRows, listRows } from '@/data/local-store'
import { scheduler } from '@/data/scheduler'
import * as releaseStore from '@/data/carbon-release-store'
import { verifyCsvAgainstSnapshot, type CarbonRelease } from '@/domain/carbon-release'
import type { EntryRow } from '@/data/types'

/**
 * 页面级自动化/验收 API。正常用户走界面；验收脚本也可以在 page.evaluate 里
 * 用 window.ecoMonitor.carbon 确定性地播种、推进发布流程、核对回执。
 * 所有方法与界面按钮调用同一个 store，业务规则只有一份实现。
 */

export interface CarbonSeedOptions {
  count?: number
  prefix?: string
  estimator?: string
}

export function buildCarbonLibraryRows(options: CarbonSeedOptions = {}): EntryRow[] {
  const count = options.count ?? 4300
  const prefix = options.prefix ?? 'CARB'
  const estimator = options.estimator ?? '估算员甲'
  const rows: EntryRow[] = []
  for (let i = 1; i <= count; i += 1) {
    rows.push({
      id: i,
      status: i % 3 === 0 ? '已确认' : i % 3 === 1 ? '待确认' : '草稿',
      pending: i % 3 !== 0,
      abnormal: false,
      碳库类型: `碳库类型-${String(i).padStart(4, '0')}`,
      碳密度: (i * 0.12).toFixed(2),
      估算方法: '生物量法',
      登记编号: `${prefix}-${String(i).padStart(4, '0')}`,
      负责人: estimator,
      生效版本: `v${(i % 5) + 1}`,
      附注: `第${i}条`,
    })
  }
  return rows
}

export interface CarbonAutomationApi {
  seedLibrary: (options?: CarbonSeedOptions) => { count: number; firstKey: string; lastKey: string }
  rows: () => EntryRow[]
  state: () => ReturnType<typeof releaseStore.carbonReleaseState>
  releases: {
    list: () => CarbonRelease[]
    get: (id: string) => CarbonRelease | undefined
    submit: (input?: Parameters<typeof releaseStore.submitRelease>[0]) => ReturnType<typeof releaseStore.submitRelease>
    reissue: (id: string) => ReturnType<typeof releaseStore.reissueRelease>
  }
  corrections: {
    list: () => ReturnType<typeof releaseStore.carbonReleaseState>['corrections']
    apply: (input?: Parameters<typeof releaseStore.applyCarbonCorrection>[0]) => ReturnType<typeof releaseStore.applyCarbonCorrection>
  }
  adoption: {
    list: () => ReturnType<typeof releaseStore.carbonReleaseState>['adoptions']
    adopt: (releaseId: string, options?: Parameters<typeof releaseStore.adoptRelease>[1]) => ReturnType<typeof releaseStore.adoptRelease>
  }
  receipts: { list: () => ReturnType<typeof releaseStore.carbonReleaseState>['receipts'] }
  downloads: {
    full: () => ReturnType<typeof releaseStore.downloadCarbonLibrary>
    release: (id: string) => ReturnType<typeof releaseStore.downloadReleaseFile>
  }
  verifyCsv: (csvText: string, releaseId?: string) => ReturnType<typeof verifyCsvAgainstSnapshot> | { ok: boolean; error: string }
  resetReleaseData: () => void
}

export interface EcoMonitorApi {
  version: number
  scheduler: {
    snapshot: () => ReturnType<typeof scheduler.snapshot>
    nextTick: () => Promise<unknown>
    resetMetrics: () => void
  }
  carbon: CarbonAutomationApi
  resetCarbonLibrary: () => void
}

function buildApi(): EcoMonitorApi {
  const carbon: CarbonAutomationApi = {
    seedLibrary: (options) => {
      const rows = buildCarbonLibraryRows(options)
      saveRows('carbon', rows)
      return { count: rows.length, firstKey: String(rows[0]['登记编号']), lastKey: String(rows[rows.length - 1]['登记编号']) }
    },
    rows: () => listRows('carbon'),
    state: () => releaseStore.carbonReleaseState(),
    releases: {
      list: () => releaseStore.carbonReleaseState().releases,
      get: (id) => releaseStore.getRelease(id),
      submit: (input) => releaseStore.submitRelease(input ?? {}),
      reissue: (id) => releaseStore.reissueRelease(id),
    },
    corrections: {
      list: () => releaseStore.carbonReleaseState().corrections,
      apply: (input) => releaseStore.applyCarbonCorrection(input ?? {}),
    },
    adoption: {
      list: () => releaseStore.carbonReleaseState().adoptions,
      adopt: (releaseId, options) => releaseStore.adoptRelease(releaseId, options ?? {}),
    },
    receipts: { list: () => releaseStore.carbonReleaseState().receipts },
    downloads: {
      full: () => releaseStore.downloadCarbonLibrary(),
      release: (id) => releaseStore.downloadReleaseFile(id),
    },
    verifyCsv: (csvText, releaseId) => {
      if (!releaseId) {
        return { ok: false, error: '需要 releaseId 以取得封存快照' }
      }
      const release = releaseStore.getRelease(releaseId)
      const snapshot = release?.snapshot
      if (!snapshot) return { ok: false, error: '发布单或快照不存在' }
      return verifyCsvAgainstSnapshot(csvText, snapshot)
    },
    resetReleaseData: () => releaseStore.resetCarbonReleaseData(),
  }
  return {
    version: 1,
    scheduler: {
      snapshot: () => scheduler.snapshot(),
      nextTick: () => scheduler.nextTick(1000),
      resetMetrics: () => scheduler.resetMetrics(),
    },
    carbon,
    resetCarbonLibrary: () => {
      releaseStore.resetCarbonReleaseData()
      resetRows('carbon')
    },
  }
}

export function installAutomationApi(): void {
  if (typeof window === 'undefined') return
  const api = buildApi()
  const target = window as Window & {
    ecoMonitor?: EcoMonitorApi
    __ecoMonitor?: EcoMonitorApi
    __carbonRelease?: CarbonAutomationApi
  }
  target.ecoMonitor = api
  target.__ecoMonitor = api
  target.__carbonRelease = api.carbon
}

declare global {
  interface Window {
    ecoMonitor?: EcoMonitorApi
    __ecoMonitor?: EcoMonitorApi
    __carbonRelease?: CarbonAutomationApi
  }
}
