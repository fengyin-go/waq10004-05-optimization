<template>
  <section class="release-panel summary-adoption-panel" data-testid="summary-adoption-panel" aria-labelledby="summary-adoption-title">
    <div class="panel-head">
      <div class="panel-heading">
        <h3 id="summary-adoption-title">年度汇总 · 碳库估算版本采用</h3>
        <p class="panel-desc">
          年度汇总只采用「已足额交付、快照完整」的碳库发布版本；仍在生成或更正冲突中的旧发布单不能作为本年度新采用。
          原有年度汇总待确认项保持「待确认」，采用动作只登记版本引用，不改动汇总登记行状态。
        </p>
      </div>
    </div>

    <form class="adopt-bar" @submit.prevent="onAdoptSelected">
      <label class="form-field">
        <span>汇总年份</span>
        <input v-model="adoptYear" data-testid="adopt-year" />
      </label>
      <label class="form-field">
        <span>审定人</span>
        <input v-model="approver" data-testid="adopt-by" />
      </label>
      <span class="adopt-hint">在下方「本次可采用」卡片上点击采用；也可使用选中发布单的按钮。</span>
    </form>

    <div class="adopt-candidates" data-testid="adopt-candidates">
      <article
        v-for="r in adoptable"
        :key="r.id"
        class="release-card card-current"
        :data-testid="`adopt-card-${r.id}`"
        :data-release-no="r.releaseNo"
      >
        <div class="card-title-line">
          <strong>{{ r.releaseNo }}</strong><span class="rev">第 {{ r.revision }} 版</span>
          <span class="tag tag-current">本次可采用</span>
          <span class="year-meta">发布年份 {{ r.year }} · 估算员 {{ r.estimator }}</span>
        </div>
        <div class="card-meta">
          <span data-testid="adopt-card-count">{{ r.snapshot?.rowCount ?? 0 }} 条完整估算</span>
          <span>末条 {{ r.snapshot?.lastKey ?? '—' }}</span>
          <span>指纹 {{ r.snapshot?.fingerprint ?? '—' }}</span>
          <span v-if="r.deliveredAt">交付于 {{ formatTime(r.deliveredAt) }}</span>
        </div>
        <div class="card-actions">
          <button class="btn primary" type="button" :data-testid="`adopt-release-${r.id}`" @click="onAdopt(r)">
            采用此版本为本年度估算
          </button>
          <button class="link-btn" type="button" :data-testid="`adopt-view-${r.id}`" @click="openDetail(r)">核对发布单</button>
          <RouterLink class="link-btn" to="/carbon" :data-testid="`adopt-back-carbon-${r.id}`">返回碳储量页</RouterLink>
        </div>
      </article>
      <p v-if="adoptable.length === 0" class="muted" data-testid="adopt-empty">
        当前没有可采用的已交付发布单。请先在「碳储量」页提交并等待发布单足额交付；生成中/更正冲突的发布单不会出现在这里。
      </p>
    </div>

    <p v-if="adoptMessage" class="inline-msg" :class="{ error: !adoptOk }" :data-testid="adoptOk ? 'adopt-message' : 'adopt-error'">
      {{ adoptMessage }}
    </p>

    <h4 class="section-title">本年度采用记录（不可变）</h4>
    <ul class="adoption-list" data-testid="adoption-list">
      <li
        v-for="a in state.adoptions"
        :key="a.id"
        class="adoption-item"
        :data-testid="`adoption-${a.id}`"
        :data-year="a.year"
        :data-release-no="a.releaseNo"
      >
        <span class="adopt-badge">已采用</span>
        <strong data-testid="adoption-release-no">{{ a.releaseNo }}</strong>
        <span class="rev">第 {{ a.revision }} 版</span>
        <span>汇总年份 {{ a.year }}</span>
        <span>{{ a.rowCount }} 条 · 末条 {{ a.lastKey }}</span>
        <span class="fingerprint">{{ a.fingerprint.slice(0, 12) }}…</span>
        <span>审定人 {{ a.adoptedBy }} · {{ formatTime(a.adoptedAt) }}</span>
      </li>
      <li v-if="state.adoptions.length === 0" class="muted" data-testid="adoption-empty">
        尚无采用记录。采用后会在此保留原发布编号、版本指纹与采用时间。
      </li>
    </ul>

    <h4 class="section-title">历史发布档案（审定人在年报入口再次打开）</h4>
    <div class="history-list" data-testid="history-list">
      <article
        v-for="r in history"
        :key="r.id"
        class="release-card card-history"
        :data-testid="`history-card-${r.id}`"
        :data-release-no="r.releaseNo"
        :data-revision="String(r.revision)"
      >
        <div class="card-title-line">
          <strong>{{ r.releaseNo }}</strong><span class="rev">第 {{ r.revision }} 版</span>
          <span class="tag tag-history">历史发布</span>
          <span class="year-meta">{{ r.year }} · {{ r.estimator }}</span>
        </div>
        <div class="card-meta">
          <span>封存内容 {{ r.snapshot?.rowCount ?? 0 }} 条</span>
          <span>末条 {{ r.snapshot?.lastKey ?? '—' }}</span>
          <span>指纹 {{ r.snapshot?.fingerprint ?? '—' }}</span>
          <span v-if="r.adoptedAt">原采用时间 {{ formatTime(r.adoptedAt) }}</span>
        </div>
        <div class="card-actions">
          <button class="btn" type="button" :data-testid="`open-history-${r.id}`" @click="openDetail(r)">打开该历史发布</button>
          <button class="link-btn" type="button" :data-testid="`history-download-${r.id}`" @click="downloadHistory(r)">下载整份封存文件</button>
        </div>
      </article>
      <p v-if="history.length === 0" class="muted" data-testid="history-empty">
        暂无历史发布档案。足额交付并已采用的估算资料会在此保留原发布编号与当时内容。
      </p>
    </div>

    <p class="pending-note" data-testid="pending-untouched-note">
      年度汇总列表中现有的「待确认」项保持待确认；采用碳库发布版本不会确认、撤回或改写这些汇总登记行。
    </p>

    <ReleaseDetailModal :release="detail" @close="detail = null" />
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'

import ReleaseDetailModal from '@/components/ReleaseDetailModal.vue'
import {
  adoptRelease,
  carbonReleaseState,
  downloadReleaseFile,
} from '@/data/carbon-release-store'
import {
  adoptionGate,
  isHistoricalArchive,
  DEFAULT_YEAR,
  type CarbonRelease,
} from '@/domain/carbon-release'

const state = carbonReleaseState()

const adoptYear = ref(DEFAULT_YEAR)
const approver = ref('审定人甲')
const adoptMessage = ref('')
const adoptOk = ref(true)
const detail = ref<CarbonRelease | null>(null)

// 可采用候选：状态 delivered 且通过采用闸门（排除生成中/冲突/更正后旧基准/已采用）。
const adoptable = computed(() =>
  state.releases.filter((r) => {
    if (r.status !== 'delivered') return false
    return adoptionGate(r, state.corrections).ok
  }),
)

// 历史档案：所有已采用发布，以及被同号更晚发布接替的发布。
const history = computed(() =>
  state.releases
    .filter((r) => isHistoricalArchive(r, state.releases))
    .sort((a, b) => (b.adoptedAt ?? b.createdAt) - (a.adoptedAt ?? a.createdAt)),
)

function formatTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function onAdopt(r: CarbonRelease): void {
  const result = adoptRelease(r.id, { year: adoptYear.value, adoptedBy: approver.value })
  adoptOk.value = result.ok
  adoptMessage.value = result.message
}

function onAdoptSelected(): void {
  const first = adoptable.value[0]
  if (!first) {
    adoptOk.value = false
    adoptMessage.value = '当前没有可采用的已交付发布单'
    return
  }
  onAdopt(first)
}

function openDetail(r: CarbonRelease): void {
  detail.value = r
}

function downloadHistory(r: CarbonRelease): void {
  const job = downloadReleaseFile(r.id)
  if (!job) {
    adoptOk.value = false
    adoptMessage.value = '该历史发布缺少封存快照，无法下载'
    return
  }
  adoptOk.value = true
  adoptMessage.value = `正在下载历史发布 ${r.releaseNo} 第 ${r.revision} 版的封存文件…`
  void job.done
    .then((result) => {
      adoptOk.value = true
      adoptMessage.value = `历史发布文件已下载：${result.filename}，${result.rowCount} 条，末条 ${result.lastKey}，指纹 ${result.fingerprint.slice(0, 12)}`
    })
    .catch((error: unknown) => {
      adoptOk.value = false
      adoptMessage.value = error instanceof Error ? error.message : '下载失败'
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
.panel-heading h3 { margin: 0 0 6px; font-size: 18px; color: #163e32; }
.panel-desc { margin: 0; max-width: 860px; font-size: 13px; color: var(--muted); line-height: 1.7; }
.adopt-bar { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-end; margin-top: 14px; padding: 12px; background: #f4f8f5; border: 1px solid #dce7e0; border-radius: 10px; }
.form-field { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--muted); }
.form-field input { font: inherit; border: 1px solid #9eafa4; border-radius: 6px; padding: 8px; width: 150px; }
.adopt-hint { font-size: 12px; color: var(--muted); padding-bottom: 9px; }
.adopt-candidates { display: flex; flex-direction: column; gap: 10px; margin-top: 12px; }
.inline-msg { margin: 10px 2px 0; font-size: 13px; color: #14532d; }
.inline-msg.error { color: #b42318; }
.section-title { margin: 20px 0 8px; font-size: 15px; color: #163e32; }
.adoption-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.adoption-item { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; border: 1px solid #b6ccf5; background: #f6f9ff; border-radius: 10px; padding: 10px 12px; font-size: 12px; color: #1e3a8a; }
.adopt-badge { background: #1e40af; color: #fff; border-radius: 999px; padding: 2px 10px; font-size: 12px; }
.adoption-item strong { font-family: 'IBM Plex Mono', monospace; }
.fingerprint { font-family: 'IBM Plex Mono', monospace; }
.history-list { display: flex; flex-direction: column; gap: 10px; }
.release-card { border: 1px solid var(--border); border-radius: 10px; padding: 12px 14px; background: #fff; }
.release-card.card-current { border-color: #8fd6b0; background: #f4fcf8; }
.release-card.card-history { border-color: #c7d2e0; background: #f7f9fc; }
.card-title-line { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.card-title-line strong { font-family: 'IBM Plex Mono', monospace; font-size: 15px; color: #163e32; }
.rev { font-size: 12px; color: #50665e; background: #e6ede7; border-radius: 999px; padding: 2px 9px; }
.year-meta { font-size: 12px; color: var(--muted); }
.tag { display: inline-block; border-radius: 999px; padding: 2px 10px; font-size: 12px; border: 1px solid var(--border); background: #fff; color: #344e40; }
.tag-history { background: #eef2f7; border-color: #c7d2e0; color: #334155; }
.tag-current { background: #e3f6ec; border-color: #8fd6b0; color: #14532d; font-weight: 700; }
.card-meta { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 6px; font-size: 12px; color: var(--muted); }
.card-actions { display: flex; flex-wrap: wrap; gap: 14px; align-items: center; margin-top: 10px; }
.link-btn { border: none; background: none; color: #175849; cursor: pointer; padding: 0; font-size: 13px; text-decoration: none; }
.link-btn:hover { text-decoration: underline; }
.muted { color: var(--muted); font-size: 12px; line-height: 1.7; }
.pending-note { margin-top: 16px; padding: 10px 12px; border-radius: 8px; background: #eef2f7; color: #334155; font-size: 12px; line-height: 1.7; }
</style>
