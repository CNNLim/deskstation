# M1 · 核心索引与直达 实施计划

> **For agentic workers:** 用 superpowers:subagent-driven-development 或 superpowers:executing-plans 逐任务执行。步骤用 `- [ ]` 勾选跟踪。

**Goal:** 交付一个可用的只读版桌面工作站：全盘索引、秒级搜索、一步打开文件与程序、毛玻璃主界面与三档主题。零写入风险。

**Architecture:** Electron 主进程持有 SQLite 索引与扫描 worker，渲染进程只通过 preload 暴露的窄接口通信。M1 全部为只读能力，唯一写入点是程序自己的数据目录 `DATA_DIR`。

**Tech Stack:** Electron 33 + Vite + React 18 + TypeScript + better-sqlite3（FTS5 trigram）+ electron-builder + Vitest + Playwright

**Spec:** `docs/superpowers/specs/2026-11-27-desktop-workstation-design.md`

**范围说明：** 本计划只覆盖 M1（B 浏览 + C 直达 + 外壳与视觉）。**M2（收纳引擎、账本、还原、小窗、PDF 缩略图）单独出计划**——理由是 M1 零写入风险、能先交付价值，而收纳是唯一会动用户文件的部分，必须在只读版本稳定后再上。

**P0 完成度预期（M1 结束时）：** P0-1、P0-2、P0-3、P0-4、P0-9、P0-10、P0-11、P0-14、P0-15 完成；
P0-5～P0-8、P0-12、P0-13 明确留到 M2。这不是遗漏，是刻意切分，避免第一版就碰写操作。

---

## Global Constraints

以下值来自规格，逐字照抄，所有任务默认受此约束：

- 写入根仅三处：`DESKTOP`、`INBOX`、`DATA_DIR`。M1 只实际写 `DATA_DIR`。
- `DESKTOP` = `%USERPROFILE%\Desktop`，`DATA_DIR` = `%USERPROFILE%\DeskStation\data`，`INBOX` = `%USERPROFILE%\DeskStation\inbox`
- 索引根 `C:\`，跳过 reparse point；系统目录只记录条目、不深挖
- 性能硬指标：搜索首字符→结果 `< 50 ms`（p95）；全盘首扫 `< 30 s`（650,300 条目）；主界面首屏 `< 800 ms`；常驻内存 `< 300 MB`
- 主题默认 `system`；`nativeTheme.themeSource` 三值；切换不重启
- 动效时长：唤起 180 ms、收起 140 ms、页签 220 ms、hover 120 ms、按下 80 ms；曲线 `cubic-bezier(0.2, 0, 0, 1)`
- 圆角：窗口 12 / 面板 10 / 卡片 8 / 控件 6 px
- 零联网：不引任何远程请求，不做遥测与更新检查
- Electron 安全：`contextIsolation: true`、`nodeIntegration: false`、`sandbox: true`、CSP 禁止 `unsafe-inline`
- 每个可交互元素 6 态；每个数据视图 3 态（空/加载/错误）
- 禁止 `alert()` / `confirm()`；禁止 `outline: none` 无替代
- 存档纪律：每任务一个 commit，中文写清「做了什么 + 验证方式」

## Review Focus

规格没写、但真实使用中一定会撞上的五类输入，按最容易出事的顺序：

1. **超长路径（> 260 字符）与含中文/空格/`#`/`%` 的路径** —— 搜索能搜到、点开却报错，是最丢人的失败。必须在 Task 9 与 Task 11 的测试里各钉一条。
2. **Windows 路径大小写不敏感** —— `C:\File` 与 `c:\file` 是同一处，去重与守卫若按字符串比较会漏判，导致同一文件在结果里出现两次或守卫被绕过。钉在 Task 3 与 Task 5。
3. **junction / symlink 造成的死循环与守卫绕过** —— `C:\Users\All Users` 指向 `ProgramData`，递归扫描不跳过 reparse point 会无限展开。钉在 Task 6。
4. **首扫未完成时用户立刻搜索** —— 最真实的首次体验。必须返回「已扫到的部分」+ 明确进度，而不是空列表或卡死。钉在 Task 7 与 Task 10。
5. **无权限目录与正被占用的文件** —— 访问被拒不能让扫描中断或崩窗。钉在 Task 6。

---

### Task 1: 项目骨架与构建管线

**Files:**
- Create: `package.json`、`tsconfig.json`、`vite.config.ts`、`electron-builder.yml`、`src/main/index.ts`、`src/preload/index.ts`、`src/renderer/index.html`、`src/renderer/main.tsx`、`.gitignore`（追加条目）
- Test: `src/main/__tests__/smoke.test.ts`

**Interfaces:**
- Produces: `createMainWindow(): BrowserWindow`；npm 脚本 `dev` / `build` / `dist` / `test`

- [ ] **Step 1: 写失败测试**

```ts
// src/main/__tests__/smoke.test.ts
import { describe, it, expect } from 'vitest'
import { appPaths } from '../paths'

describe('appPaths', () => {
  it('DATA_DIR 落在 DeskStation 下且不在安装目录内', () => {
    const p = appPaths()
    expect(p.dataDir.toLowerCase()).toContain('deskstation')
    expect(p.dataDir.toLowerCase()).not.toContain('programs')
  })
})
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run src/main/__tests__/smoke.test.ts`
Expected: FAIL —— 找不到模块 `../paths`

- [ ] **Step 3: 建立骨架**

`package.json` 依赖固定在：`electron@^33`、`better-sqlite3@^11`、`react@^18`、`vite@^5`、`vitest@^2`、`electron-builder@^25`、`@playwright/test@^1`。`build.files` 只含 `dist/**`，`nsis.perMachine: false`，`nsis.deleteAppDataOnUninstall: false`（**这一行是原则五的代码化，不许改**）。

实现 `src/main/paths.ts`：`appPaths()` 返回 `{ desktop, dataDir, inbox, dbPath, thumbsDir }`，全部由 `app.getPath('home')` 拼出。

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run src/main/__tests__/smoke.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```
feat: 建立 Electron+React+TS 骨架，nsis 关闭 deleteAppDataOnUninstall

验证: vitest smoke 通过；npm run dev 能起窗
```

---

### Task 2: 主题令牌与三档切换

**Files:**
- Create: `src/renderer/styles/tokens.css`、`src/renderer/styles/base.css`、`src/renderer/theme/ThemeProvider.tsx`、`src/main/theme.ts`
- Test: `src/renderer/theme/__tests__/theme.test.tsx`

**Interfaces:**
- Consumes: Task 1 骨架
- Produces: `setThemeSource(v: 'light'|'dark'|'system'): void`（主进程）；`useTheme(): { source, resolved }`；`<html data-theme="light|dark">`

- [ ] **Step 1: 写失败测试**

```tsx
it('source=system 时 resolved 跟随 nativeTheme.shouldUseDarkColors', () => {
  // mock window.api.theme.onChange 推送 true
  render(<ThemeProvider><Probe /></ThemeProvider>)
  act(() => pushSystemDark(true))
  expect(document.documentElement.dataset.theme).toBe('dark')
})
it('source=light 时系统变深色也不跟随', () => { /* ... */ })
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run src/renderer/theme`
Expected: FAIL —— ThemeProvider 未定义

- [ ] **Step 3: 实现**

`tokens.css` 写入规格 §20.3 的全部令牌（两套值，`[data-theme="dark"]` 覆盖）。
`theme.ts`：`nativeTheme.themeSource` 读写 + `on('updated')` 广播 `theme:changed`。
`ThemeProvider`：只在 `<html>` 上切 `dataset.theme`，不引第二套样式表；`settings.theme` 持久化到 SQLite（Task 4 后接上，Task 2 阶段先落 localStorage 并在 Task 4 迁移）。

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run src/renderer/theme`
Expected: PASS（两条用例）

- [ ] **Step 5: 提交**

```
feat: 三档主题与设计令牌，system 档实时跟随且不重启

验证: vitest 两条用例通过；手动切 Windows 深色，窗口 200ms 内跟随
```

---

### Task 3: 路径工具与写入守卫

**Files:**
- Create: `src/shared/pathUtils.ts`、`src/main/guard.ts`
- Test: `src/shared/__tests__/pathUtils.test.ts`、`src/main/__tests__/guard.test.ts`

**Interfaces:**
- Produces:
  - `normalizePath(p: string): string` —— 统一分隔符、去尾斜杠、小写化盘符
  - `isInside(child: string, parent: string): boolean` —— 大小写不敏感、处理 `..`
  - `assertWritable(target: string, roots: string[]): void` —— 越界抛 `WriteDenied`

- [ ] **Step 1: 写失败测试（含 Review Focus #2）**

```ts
it('大小写不同视为同一路径', () => {
  expect(isInside('c:\\FILE\\a.pdf', 'C:\\File')).toBe(true)
})
it('拒绝写禁区', () => {
  expect(() => assertWritable('C:\\File\\x.pdf', ROOTS)).toThrow(WriteDenied)
  expect(() => assertWritable('C:\\Windows\\x', ROOTS)).toThrow(WriteDenied)
  expect(() => assertWritable('C:\\Program Files\\x', ROOTS)).toThrow(WriteDenied)
})
it('处理 .. 逃逸', () => {
  expect(() => assertWritable('C:\\Users\\<用户名>\\DeskStation\\data\\..\\..\\Desktop\\x', ROOTS)).not.toThrow()
  expect(() => assertWritable('C:\\Users\\<用户名>\\DeskStation\\..\\Documents\\x', ROOTS)).toThrow(WriteDenied)
})
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run src/shared/__tests__/pathUtils.test.ts src/main/__tests__/guard.test.ts`
Expected: FAIL —— 模块不存在

- [ ] **Step 3: 实现**

`assertWritable` 先 `normalizePath` → `path.resolve` → `fs.realpathSync.native`（解 junction），再逐根 `isInside`。
`isInside` 必须带尾分隔符比较前缀，避免 `C:\DeskStation2` 被判定在 `C:\DeskStation` 内。

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run src/shared src/main/__tests__/guard.test.ts`
Expected: PASS（≥5 条用例）

- [ ] **Step 5: 提交**

```
feat: 路径工具与唯一写入守卫，禁区越界一律抛错

验证: 大小写、..、尾分隔符、三条禁区共 5+ 用例通过
```

---

### Task 4: SQLite 层与 schema

**Files:**
- Create: `src/main/db/index.ts`、`src/main/db/migrations/001_init.sql`、`src/main/db/repo.ts`
- Test: `src/main/db/__tests__/repo.test.ts`

**Interfaces:**
- Produces:
  - `openDb(dbPath: string): Database` —— WAL、`foreign_keys=ON`、跑迁移
  - `upsertFiles(db, rows: FileRow[]): void`（单事务批量）
  - `getSetting(db, key): string | null` / `setSetting(db, key, value): void`
  - `type FileRow = { path, name, ext, size, mtime, isDir, parent, depth }`

- [ ] **Step 1: 写失败测试**

```ts
it('批量 upsert 5000 行在一个事务内完成', () => { /* 断言耗时 < 400ms 且行数正确 */ })
it('重复 path 走更新而非插入', () => { /* 连续两次 upsert，count 仍为 1 */ })
it('数据库文件落在 DATA_DIR 且被 .gitignore 排除', () => { /* 断言路径前缀 */ })
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run src/main/db`
Expected: FAIL

- [ ] **Step 3: 实现**

`001_init.sql` 照抄规格 §10 的 `files` / `baseline` / `moves` / `opens` / `settings` / `scans` 建表语句与索引。
M1 只用到 `files` / `files_fts` / `opens` / `settings` / `scans`，其余表照建（M2 用）。
`upsertFiles` 用 `INSERT INTO files(...) VALUES(...) ON CONFLICT(path) DO UPDATE SET ...`。

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run src/main/db`
Expected: PASS

- [ ] **Step 5: 提交**

```
feat: SQLite 层与 M1 所需表结构，批量 upsert 单事务

验证: 3 条用例通过；5000 行 upsert < 400ms
```

---

### Task 5: 全文搜索（FTS5 trigram）

**Files:**
- Create: `src/main/search.ts`
- Test: `src/main/__tests__/search.test.ts`

**Interfaces:**
- Consumes: `openDb`、`FileRow`
- Produces: `searchFiles(db, q: string, limit = 50): SearchHit[]`；`type SearchHit = { path, name, ext, size, mtime, isDir, score }`

- [ ] **Step 1: 写失败测试**

```ts
it('中文子串可命中', () => { /* insert '原位力学-TEM学习.pdf'，搜 'TEM' 与 '力学' 均命中 */ })
it('大小写不敏感', () => { /* 搜 'solidworks' 命中 'SOLIDWORKS.exe' */ })
it('10000 行下 p95 < 50ms', () => { /* 循环 200 次随机查询，取 p95 */ })
it('特殊字符不抛错', () => { /* q = '"*()' 返回 [] 而非异常 */ })
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run src/main/__tests__/search.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现**

`files_fts` 用 `tokenize='trigram'`；查询前转义 FTS 特殊字符，按 `name` 前缀匹配加权、`path` 次级。
空查询返回最近修改的 20 条（供小窗「最近动过」复用，M2 换白名单，见规格 §17-8）。

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run src/main/__tests__/search.test.ts`
Expected: PASS（4 条）

- [ ] **Step 5: 提交**

```
feat: FTS5 trigram 子串搜索，中文/大小写/特殊字符均可用

验证: 4 条用例通过；10000 行 p95 实测值写入 commit message
```

---

### Task 6: 全盘扫描 worker

**Files:**
- Create: `src/main/scanner/scanAll.ts`、`src/main/scanner/worker.ts`、`src/main/scanner/skipList.ts`
- Test: `src/main/scanner/__tests__/scanAll.test.ts`

**Interfaces:**
- Produces:
  - `scanAll(opts: { root, skip: string[], onBatch: (rows: FileRow[]) => void, onProgress: (p: {seen:number}) => void, signal: AbortSignal }): Promise<{files:number, dirs:number, skipped:number}>`
  - `SKIP_DIRS: string[]` —— `Windows`、`ProgramData`、`$Recycle.Bin`、`System Volume Information`、`AppData`（仅不深挖，仍记条目）

- [ ] **Step 1: 写失败测试（含 Review Focus #3、#5）**

```ts
it('跳过 junction 不死循环', () => { /* 造 a/link -> a，断言 2 秒内结束 */ })
it('无权限目录不中断扫描', () => { /* 造 chmod 000 目录，断言 skipped+1 且继续 */ })
it('超长路径 300 字符不抛错', () => { /* 断言该行入库 */ })
it('每 5000 行回调一次 onBatch', () => { /* 数回调次数 */ })
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run src/main/scanner`
Expected: FAIL

- [ ] **Step 3: 实现**

用 `fs.promises.opendir` 逐层读，8 个并发队列；`lstat` 判断 `isSymbolicLink()` 则跳过且不递归。
所有 `EPERM`/`EACCES` 计入 `skipped` 并继续。worker 线程里跑，主进程只收 batch。

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run src/main/scanner`
Expected: PASS（4 条）

- [ ] **Step 5: 提交**

```
feat: 全盘扫描 worker，跳 reparse point、容忍无权限、300 字符路径可用

验证: 4 条用例通过（含 junction 不死循环与 chmod 000 不中断）
```

---

### Task 7: 增量监听与首扫期可搜（Review Focus #4）

**Files:**
- Create: `src/main/scanner/incremental.ts`、`src/main/indexer.ts`
- Test: `src/main/scanner/__tests__/incremental.test.ts`

**Interfaces:**
- Consumes: `scanAll`、`upsertFiles`
- Produces: `startIndexer(deps): Promise<void>`；`getIndexState(): { phase: 'scanning'|'ready', seen: number }`；`bus.emit('index:progress', state)`

- [ ] **Step 1: 写失败测试**

```ts
it('首扫未完成时搜索返回部分结果且 phase=scanning', () => { /* 扫 50 个文件后立即 search，断言命中数>0 且 phase 正确 */ })
it('新建文件 2 秒内可被搜到', () => { /* 建文件，等待 <=2000ms，断言命中 */ })
it('同一路径高频改动只触发一次写入', () => { /* 500ms 去抖 */ })
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run src/main/scanner/__tests__/incremental.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现**

`indexer` 先起首扫（分批 `upsertFiles`，每批后发进度），同时开放搜索；
`fs.watch(dir, {recursive:true})` 配 500 ms 去抖写库；watch 抛错则降级为 60 s 定时补扫。

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run src/main/scanner/__tests__/incremental.test.ts`
Expected: PASS（3 条）

- [ ] **Step 5: 提交**

```
feat: 增量索引与首扫期可搜，500ms 去抖，watch 失效降级定时补扫

验证: 3 条用例通过；首扫中搜索有结果且 phase=scanning
```

---

### Task 8: IPC 契约与 preload 桥

**Files:**
- Create: `src/shared/ipc.ts`、`src/preload/index.ts`、`src/main/ipc.ts`
- Test: `src/shared/__tests__/ipc.test.ts`

**Interfaces:**
- Produces: 通道常量与 `window.api`
  - `api.search(q: string): Promise<SearchHit[]>`
  - `api.open(path: string): Promise<void>`
  - `api.reveal(path: string): Promise<void>`
  - `api.listDir(path: string): Promise<FileRow[]>`
  - `api.getIndexState(): Promise<IndexState>`
  - `api.theme.set(v): Promise<void>` / `api.theme.onChange(cb)`
  - `api.onIndexProgress(cb): () => void`

- [ ] **Step 1: 写失败测试**

```ts
it('preload 暴露的键与 ipc.ts 常量一一对应', () => { /* 断言无遗漏、无多余 */ })
it('渲染进程无法直接 require electron', () => { /* 断言 window.require === undefined */ })
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run src/shared/__tests__/ipc.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现**

`contextBridge.exposeInMainWorld('api', ...)`，只暴露白名单函数；主进程 `ipcMain.handle` 逐个实现并**全部走参数校验**（`q` 长度上限 200、`path` 必须经 `assertWritable` 之外的只读校验 `assertReadable`）。

- [ ] **Step 4: 运行确认通过**

Run: `npx vitest run src/shared/__tests__/ipc.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```
feat: IPC 白名单契约与 preload 桥，渲染进程无 node 权限

验证: 2 条用例通过；window.require === undefined
```

---

### Task 9: 主窗口与布局骨架（Mica）

**Files:**
- Create: `src/main/windows/main.ts`、`src/renderer/App.tsx`、`src/renderer/components/TitleBar.tsx`、`src/renderer/components/Sidebar.tsx`
- Test: `tests/e2e/main-window.spec.ts`

**Interfaces:**
- Consumes: Task 1/2/8
- Produces: 三页签路由 `browse | organize | settings`；主窗口 `1600×900`、最小 `1100×720`

- [ ] **Step 1: 写失败测试**

```ts
test('主窗口以 mica 材质启动且无系统标题栏', async ({ page }) => { /* 断言 titleBarOverlay 存在、三页签可见 */ })
test('1100px 宽下无横向滚动条', async ({ page }) => { /* document.scrollingElement.scrollWidth <= clientWidth */ })
```

- [ ] **Step 2: 运行确认失败**

Run: `npx playwright test tests/e2e/main-window.spec.ts`
Expected: FAIL

- [ ] **Step 3: 实现**

`BrowserWindow({ width:1600, height:900, minWidth:1100, minHeight:720, backgroundColor: '#00000000', backgroundMaterial:'mica', titleBarStyle:'hidden', titleBarOverlay:{ color:'#00000000', symbolColor:'var-ish' } })`。
渲染层三栏：TitleBar（拖拽区 `-webkit-app-region: drag`）/ Sidebar / Content。

- [ ] **Step 4: 运行确认通过**

Run: `npx playwright test tests/e2e/main-window.spec.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```
feat: 主窗口 Mica 材质与隐藏标题栏，三页签骨架

验证: Playwright 2 条通过；125% 缩放手动核对 1px 描边不消失
```

---

### Task 10: 浏览页（位置树 + 卡片墙 + 列表）

**Files:**
- Create: `src/renderer/pages/Browse.tsx`、`src/renderer/components/FileCard.tsx`、`src/renderer/components/LocationTree.tsx`、`src/renderer/components/StateViews.tsx`
- Test: `tests/e2e/browse.spec.ts`

**Interfaces:**
- Consumes: `api.listDir`、`api.search`
- Produces: `<FileCard hit>` 6 态可交互；`<StateViews.Empty|Loading|Error>`

- [ ] **Step 1: 写失败测试**

```ts
test('空目录显示空状态文案与引导，不是白屏', async ({ page }) => {})
test('索引中显示骨架屏而非转圈', async ({ page }) => {})
test('卡片 hover 上浮 2px、focus-visible 有 2px 焦点环', async ({ page }) => {})
test('4 列布局，窗口 <1100 降 3 列，<840 降 2 列', async ({ page }) => {})
```

- [ ] **Step 2: 运行确认失败**

Run: `npx playwright test tests/e2e/browse.spec.ts`
Expected: FAIL

- [ ] **Step 3: 实现**

位置树读索引里的顶层节点；卡片墙 `grid-template-columns: repeat(auto-fill, minmax(220px, 1fr))`；
三种 `StateViews` 各自独立组件，**不允许**用同一个 div 换文案糊弄。

- [ ] **Step 4: 运行确认通过**

Run: `npx playwright test tests/e2e/browse.spec.ts`
Expected: PASS（4 条）

- [ ] **Step 5: 提交**

```
feat: 浏览页位置树/卡片墙/列表切换，空/加载/错误三态齐备

验证: Playwright 4 条通过（含三档列宽与焦点环）
```

---

### Task 11: 搜索、键盘导航与打开（Review Focus #1）

**Files:**
- Create: `src/renderer/components/SearchBar.tsx`、`src/renderer/components/ResultList.tsx`、`src/main/open.ts`
- Test: `tests/e2e/search.spec.ts`、`src/main/__tests__/open.test.ts`

**Interfaces:**
- Consumes: `api.search`、`api.open`、`api.reveal`
- Produces: `openPath(p: string): Promise<void>`——目录用 `shell.openPath`、`exe/lnk` 用 `shell.openPath`、失败抛带 errno 的错误

- [ ] **Step 1: 写失败测试（含 Review Focus #1）**

```ts
it('打开含中文与空格与 # 的路径成功', async () => {})
it('打开 300 字符超长路径成功', async () => {})
it('路径不存在时抛出可读错误而非静默失败', async () => {})
// e2e
test('↑↓ 选择、Enter 打开、Esc 清空、Ctrl+Enter 定位到文件夹', async ({ page }) => {})
test('输入即搜，首字符到结果 < 50ms', async ({ page }) => {})
```

- [ ] **Step 2: 运行确认失败**

Run: `npx vitest run src/main/__tests__/open.test.ts && npx playwright test tests/e2e/search.spec.ts`
Expected: FAIL

- [ ] **Step 3: 实现**

`openPath` 前先 `fs.stat` 确认存在；`shell.openPath` 返回非空字符串则视为失败并抛出。
搜索结果行展示：完整文件名（允许两行换行，不截断成 `…`）+ 所在文件夹 + 修改日期。

- [ ] **Step 4: 运行确认通过**

Run: 同 Step 2
Expected: 全部 PASS

- [ ] **Step 5: 提交**

```
feat: 搜索与键盘导航，中文/空格/超长路径均可打开

验证: vitest 3 条 + Playwright 2 条通过；性能打点 p95 写入 commit message
```

---

### Task 12: 托盘、单实例与全局快捷键

**Files:**
- Create: `src/main/tray.ts`、`src/main/shortcuts.ts`
- Test: `tests/e2e/tray.spec.ts`

**Interfaces:**
- Produces: `createTray()`、`registerShortcuts()`；`Ctrl+Shift+Space` 唤起主界面、`Ctrl+Shift+D` 显隐小窗（M1 小窗先占位）

- [ ] **Step 1: 写失败测试**

```ts
test('第二次启动只激活已有窗口，不新开实例', async () => {})
test('托盘菜单含 4 项：打开主界面/显隐小窗/暂停收纳(禁用)/退出', async () => {})
```

- [ ] **Step 2: 运行确认失败**

Run: `npx playwright test tests/e2e/tray.spec.ts`
Expected: FAIL

- [ ] **Step 3: 实现**

`app.requestSingleInstanceLock()`；`globalShortcut.register` 失败（被占用）时不崩溃，降级并在设置页提示「快捷键被占用」。

- [ ] **Step 4: 运行确认通过**

Run: `npx playwright test tests/e2e/tray.spec.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```
feat: 托盘与单实例锁，快捷键冲突时降级并提示

验证: Playwright 2 条通过
```

---

### Task 13: 设置页

**Files:**
- Create: `src/renderer/pages/Settings.tsx`、`src/renderer/components/Switch.tsx`、`src/renderer/components/Segmented.tsx`
- Test: `tests/e2e/settings.spec.ts`

**Interfaces:**
- Consumes: `api.theme.set`、`getSetting/setSetting`
- Produces: 设置项——主题三档、减少动效、索引范围、快捷键展示、收纳开关（禁用并标「M2 支持」）、「彻底清除」（禁用并标「M2 支持」）

- [ ] **Step 1: 写失败测试**

```ts
test('切深色后所有页面即时变深，不重启', async ({ page }) => {})
test('未实现功能显示为禁用并带说明，不是可点的假按钮', async ({ page }) => {})
test('设置重启后保持', async ({ page }) => {})
```

- [ ] **Step 2: 运行确认失败**

Run: `npx playwright test tests/e2e/settings.spec.ts`
Expected: FAIL

- [ ] **Step 3: 实现**

`Segmented` 三档控件需 6 态齐备；禁用项用 `aria-disabled` + 说明文案，**不渲染成可点按钮**。

- [ ] **Step 4: 运行确认通过**

Run: `npx playwright test tests/e2e/settings.spec.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```
feat: 设置页三档主题/减少动效/索引范围，未实现项显式禁用

验证: Playwright 3 条通过；冷启动后设置保持
```

---

### Task 14: 端到端联调与性能收口

**Files:**
- Create: `scripts/bench.ts`、`tests/e2e/acceptance.spec.ts`
- Modify: `docs/superpowers/specs/2026-11-27-desktop-workstation-design.md`（回填实测值）

**Interfaces:**
- Consumes: 全部前序任务

- [ ] **Step 1: 写验收测试**

```ts
test('首扫 650,300 条目 < 30s', async () => {})
test('搜索 p95 < 50ms（10000 行样本）', async () => {})
test('主界面首屏 < 800ms', async () => {})
test('常驻内存 < 300MB', async () => {})
test('断网环境下全功能可用（无任何外连）', async () => {})
```

- [ ] **Step 2: 运行确认失败**

Run: `npx playwright test tests/e2e/acceptance.spec.ts`
Expected: FAIL 或数值不达标

- [ ] **Step 3: 按实测数据调优**（批量大小、并发度、FTS 预热、卡片虚拟滚动）

- [ ] **Step 4: 运行确认全部达标**

Run: 同 Step 2
Expected: 5 条全 PASS，实测值回填规格附录 A

- [ ] **Step 5: 提交**

```
perf: 收口四项硬指标，实测值回填规格

验证: 5 条验收全通过，数值：首扫 Xs / p95 Xms / 首屏 Xms / 内存 XMB
```

---

## 交付物检查（M1 完成时）

- [ ] 双击安装包能装、能卸；卸载后 `C:\Users\<用户名>\DeskStation` 与源码目录完好（对应原则五，M1 先验目录不被删）
- [ ] 桩测试：桌面放一个 `ZZTEST-` 文件，确认**没有任何程序去动它**（M1 无收纳，这是「不写用户文件」的反向证明）
- [ ] 断网可用、无外连
- [ ] 125% 缩放下界面不错位
- [ ] 三档主题 + 减少动效 全组合各走一遍
- [ ] 我本人连续使用 30 分钟，记录所有卡顿/无反馈/看不懂的地方并修复
