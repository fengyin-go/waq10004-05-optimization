<template>
  <div v-if="release" class="modal-backdrop release-modal-backdrop" data-testid="release-detail-modal" @click.self="emit('close')">
    <div class="modal release-modal" role="dialog" aria-modal="true" :aria-label="`碳库发布单 ${release.releaseNo}`">
      <header class="modal-head">
        <div>
          <h3 class="modal-title">
            碳库发布单
            <span class="release-no" data-testid="detail-release-no">{{ release.releaseNo }}</span>
            <span class="revision">第 {{ release.revision }} 版</span>
          </h3>
          <p class="modal-sub">{{ release.title }}</p>
        </div>
        <button class="btn ghost modal-close" type="button" data-testid="release-detail-close" aria-label="关闭" @click="emit('close')">
          关闭 ✕
        </button>
      </header>

      <div class="tag-row">
        <span class="tag" :class="tagClass" :data-testid="`detail-tag-${release.id}`" :data-tag="tag">{{ tag }}</span>
        <span class="tag tag-year">汇总年份 {{ release.year }}</span>
        <span class="tag tag-estimator">估算员：{{ release.estimator }}</span>
        <span v-if="release.status === 'conflict'" class="tag tag-conflict">更正冲突 · 未交付</span>
      </div>

      <dl class="detail-grid">
        <div><dt>发布单内部编号</dt><dd data-testid="detail-id">{{ release.id }}</dd></div>
        <div><dt>生成进度</dt><dd>{{ stageText }}（{{ Math.round(release.progress * 100) }}%）</dd></div>
        <div><dt>提交时间</dt><dd>{{ formatTime(release.createdAt) }}</dd></div>
        <div><dt>交付时间</dt><dd>{{ release.deliveredAt ? formatTime(release.deliveredAt) : '—' }}</dd></div>
        <div v-if="snapshot">
          <dt>完整估算行数</dt><dd data-testid="detail-row-count">{{ snapshot.rowCount }} 条（含第 {{ snapshot.lastId }} 条 {{ snapshot.lastKey }}）</dd>
        </div>
        <div v-if="snapshot">
          <dt>当时内容指纹</dt><dd class="fingerprint" data-testid="detail-fingerprint">{{ snapshot.fingerprint }}</dd>
        </div>
        <div><dt>更正基准</dt><dd>第 {{ release.baseCorrectionSeq }} 次更正生效前/后基准</dd></div>
        <div v-if="adoption"><dt>年度采用记录</dt><dd data-testid="detail-adoption">
          {{ adoption.year }} 年度 · {{ adoption.adoptedBy }} 于 {{ formatTime(adoption.adoptedAt) }} 采用
          <span class="fingerprint">（{{ adoption.fingerprint.slice(0, 12) }}…）</span>
        </dd></div>
        <div v-if="receipt"><dt>文件接收回执</dt><dd data-testid="detail-receipt">
          {{ receipt.filename }} · {{ receipt.rowCount }} 条 · 末条 {{ receipt.lastKey }} · {{ receipt.bytes }} 字节 · {{ formatTime(receipt.handedAt) }}
        </dd></div>
      </dl>

      <div v-if="release.conflictReason" class="conflict-box" data-testid="detail-conflict-reason">
        <strong>更正冲突：</strong>{{ release.conflictReason }}
      </div>
      <p v-if="release.note" class="detail-note">附注：{{ release.note }}</p>

      <footer class="modal-actions">
        <button
          v-if="canDownload"
          class="btn primary"
          type="button"
          :data-testid="`release-detail-download-${release.id}`"
          :disabled="downloading"
          @click="onDownload"
        >
          {{ downloading ? '正在分块编制文件…' : downloadLabel }}
        </button>
        <button class="btn" type="button" data-testid="release-detail-done" @click="emit('close')">
          完成
        </button>
      </footer>
      <p v-if="message" class="download-msg" :class="{ error: !ok }" data-testid="release-detail-message">{{ message }}</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'

import {
  carbonReleaseState,
  downloadReleaseFile,
} from '@/data/carbon-release-store'
import { isHistoricalArchive, releaseTag, type CarbonRelease } from '@/domain/carbon-release'

const props = defineProps<{ release: CarbonRelease | null }>()
const emit = defineEmits<{ (event: 'close'): void }>()

const state = carbonReleaseState()
const downloading = ref(false)
const message = ref('')
const ok = ref(true)

const tag = computed(() => {
  if (!props.release) return ''
  return releaseTag(props.release, state.releases, state.corrections)
})
const tagClass = computed(() => {
  switch (tag.value) {
    case '历史发布': return 'tag-history'
    case '本次可采用': return 'tag-current'
    case '已采用': return 'tag-adopted'
    case '更正冲突': return 'tag-conflict'
    default: return 'tag-generating'
  }
})
const stageText = computed(() => {
  const map: Record<string, string> = {
    queued: '排队', collect: '归集完整估算行', encode: '编制估算文件', check: '更正一致性校验', deliver: '交付', done: '已完成',
  }
  return map[props.release?.stage ?? 'queued'] ?? props.release?.stage ?? ''
})
const snapshot = computed(() => props.release?.snapshot ?? null)
const adoption = computed(() =>
  state.adoptions.find((item) => item.releaseId === props.release?.id),
)
const receipt = computed(() =>
  state.receipts.find((item) => item.releaseId === props.release?.id),
)
const canDownload = computed(() => {
  if (!props.release) return false
  return props.release.status === 'delivered' || props.release.status === 'adopted' || isHistoricalArchive(props.release, state.releases)
})
const downloadLabel = computed(() =>
  props.release && isHistoricalArchive(props.release, state.releases)
    ? '下载该历史发布的完整文件（封存内容）'
    : '下载该发布单完整文件',
)

function formatTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function onDownload(): void {
  if (!props.release) return
  downloading.value = true
  message.value = ''
  const job = downloadReleaseFile(props.release.id)
  if (!job) {
    downloading.value = false
    ok.value = false
    message.value = '该发布单没有可下载的冻结快照（可能尚未交付或已冲突中断）'
    return
  }
  job.done
    .then((result) => {
      ok.value = true
      message.value = `已触发下载 ${result.filename}：${result.rowCount} 条，末条 ${result.lastKey}（${result.bytes} 字节）`
    })
    .catch((error: unknown) => {
      ok.value = false
      message.value = error instanceof Error ? error.message : '下载失败'
    })
    .finally(() => {
      downloading.value = false
    })
}
</script>

<style scoped>
.release-modal { width: min(720px, 100%); }
.modal-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; }
.modal-title { margin: 0; font-size: 18px; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.release-no { font-family: 'IBM Plex Mono', monospace; color: #175849; }
.revision { font-size: 13px; color: #50665e; background: #e6ede7; border-radius: 999px; padding: 2px 10px; }
.modal-sub { margin: 6px 0 0; color: #50665e; font-size: 13px; }
.modal-close { min-height: auto; padding: 6px 10px; }
.tag-row { display: flex; flex-wrap: wrap; gap: 8px; margin: 14px 0; }
.tag { display: inline-block; border-radius: 999px; padding: 3px 12px; font-size: 12px; border: 1px solid var(--border); background: #fff; color: #344e40; }
.tag-history { background: #eef2f7; border-color: #c7d2e0; color: #334155; }
.tag-current { background: #e3f6ec; border-color: #8fd6b0; color: #14532d; font-weight: 700; }
.tag-adopted { background: #e8f0fe; border-color: #b6ccf5; color: #1e40af; }
.tag-conflict { background: #fdecec; border-color: #f3b4b4; color: #b42318; font-weight: 700; }
.tag-generating { background: #fff6e5; border-color: #f0cf8f; color: #92600a; }
.tag-year, .tag-estimator { background: #f4f7f5; }
.detail-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px 16px; margin: 0; }
.detail-grid dt { font-size: 12px; color: #50665e; margin-bottom: 2px; }
.detail-grid dd { margin: 0 0 6px; font-size: 13px; word-break: break-all; }
.fingerprint { font-family: 'IBM Plex Mono', monospace; font-size: 12px; }
.conflict-box { margin-top: 12px; padding: 10px 12px; border-radius: 8px; background: #fdecec; border: 1px solid #f3b4b4; color: #7a271a; font-size: 13px; line-height: 1.6; }
.detail-note { font-size: 13px; color: #50665e; margin: 10px 0 0; }
.modal-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 18px; }
.download-msg { margin: 10px 0 0; font-size: 12px; color: #14532d; }
.download-msg.error { color: #b42318; }
@media (max-width: 640px) { .detail-grid { grid-template-columns: 1fr; } }
</style>
