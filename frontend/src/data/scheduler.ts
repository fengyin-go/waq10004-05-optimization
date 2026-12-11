/**
 * 协作式定时任务调度器。
 *
 * 业务里的发布单生成、分块导出都以「短任务片」的形式排队执行，任务片之间
 * 主动让出主线程。调度器同时维护一个心跳定时器，记录每次心跳相对预期的
 * 滞后量（lagMs），验收脚本可以据此判断「触发全库下载后，页面是否还能在
 * 20ms 内接起下一次定时任务」。
 */

export interface SchedulerTick {
  index: number
  at: number
  lagMs: number
}

type Job = () => void | Promise<void>

class CooperativeScheduler {
  private queue: Job[] = []
  private pumping = false
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private heartbeatPeriodMs = 20
  private expectedAt = 0
  ticks: SchedulerTick[] = []
  maxLagMs = 0
  tickCount = 0
  private listeners = new Set<(tick: SchedulerTick) => void>()
  readonly startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()

  /** 启动心跳（幂等）。默认 20ms 一拍，足够灵敏又不会造成持续负担。 */
  startHeartbeat(periodMs = 20): void {
    if (typeof window === 'undefined' || typeof setInterval !== 'function') return
    if (this.heartbeatTimer !== null) return
    this.heartbeatPeriodMs = periodMs
    this.expectedAt = (typeof performance !== 'undefined' ? performance.now() : Date.now()) + periodMs
    this.heartbeatTimer = setInterval(() => this.beat(), periodMs)
  }

  stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  private beat(): void {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const lag = Math.max(0, now - this.expectedAt)
    this.expectedAt += this.heartbeatPeriodMs
    // 主线程若被长任务阻塞，下一拍的预期时间可能已经落后，重新对齐避免累积。
    if (this.expectedAt < now) this.expectedAt = now + this.heartbeatPeriodMs
    this.tickCount += 1
    this.maxLagMs = Math.max(this.maxLagMs, lag)
    const tick: SchedulerTick = { index: this.tickCount, at: now - this.startedAt, lagMs: Math.round(lag * 100) / 100 }
    this.ticks.push(tick)
    if (this.ticks.length > 200) this.ticks.shift()
    this.listeners.forEach((fn) => fn(tick))
  }

  onTick(fn: (tick: SchedulerTick) => void): () => void {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  /** 把一个任务片排到队尾，由宏任务泵依次执行；调用方立刻返回。 */
  enqueue(job: Job): void {
    this.queue.push(job)
    this.pump()
  }

  /** 让出主线程一个宏任务，供分块流水线在批次之间调用。 */
  yieldToEventLoop(): Promise<void> {
    return new Promise((resolve) => {
      if (typeof MessageChannel !== 'undefined') {
        const channel = new MessageChannel()
        channel.port1.onmessage = () => resolve()
        channel.port2.postMessage(0)
      } else {
        setTimeout(resolve, 0)
      }
    })
  }

  private pump(): void {
    if (this.pumping) return
    this.pumping = true
    const run = () => {
      const job = this.queue.shift()
      if (!job) {
        this.pumping = false
        return
      }
      Promise.resolve()
        .then(() => job())
        .catch((error) => {
          // 单个任务片失败不应杀死泵；错误交由任务自身处理。
          console.error('[scheduler] job failed', error)
        })
        .then(() => {
          // 每个任务片结束后都经过一次宏任务边界，保证定时任务有机会运行。
          void this.yieldToEventLoop().then(run)
        })
    }
    void this.yieldToEventLoop().then(run)
  }

  /** 等待下一次心跳（带超时保护），主要给自动化/测试使用。 */
  nextTick(timeoutMs = 1000): Promise<SchedulerTick> {
    if (this.ticks.length > 0) {
      const last = this.ticks[this.ticks.length - 1]
      return new Promise((resolve) => {
        const off = this.onTick((tick) => {
          if (tick.index > last.index) {
            off()
            resolve(tick)
          }
        })
        setTimeout(() => {
          off()
          resolve(this.ticks[this.ticks.length - 1])
        }, timeoutMs)
      })
    }
    return new Promise((resolve) => {
      const off = this.onTick((tick) => {
        off()
        resolve(tick)
      })
      setTimeout(() => {
        off()
        resolve(this.ticks[this.ticks.length - 1] ?? { index: 0, at: 0, lagMs: 0 })
      }, timeoutMs)
    })
  }

  snapshot() {
    return {
      tickCount: this.tickCount,
      maxLagMs: this.maxLagMs,
      recentTicks: this.ticks.slice(-12),
      queueLength: this.queue.length,
      periodMs: this.heartbeatPeriodMs,
    }
  }

  resetMetrics(): void {
    this.ticks = []
    this.maxLagMs = 0
    this.tickCount = 0
  }
}

export const scheduler = new CooperativeScheduler()

/** 应用启动时开启心跳；Node 测试环境下自动跳过。 */
export function startAppScheduler(): void {
  scheduler.startHeartbeat(20)
}
