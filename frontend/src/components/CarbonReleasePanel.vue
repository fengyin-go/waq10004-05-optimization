<template>
  <section class="release-panel carbon-release-panel" data-testid="carbon-release-panel" aria-labelledby="carbon-release-title">
    <div class="panel-head">
      <div class="panel-heading">
        <h3 id="carbon-release-title">碳库发布单 · 完整估算交付</h3>
        <p class="panel-desc">
          估算员提交一张发布单即包含当前碳库的一套完整估算（全库 4300 条）。同一张单占用的行只来自同一个版本；
          生成中途若更正生效，发布会判为更正冲突并中断，不能混入两个版本。
        </p>
      </div>
      <div class="panel-head-actions">
        <button
          class="btn primary download-all-btn"
          type="button"
          data-testid="carbon-download-all"
          :disabled="fullBusy"
          @click="onDownloadFull"
        >
          <span v-if="!fullBusy">下载全库 carbon.csv（含第 4300 条）</span>
          <span v-else>全库分块编制中 {{ Math.round(fullProgress * 100) }}%</span>
        </button>
        <span v-if="fullBusy" class="mini-progress" aria-hidden="true">
          <span class="mini-bar" :style="{ width: `${Math.round(fullProgress * 100)}%` }"></span>
        </span>
      </div>
    </div>

    <form class="release-form" @submit.prevent="onSubmit">
      <label class="form-field">
        <span>发布编号（留空自动编号）</span>
        <input v-model="form.releaseNo" data-testid="release-no-input" placeholder="如 CB-2026-001；更正后同号重发请填同一编号" />
      </label>
      <label class="form-field narrow">
        <span>汇总年份</span>
        <input v-model="form.year" data-testid="release-year-input" />
      </label>
      <label class="form-field narrow">
        <span>估算员</span>
        <input v-model="form.estimator" data-testid="release-estimator-input" />
      </label>
      <label class="form-field grow">
        <span>发布说明</span>
        <input v-model="form.note" data-testid="release-note-input" placeholder="可选" />
      </label>
      <button class="btn primary" type="submit" data-testid="release-submit">提交碳库发布单</button>
    </form>
    <p v-if="submitMessage" class="inline-msg" :class="{ error: !submitOk }" data-testid="release-submit-message">
      {{ submitMessage }}
    </p>

    <div class="correction-box" data-testid="correction-box">
      <h4>数据更正（登记即生效）</h4>
      <div class="correction-form">
        <label class="form-field narrow">
          <span>目标登记编号</span>
          <input v-model="correction.targetKey" data-testid="correction-target" />
        </label>
        <label class="form-field narrow">
          <span>更正字段</span>
          <input v-model="correction.field" data-testid="correction-field" />
        </label>
        <label class="form-field narrow">
          <span>更正后取值</span>
          <input v-model="correction.to" data-testid="correction-value" />
        </label>
        <label class="form-field grow">
          <span>更正说明</span>
          <input v-model="correction.note" data-testid="correction-note" placeholder="可选" />
        </label>
        <button class="btn" type="button" data-testid="correction-apply" @click="onCorrection">发起更正并生效</button>
      </div>
      <p class="correction-status" data-testid="correction-status">
        已生效更正 {{ state.corrections.length }} 次
        <template v-if="lastCorrection">：最近一次 {{ lastCorrection.correctionNo }} —— {{ lastCorrection.note }}</template>
      </p>
      <p v-if="correctionMessage" class="inline-msg" :class="{ error: !correctionOk }" data-testid="correction-message">
        {{ correctionMessage }}
      </p>
    </div>

    <div class="review-grid">
      <div class="review-col" data-testid="review-current-list">
        <h4>审核员辨认 · 本次可以采用的估算资料</h4>
        <p v-if="currentReleases.length === 0" class="muted" data-testid="review-current-empty">
          暂无已足额交付且可采用的发布单；生成中或更正冲突的发布单不能采用。
        </p>
        <article
          v-for="r in currentReleases"
          :key="r.id"
          class="release-card card-current"
          :data-testid="`review-current-${r.id}`"
          :data-release-no="r.releaseNo"
        >
          <div class="card-title-line">
            <strong>{{ r.releaseNo }}</strong><span class="rev">第 {{ r.revision }} 版</span>
            <span class="tag tag-current">本次可采用</span>
          </div>
          <div class="card-meta">
            <span>年份 {{ r.year }}</span><span>完整 {{ r.snapshot?.rowCount ?? 0 }} 条</span>
            <span>末条 {{ r.snapshot?.lastKey ?? '—' }}</span><span>交付 {{ formatTime(r.deliveredAt ?? r.updatedAt) }}</span>
          </div>
          <div class="card-actions">
            <button class="link-btn" type="button" :data-testid="`review-view-${r.id}`" @click="openDetail(r)">查看发布单</button>
            <button class="link-btn" type="button" :data-testid="`review-download-${r.id}`" @click="downloadOne(r)">下载完整文件</button>
            <RouterLink class="link-btn" :to="`/summary`" :data-testid="`review-goto-summary-${r.id}`">到年度汇总采用 →</RouterLink>
          </div>
        </article>
      </div>

      <div class="review-col" data-testid="review-history-list">
        <h4>审核员辨认 · 历史发布（原编号与当时内容保留）</h4>
        <p v-if="historyReleases.length === 0" class="muted" data-testid="review-history-empty">
          暂无历史发布；已采用并被更正后同号新版接替的发布单会归档到这里。
        </p>
        <article
          v-for="r in historyReleases"
          :key="r.id"
          class="release-card card-history"
          :data-testid="`review-history-${r.id}`"
          :data-release-no="r.releaseNo"
        >
          <div class="card-title-line">
            <strong>{{ r.releaseNo }}</strong><span class="rev">第 {{ r.revision }} 版</span>
            <span class="tag tag-history">历史发布</span>
          </div>
          <div class="card-meta">
            <span>年份 {{ r.year }}</span><span>封存 {{ r.snapshot?.rowCount ?? 0 }} 条</span>
            <span>指纹 {{ (r.snapshot?.fingerprint ?? '').slice(0, 10) }}</span>
            <span v-if="r.adoptedAt">原采用 {{ formatTime(r.adoptedAt) }}</span>
          </div>
          <div class="card-actions">
            <button class="link-btn" type="button" :data-testid="`review-history-view-${r.id}`" @click="openDetail(r)">再次打开历史发布</button>
            <button class="link-btn" type="button" :data-testid="`review-history-download-${r.id}`" @click="downloadOne(r)">下载当时完整文件</button>
          </div>
        </article>
      </div>
    </div>

    <h4 class="list-title">全部碳库发布单（{{ state.releases.length }}）</h4>
    <div class="release-list" data-testid="release-list">
      <article
        v-for="r in state.releases"
        :key="r.id"
        class="release-card"
        :class="{ 'card-conflict': r.status === 'conflict', 'card-generating': r.status === 'generating' }"
        :data-testid="`release-card-${r.id}`"
        :data-release-no="r.releaseNo"
        :data-revision="String(r.revision)"
        :data-status="r.status"
        :data-stage="r.stage"
        :data-tag="tagOf(r)"
      >
        <div class="card-main">
          <div class="card-title-line">
            <strong data-testid="card-release-no">{{ r.releaseNo }}</strong>
            <span class="rev">第 {{ r.revision }} 版</span>
            <span class="tag" :class="tagClass(r)">{{ tagOf(r) }}</span>
            <span class="year-meta">{{ r.year }} · {{ r.estimator }}</span>
          </div>
          <div class="card-meta">
            <span>提交 {{ formatTime(r.createdAt) }}</span>
            <span v-if="r.snapshot">完整 {{ r.snapshot.rowCount }} 条 · 末条 {{ r.snapshot.lastKey }}</span>
            <span v-if="r.deliveredAt">交付 {{ formatTime(r.deliveredAt) }}</span>
            <span v-if="r.adoptedAt">已采用 {{ formatTime(r.adoptedAt) }}</span>
          </div>
          <div v-if="r.status === 'generating'" class="progress-line">
            <div class="progress-track"><div class="progress-bar" :style="{ width: `${Math.round(r.progress * 100)}%` }"></div></div>
            <span class="progress-text" data-testid="release-progress">{{ stageText(r) }} {{ Math.round(r.progress * 100) }}%</span>
          </div>
          <p v-if="r.status === 'conflict'" class="conflict-text" data-testid="release-conflict-text">
            ⚠ {{ r.conflictReason }}
          </p>
        </div>
        <div class="card-actions">
          <button class="link-btn" type="button" :data-testid="`release-view-${r.id}`" @click="openDetail(r)">查看发布单</button>
          <button
            v-if="canDownload(r)"
            class="link-btn"
            type="button"
            :data-testid="`release-download-${r.id}`"
            @click="downloadOne(r)"
          >
            下载发布文件
          </button>
          <button
            v-if="r.status === 'conflict'"
            class="btn primary small"
            type="button"
            :data-testid="`release-reissue-${r.id}`"
            @click="onReissue(r)"
          >
            按更正后版本重新生成同号发布
          </button>
          <RouterLink
            v-if="r.status === 'delivered'"
            class="link-btn"
            :to="`/summary`"
            :data-testid="`release-goto-summary-${r.id}`"
          >
            去年度汇总采用 →
          </RouterLink>
        </div>
      </article>
      <p v-if="state.releases.length === 0" class="muted" data-testid="release-empty">
        还没有碳库发布单，点击「提交碳库发布单」生成第一套完整估算。
      </p>
    </div>

    <p v-if="panelMessage" class="inline-msg" :class="{ error: !panelOk }" data-testid="carbon-panel-message">{{ panelMessage }}</p>

    <ReleaseDetailModal :release="detail" @close="detail = null" />
  </section>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'

import ReleaseDetailModal from '@/components/ReleaseDetailModal.vue'
import {
  applyCarbonCorrection,
  carbonReleaseState,
  downloadCarbonLibrary,
  downloadReleaseFile,
  reissueRelease,
  submitRelease,
} from '@/data/carbon-release-store'
import {
  isHistoricalArchive,
  releaseTag,
  type CarbonRelease,
} from '@/domain/carbon-release'
import { DEFAULT_YEAR } from '@/domain/carbon-release'

const state = carbonReleaseState()

const form = reactive({ releaseNo: '', year: DEFAULT_YEAR, estimator: '估算员甲', note: '' })
const correction = reactive({ targetKey: 'CARB-4300', field: '碳密度', to: '999.99', note: '' })

const submitMessage = ref('')
const submitOk = ref(true)
const correctionMessage = ref('')
const correctionOk = ref(true)
const panelMessage = ref('')
const panelOk = ref(true)
const detail = ref<CarbonRelease | null>(null)

const fullBusy = ref(false)
const fullProgress = ref(0)

const lastCorrection = computed(() => state.corrections[state.corrections.length - 1] ?? null)

function tagOf(r: CarbonRelease): string {
  return releaseTag(r, state.releases, state.corrections)
}
function tagClass(r: CarbonRelease): string {
  const tag = tagOf(r)
  if (tag === '历史发布') return 'tag-history'
  if (tag === '本次可采用') return 'tag-current'
  if (tag === '已采用') return 'tag-adopted'
  if (tag === '更正冲突') return 'tag-conflict'
  return 'tag-generating'
}
function canDownload(r: CarbonRelease): boolean {
  return r.status === 'delivered' || r.status === 'adopted' || isHistoricalArchive(r, state.releases)
}
function stageText(r: CarbonRelease): string {
  const map: Record<string, string> = {
    queued: '排队中', collect: '归集完整估算行', encode: '编制估算文件', check: '更正一致性校验', deliver: '交付中', done: '已完成',
  }
  return map[r.stage] ?? '处理中'
}
function formatTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

const currentReleases = computed(() => state.releases.filter((r) => tagOf(r) === '本次可采用'))
const historyReleases = computed(() => state.releases.filter((r) => tagOf(r) === '历史发布'))

function onSubmit(): void {
  const result = submitRelease({ ...form })
  submitOk.value = result.ok
  submitMessage.value = result.message
  if (result.ok) {
    form.note = ''
  }
}

function onCorrection(): void {
  const result = applyCarbonCorrection({ ...correction })
  correctionOk.value = result.ok
  correctionMessage.value = result.message
  panelMessage.value = result.message
  panelOk.value = result.ok
}

function onReissue(r: CarbonRelease): void {
  const result = reissueRelease(r.id)
  panelOk.value = result.ok
  panelMessage.value = result.message
}

function openDetail(r: CarbonRelease): void {
  detail.value = r
}

function downloadOne(r: CarbonRelease): void {
  const job = downloadReleaseFile(r.id)
  if (!job) {
    panelOk.value = false
    panelMessage.value = '该发布单没有可下载的冻结快照'
    return
  }
  panelOk.value = true
  panelMessage.value = `正在分块编制 ${r.releaseNo} 第 ${r.revision} 版文件…`
  void job.done
    .then((result) => {
      panelOk.value = true
      panelMessage.value = `已下载 ${result.filename}：${result.rowCount} 条，末条 ${result.lastKey}`
    })
    .catch((error: unknown) => {
      panelOk.value = false
      panelMessage.value = error instanceof Error ? error.message : '下载失败'
    })
}

function onDownloadFull(): void {
  if (fullBusy.value) return
  fullBusy.value = true
  fullProgress.value = 0
  panelMessage.value = '触发全库下载，正在分块编制 carbon.csv…'
  panelOk.value = true
  const job = downloadCarbonLibrary({
    onProgress: (progress) => {
      fullProgress.value = progress
    },
  })
  void job.done
    .then((result) => {
      fullProgress.value = 1
      panelOk.value = true
      panelMessage.value = `carbon.csv 已交付浏览器：${result.rowCount} 条（含末条 ${result.lastKey}），从触发到交付 ${Math.round(result.totalMs)}ms`
    })
    .catch((error: unknown) => {
      panelOk.value = false
      panelMessage.value = error instanceof Error ? error.message : '全库下载失败'
    })
    .finally(() => {
      fullBusy.value = false
    })
}
</script>

<style scoped>
.release-panel {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 16px 18px;
  margin: 14px 0 18px;
  box-shadow: 0 1px 2px rgb(16 24 40 / 4%);
}
.panel-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; flex-wrap: wrap; }
.panel-heading h3 { margin: 0 0 6px; font-size: 18px; color: #163e32; }
.panel-desc { margin: 0; max-width: 760px; font-size: 13px; color: var(--muted); line-height: 1.7; }
.panel-head-actions { display: flex; flex-direction: column; gap: 6px; align-items: stretch; min-width: 260px; }
.download-all-btn { white-space: nowrap; }
.mini-progress { height: 4px; background: #e6ede7; border-radius: 999px; overflow: hidden; }
.mini-bar { display: block; height: 100%; background: #175849; transition: width 0.12s linear; }
.release-form { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; margin-top: 14px; padding: 12px; background: #f4f8f5; border: 1px solid #dce7e0; border-radius: 10px; }
.form-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted); }
.form-field input { font: inherit; border: 1px solid #9eafa4; border-radius: 6px; padding: 8px; min-width: 150px; }
.form-field.narrow input { width: 150px; }
.form-field.grow { flex: 1; min-width: 200px; }
.release-form .btn { min-height: 40px; }
.inline-msg { margin: 8px 2px 0; font-size: 13px; color: #14532d; }
.inline-msg.error { color: #b42318; }
.correction-box { margin-top: 14px; padding: 12px; border: 1px dashed #c9a25b; border-radius: 10px; background: #fffaf0; }
.correction-box h4 { margin: 0 0 10px; font-size: 14px; color: #7c5a12; }
.correction-form { display: flex; flex-wrap: wrap; gap: 10px; align-items: flex-end; }
.correction-form .form-field input { background: #fff; }
.correction-status { margin: 10px 0 0; font-size: 12px; color: #7c5a12; }
.review-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 16px; }
.review-col { border: 1px solid var(--border); border-radius: 10px; padding: 12px; background: #fbfdfc; min-width: 0; }
.review-col h4 { margin: 0 0 10px; font-size: 14px; color: #163e32; }
.muted { color: var(--muted); font-size: 12px; line-height: 1.7; margin: 6px 0; }
.release-list { display: flex; flex-direction: column; gap: 10px; margin-top: 8px; }
.list-title { margin: 18px 0 4px; font-size: 15px; color: #163e32; }
.release-card { border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; background: #fff; }
.release-card.card-current { border-color: #8fd6b0; background: #f4fcf8; }
.release-card.card-history { border-color: #c7d2e0; background: #f7f9fc; }
.release-card.card-conflict { border-color: #f3b4b4; background: #fff7f7; }
.release-card.card-generating { border-color: #f0cf8f; background: #fffdf5; }
.card-title-line { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.card-title-line strong { font-family: 'IBM Plex Mono', monospace; font-size: 15px; color: #163e32; }
.rev { font-size: 12px; color: #50665e; background: #e6ede7; border-radius: 999px; padding: 2px 9px; }
.year-meta { font-size: 12px; color: var(--muted); }
.tag { display: inline-block; border-radius: 999px; padding: 2px 10px; font-size: 12px; border: 1px solid var(--border); background: #fff; color: #344e40; }
.tag-history { background: #eef2f7; border-color: #c7d2e0; color: #334155; }
.tag-current { background: #e3f6ec; border-color: #8fd6b0; color: #14532d; font-weight: 700; }
.tag-adopted { background: #e8f0fe; border-color: #b6ccf5; color: #1e40af; }
.tag-conflict { background: #fdecec; border-color: #f3b4b4; color: #b42318; font-weight: 700; }
.tag-generating { background: #fff6e5; border-color: #f0cf8f; color: #92600a; }
.card-meta { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 6px; font-size: 12px; color: var(--muted); }
.card-actions { display: flex; flex-wrap: wrap; gap: 14px; align-items: center; margin-top: 10px; }
.link-btn { border: none; background: none; color: #175849; cursor: pointer; padding: 0; font-size: 13px; text-decoration: none; min-height: auto; }
.link-btn:hover { text-decoration: underline; }
.btn.small { min-height: 32px; padding: 4px 12px; font-size: 12px; }
.progress-line { display: flex; align-items: center; gap: 10px; margin-top: 10px; }
.progress-track { flex: 1; max-width: 320px; height: 8px; background: #eef2f7; border-radius: 999px; overflow: hidden; }
.progress-bar { display: block; height: 100%; background: linear-gradient(90deg, #c9a25b, #e0b968); transition: width 0.15s linear; }
.progress-text { font-size: 12px; color: #92600a; white-space: nowrap; }
.conflict-text { margin: 8px 0 0; font-size: 12px; line-height: 1.7; color: #7a271a; }
@media (max-width: 900px) { .review-grid { grid-template-columns: 1fr; } }
</style>
