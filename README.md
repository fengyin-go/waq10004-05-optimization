# 生态监测台

生态监测站记录野外样方数据，沿样线核对比对植被覆盖与物种分布。

界面使用 Vue 3 + Vite + TypeScript。业务数据由
`frontend/src/data/` 下的本地数据层提供：首次打开用示例数据播种，之后的登记、筛选与状态流转
结果都持久化在浏览器 `localStorage` 里，刷新或重开浏览器都还在。dev server 已关掉自动打开页面，
启动后按终端打印的地址手工打开。

## 目录结构

```text
.
├── frontend/                 Vue 3 + Vite + TypeScript 前端（唯一运行单元）
│   ├── src/views/WorkbenchView.vue|tsx  全部模块共享工作台
│   ├── src/domain/           每个模块独立数据计算与状态逻辑
│   ├── src/api/local-service.ts   本地数据服务：列表、筛选、动作流转、导出
│   ├── src/data/             模块元数据 / 示例数据 / localStorage 持久化
│   └── vite.config.ts        dev server 配置（open: false，无 /api 代理）
├── .gitignore
└── docker-compose.yml
```

## 启动

```bash
cd frontend
npm ci
npm run dev
```

前端默认监听 `http://127.0.0.1:5173/`，dev server 不会自动打开浏览器，需要自己访问。

生产构建：

```bash
cd frontend
npm run build
```

## 业务模块

| 模块 | 目录 | 业务对象 | 主要字段 |
| --- | --- | --- | --- |
| 监测样地 | `plot` | 监测样地 | 样地编号、样地类型、所在区域 |
| 植被样方 | `quadrat` | 植被样方 | 样方编号、植被类型、盖度 |
| 土壤剖面 | `soil` | 土壤剖面 | 剖面编号、土层深度、土壤类型 |
| 水样记录 | `watersample` | 水样记录 | 采样点编号、pH值、溶解氧 |
| 空气质量 | `airquality` | 空气质量 | 监测站点、污染物、浓度值 |
| 动物观测 | `wildlife` | 动物观测 | 物种名称、个体数量、活动类型 |
| 物候记录 | `phenology` | 物候记录 | 物种名称、物候阶段、记录日期 |
| 冠层覆盖 | `canopy` | 冠层覆盖 | 观测点编号、覆盖类型、郁闭度 |
| 凋落物 | `litter` | 凋落物 | 收集器编号、干重、收集日期 |
| 根系采样 | `root` | 根系采样 | 采样深度、根生物量、采样日期 |
| 昆虫诱捕 | `insect` | 昆虫诱捕 | 诱捕器编号、诱捕方式、捕获数量 |
| 鸟类调查 | `bird` | 鸟类调查 | 调查样线、鸟种名称、遇见数量 |
| 两栖调查 | `amphibian` | 两栖调查 | 调查水体、物种名称、数量统计 |
| 栖息地评估 | `habitat` | 栖息地评估 | 评估区域、栖息地类型、质量等级 |
| 干扰记录 | `disturbance` | 干扰记录 | 干扰类型、影响面积、发生日期 |
| 恢复样地 | `restoration` | 恢复样地 | 恢复措施、实施年份、覆盖面积 |
| 碳储量 | `carbon` | 碳储量 | 碳库类型、碳密度、估算方法 |
| 年度汇总 | `summary` | 年度汇总 | 汇总年份、监测指标、汇总人员 |

## 约定

- 所有模块共享 `frontend/src/views/WorkbenchView.vue|tsx`，读写统一走
  `frontend/src/api/local-service.ts`。
- 字段、状态、动作与流转目标集中在 `frontend/src/data/modules.ts`；示例数据在
  `frontend/src/data/seed.ts`。
- 状态流转由 `local-service.ts` 统一落盘，模块级字段校验和动作规则在
  `frontend/src/domain/<模块>.ts`，共享页面不写业务判断。
- 想回到初始数据：清掉浏览器里 `eco-monitor:entries` 这一项，或调用 `resetModule(模块)`。

## 碳储量发布单与年度汇总采用

碳储量模块在通用工作台之外新增了一套「碳库发布单 → 文件交付 → 年度汇总采用 →
历史发布归档」的本地业务链路（纯前端、localStorage 持久化，刷新/跨页面仍在）：

- `src/domain/carbon-release.ts`：发布单/更正/快照/采用/回执的领域规则
  （原子快照、更正冲突闸门、采用闸门、历史发布辨认标签、指纹）。
- `src/data/carbon-release-store.ts`：发布单、冻结快照、更正事件、采用记录、
  文件回执的持久化与分阶段生成流水线。
- `src/components/CarbonReleasePanel.vue`：碳储量页的提交发布单、发起更正、
  审核员「本次可采用 / 历史发布」辨认、全部发布单与下载。
- `src/components/SummaryAdoptionPanel.vue`：年度汇总页（年报入口）的采用候选、
  不可变采用记录、历史发布档案与再次打开/下载。
- `src/components/ReleaseDetailModal.vue`：发布单详情（原编号、修订版、行数、
  指纹、更正冲突原因、采用与回执）。
- 存储键：`eco-monitor:carbon-releases:v1`、`eco-monitor:carbon-snapshots:v1`、
  `eco-monitor:carbon-adoptions:v1`、`eco-monitor:carbon-corrections:v1`、
  `eco-monitor:carbon-receipts:v1`（与 `eco-monitor:entries` 分开，重置互不影响）。

关键业务约束：

1. 一张发布单 = 一套完整估算；快照在一次同步读取中深拷贝完成，占用的 4300 行
   只来自同一版本，绝不跨更正拼行。
2. 生成到一半若有更正生效（更正序号超过开单基准），发布单判为「更正冲突」、
   不交付、无可用快照，年度汇总不能采用；可「按更正后版本重新生成同号发布」，
   发布编号不变、修订号递增。
3. 只有已足额交付且快照完整、基准不落后于已生效更正的发布才能被年度汇总采用；
   采用只写独立的采用记录，不改动年度汇总登记行的状态（原有「待确认」项保持待确认）。
4. 已采用的发布单永久保留原发布编号与当时冻结内容（含指纹）；同号发布在更正前后
   交错时，用修订号、交付时间、指纹与「历史发布 / 本次可采用」标签区分。
5. 每次真实下载（全库 `carbon.csv` 或某发布单的冻结文件）都会登记文件回执
   （文件名、条数、末条编号、字节数、指纹、时间），供跨页面核对「文件接收 + 随后采用」。

### 全库下载的 20ms 交互性能

4300 行全库 CSV 不再在点击任务里同步拼接：`src/utils/csv.ts` 把序列化切成
64 行左右的小批次，批次之间通过 `MessageChannel` 让出主线程；
`src/api/download-service.ts` 的点击处理只做「读取行 + 入队」并同步返回任务，
Blob/锚点下载在分块编制完成后才执行。工作台导出按钮的 busy 状态直接操作 DOM，
不引入响应式重渲染，避免触发含 4300 行大表的整页 patch。点击触发到页面下一个
定时任务（探针/`src/data/scheduler.ts` 心跳）之间的关键路径为毫秒级。

### 页面自动化 API

`src/api/automation.ts` 在 `window.ecoMonitor`（别名 `window.__ecoMonitor`、
`window.__carbonRelease`）暴露确定性接口，例如：

```js
window.ecoMonitor.carbon.seedLibrary({ count: 4300 })      // 播种 4300 条碳库
window.ecoMonitor.carbon.releases.submit({ year: '2026' }) // 提交发布单
window.ecoMonitor.carbon.corrections.apply({})             // 发起更正并生效
window.ecoMonitor.carbon.adoption.adopt(id, { year: '2026' })
window.ecoMonitor.carbon.receipts.list()
window.ecoMonitor.scheduler.snapshot()                     // 心跳/滞后指标
```

