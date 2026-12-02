# 桌面管理工作站 DeskStation — 进度台账

> **这个文件的作用**：DSH 的对话上下文会被自动压缩，压缩后细节会丢。
> 代码不会丢（112 个 git 存档 + git bundle 备份），但「为什么这么做」「踩过什么坑」只在对话里。
> 所以每次开工/收工都把状态写到这里。**新会话第一件事就是读这个文件，然后就能无缝接手。**

最后更新：2026-12-02 · 版本 **0.1.83** · git `db70d10`（存档 112）

---

## 一、这个项目是什么

Windows 桌面整理工具（Electron）。核心能力：

- 把桌面上杂乱的图标**自动归类**收进「收纳箱」（可一键还原）
- 主窗口：浏览文件系统、搜索索引、整理/还原记录
- 小窗（mini window）：常驻置顶的小面板 —— 文件面板、待办面板、软件快捷方式、分类面板
- 托盘常驻

**三层目录严格分离**（这是用户最在意的原则）：

| 层 | 位置 | 说明 |
|---|---|---|
| 源码 | `C:\Users\<用户名>\Desktop\桌面管理工作站 V1.0` | 开发用 |
| 程序 | `%LOCALAPPDATA%\Programs\DeskStation` | 安装位置，卸载只删这里 |
| 用户数据 | `C:\Users\<用户名>\DeskStation`（库 `data\index.db`） | **卸载绝不删** |

---

## 二、当前状态（2026-12-02 实测）

| 项 | 值 |
|---|---|
| 版本 | `package.json` **0.1.83** |
| git HEAD | `db70d10 存档 112: 0.1.83；去掉…重复的「去浏览页挑要显示的软件」` |
| 最新 tag | `m1-v0183`（共 74 个 tag） |
| 未提交改动 | **0 项**（工作区干净） |
| 已安装版本 | **0.1.83，能正常运行**（实测 6 个进程、窗口标题「桌面工作站」） |
| 桌面 | 41 项 |
| 收纳箱 | 0 项 |
| 索引库 | 80.9 MB |
| git bundle 存档 | 5 个（`%USERPROFILE%\DeskStation-backups`） |
| `release` | 582 MB（5 个安装包） |
| e2e 测试脚本 | 74 个 |
| 机器开机时长 | **384 小时**（⚠️ 见「七、环境陷阱」） |

**机器**：Win11 · i5-12600KF · 32 GB · 1920×1080 缩放 1 · workArea `{0,0,1920,1032}` · 用户**非管理员**

---

## 三、已完成且已验证的功能

> 「已验证」= 有实测数据撑着，不是"代码写了就算"

### 收纳 / 还原
- 桌面按规则归类进收纳箱，账本记录（`moves` 表）
- 一键还原（`organize.undoAll()`），支持同名冲突改名 `名字 (还原 N).ext`
- 系统图标（此电脑/回收站/网络/控制面板/用户文件夹）可收纳 —— 走注册表 `HKCU\...\HideDesktopIcons\NewStartPanel`，值 `1`=隐藏 `0`=显示，改完要 `SHChangeNotify(SHCNE_ASSOCCHANGED)`
- 系统图标显示**真实图标**（`ShellGlyph.tsx` 手绘 SVG），不再是蓝色文件夹

> 系统图标 CLSID（踩过拼写错误，已修正）：
> - 此电脑 `{20D04FE0-3AEA-1069-A2D8-08002B30309D}`
> - 回收站 `{645FF040-5081-101B-9F08-00AA002F954E}`
> - 网络 `{F02C1A0D-BE21-4350-88B0-7367FC96EF3C}`
> - 控制面板 `{5399E694-6CE5-4D6C-8FCE-1D8870FDCBA0}`
> - 用户文件夹 `{59031A47-3F72-44A7-89C5-5595FE6B30EE}`

### 小窗
- 贴靠四边、自动收起/展开（迟滞：展开停留 180ms、离开 24px 且持续 260ms 才收）
- 拖动（`draggingKeys` 已改成带 10s 超时的 Map，防状态泄漏）
- 缩放（带最小/最大值钳制）
- **钉住（pin）语义 = 永不自动收起**；**收纳（autoHide）= 鼠标离开就收起** —— 两者**互斥**，开收纳会自动解钉住
- 软件快捷方式可固定到小窗（`mini:pickAndPin`）
- 右键菜单统一组件 `MiniMenu.tsx`（按光标定位、边界钳制、阻止事件冒泡）

### 搜索 / 索引
- `node:sqlite` + FTS5，pragmas 已调优（WAL / synchronous=NORMAL / cache 64MB / mmap 256MB / temp_store=MEMORY）
- 扫描并发自适应：`cores<=4 || ram<8GB` → 2，否则 4（可用 `DS_SCAN_CONCURRENCY` 覆盖）
- **噪声目录不递归**：`node_modules .vite .git .cache dist release __pycache__ .next .nuxt target build`
- 查询层也过滤噪声（`NOISE_PATH_SQL` + `inHiddenToolDir()`），「最近动过」不再被构建产物淹没
- FTS 追赶改成 3s 防抖（`scheduleCatchUpFts`），不再每次刷新都全量补

### 界面
- 新手引导（首装高亮 9 步，看过后不再显示）
- 亮/暗主题；**动画期间换成实心背景**（避免毛玻璃 `backdrop-filter` 每帧重算导致掉帧）
- 小窗动画 260ms easeOutCubic，`maxStep = max(8, travel/6)` 防止一步跳完
- 窄窗口工具栏自动换行不重叠（1400/1200/1040/960 四档实测 0 重叠）

### 性能 / 磁盘
- 图标缓存按内存自适应：RAM<8GB → 300，否则 800
- 内存守卫：5 分钟检查，700MB 警告 / 1200MB 强回收
- 小窗悬停监视不再每 120ms 查 3 次 SQLite（改成事件驱动）

---

## 四、未完成 / 未解决

### 🔴 1. 「重装即新机」五条规则（用户明确要求，**最重要的待办**）

用户原话：

> 「每次重新安装就相当于安了一台新电脑，就应当以全新形态来开展软件，小窗都是默认关闭，主题胃下面浅色，默认给新手引导，并且上次安装的数据可选择软件数据是否保存喝删除，用户数据千万不能删除」

需求拆解 + 我设计好的方案：

| # | 需求 | 实现方式 |
|---|---|---|
| 1 | 重装 = 新电脑 | 库里存 `lastRunVersion`，与 `app.getVersion()` 比对；不同 = 新装 |
| 2 | 小窗默认全关 | 新装时 `createMini()` 不 show 任何小窗（待办/文件/文件夹都不恢复） |
| 3 | 主题默认浅色 | `DEFAULT_SETTINGS.theme = 'light'`（现在是 `'system'`） |
| 4 | 默认给新手引导 | 清 `tourDone` |
| 5 | 数据去留**由用户选** | 清 `freshAskedAt` → 欢迎框出现，问「继续用原有数据 / 以全新状态开始」 |
| 6 | **用户文件绝不删** | 只重置**设置项**，不动索引记录、更不动磁盘文件 |

**踩过的坑**：上一轮实现到一半，发现**测试沙盒每次都是新数据目录 → 天然被判成新装 → 几十套依赖小窗的用例全挂**。
解决方案（已想好未落地）：给测试开关 `DS_SKIP_FIRST_RUN=1` 时跳过整套新装重置；真正验证新装流程的 `e2e-first-run.mjs` 用 `0` 走真实路径。

代码已回退，**这个功能目前是零**。

### 🟡 2. `e2e-mini-resize-cat.mjs` 失败

断言「拖标题栏真的移动了」只生效第一步（`700,260 → 670,286`，即只移动 30px）。
**已排除**：`mini:moveTo` 无守卫、测试事件 `buttons=1` 正确、该段前已 `setDockEdge('none')`（不是贴靠/悬停干扰）。
**未定位**。不要为了让它过而放宽断言。

### 🟡 3. 全量测试从未一次全绿

74 个 e2e 套件。历史最好成绩 58/63（后来脚本数量增加）。旋转式失败，单独跑都能过，怀疑是真实鼠标类套件受环境干扰。

### 🟡 4. 用户真实桌面曾被自发整理（根因未明）

历史事故：桌面 41 项 → 8 项（文件被搬进收纳箱），发生过多次。每次都用 `undoAll()` 还原成功（`failed: 0`）。
- 已排除：NSIS 安装器（受控实验证明安装既不搬文件也不启动程序）、`organizeMode` 开关（键根本不存在）
- **已定位到一次具体来源**：`e2e-shell-icons.mjs` 执行 `loc:organize('desktop', 全部候选)`（= 全选整理）
- **已加固**：该套件开头加沙盒硬检查 —— `paths.desktop` 不在 `DESKSTATION_DATA` 之下就 `exit(2)`
- 仍需：**`applyOrganize` 加 `userInitiated` 硬闸门**（非用户点击不得执行整理）

---

## 五、用户原则（红线，任何改动都不能违反）

1. **绝不删除/移动用户的重要文件**。整理只能进收纳箱，必须可还原。
2. **卸载只删软件本体**，不能带走用户文件。
3. **必须留底** —— 源码、安装包、存档都要有。
4. **每一步都要真测试，不能跳步、不能降低标准去「让它过」**。
5. **诚实报告**：没修好就说没修好，不要粉饰。
6. 不擅自撤销用户自己的操作。

---

## 六、交付流程（每次发版的固定动作）

```powershell
# 0) 环境准备（git 不在 PATH，node 要显式加）
$env:PATH = "C:\Program Files\nodejs;" + $env:PATH
Remove-Item Env:\ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
$env:ELECTRON_BUILDER_BINARIES_MIRROR = "https://npmmirror.com/mirrors/electron-builder-binaries/"
Set-Location 'C:\Users\<用户名>\Desktop\桌面管理工作站 V1.0'
Get-Process DeskStation, electron -ErrorAction SilentlyContinue | Stop-Process -Force

# 1) 改版本号 → 类型检查 → 单测
# 2) 打包（dist 已串联 archive.mjs：自动存档 + 更新桌面「最新安装包」）
npm run dist

# 3) 安装验证（详见「七、环境陷阱」第 2 条）
# 4) 提交（必须 -F 文件，中文用 -m 会乱码）
git add -A
git diff --cached --name-only | Where-Object { $_ -like 'node_modules/*' }   # 必须 0
git commit -F "$env:TEMP\msgN.txt"
git tag m1-v0XXX
```

**`npm run dist` 会自动做三件事**（`scripts/archive.mjs`）：

1. `git bundle --all` → `%USERPROFILE%\DeskStation-backups\source-<版本>-<时间戳>.bundle`
   并立刻 `git bundle verify` 自检
2. 只保留最近 10 个存档
3. 把最新安装包复制到桌面 **`桌面工作站-安装包-<版本号>.exe`**（**按版本命名**，如 `桌面工作站-安装包-0.1.83.exe`；同时清掉桌面上旧版本的同类文件，但绝不碰用户自己命名的「测试版」等）

**git 提交注意**：
- `git` 在 `C:\Program Files\Git\cmd\git.exe`，**不在 PATH**（子进程 `spawn('git')` 会 ENOENT）
- 中文提交信息必须 `git commit -F 文件`，内联 `-m` 会乱码
- 提交前确认 `node_modules` 没被 `add` 进去

---

## 七、环境陷阱（血泪教训，务必先读）

### 1. 不要用 `-Encoding ASCII` 写批处理 ⚠️

项目路径含中文（`桌面管理工作站 V1.0`）。用 ASCII 编码写 `.bat` 会把路径变成乱码
（`妗岄潰绠＄悊宸ヤ綔绔?`），导致 `cd` 失败、数据库打不开，**看起来像软件崩了**。

**真实事故**：我因此误判「软件启动不了」，白折腾了很久。
真错误是 `Error: unable to open database file`，因为 cwd 被毁了。

→ 要么用 `-Encoding UTF8`/`Default`，要么**根本不用 bat**（`Start-Process -FilePath ... -WorkingDirectory ...`）。

### 2. 静默安装 `/S` 会卡死 ⚠️

根因：`build\installer.nsh` 的 `customUnInstall` 里无条件 `xcopy` 整个收纳箱到桌面。
升级时 NSIS 会先跑旧卸载器 → 收纳箱若有几 GB 就卡十分钟以上。

已修：先探测收纳箱，**空则跳过**备份与还原。

另外：注册表残留卸载项指向已删除的卸载器，也会让安装器卡住 → 安装前清理
`HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\*`（按 DisplayName 匹配 DeskStation）。

**最省事的验证方式**：`release\win-unpacked\*` 直接复制到 `%LOCALAPPDATA%\Programs\DeskStation`
（内容和安装器写入的一致，18 项），然后启动。

### 3. 机器长期不重启 → Electron 启停异常 ⚠️

现象：`DeskStation.exe` 启动后 1~2 秒以退出码 **0** 静默退出，无窗口无日志；
dev 模式退出码 `-2147483645`（`0x80000003` STATUS_BREAKPOINT）。

**这多半不是软件坏了**。实测已排除：Electron dist 完整性（238.8MB exe + 55 locales + DLL 齐）、源码、userData 损坏、MOTW 标记、磁盘空间。

已在**开机 382 小时**的机器上遇到（当天几百次 Electron 启停/强杀后）。**重启即恢复**。
遇到这个现象先重启，不要在代码里瞎找。

### 4. 测试绝不能杀用户正在运行的软件 ⚠️

`scripts/run-all-tests.mjs` 曾经 `taskkill /IM DeskStation.exe /F` → 用户看到半渲染、关不掉的窗口。
**现在只杀 `electron.exe`，绝不杀 `DeskStation.exe`**。改这个文件时务必保持。

### 5. NSIS 里反斜杠和字符计数 ⚠️

`preInit` 曾经这样写（致命）：

```nsis
StrCpy $R0 "$INSTDIR" "" -13          ; 取最后 13 个字符
${If} $R0 != "\\DeskStation"          ; 双反斜杠 + 只有 12 个字符
  StrCpy $INSTDIR "$INSTDIR\\DeskStation"
${EndIf}
```

两个错叠加：比较永远不相等（每次多追加一层）+ `\\` 被当字面双斜杠（拼出坏路径）。
后果：`/S` 静默安装「什么都没装、也没有任何报错」。
**已整段移除**，不要加回来。`${StrFunc}` 放在 `.nsh` 里也编译不过（已验证）。

### 6. 测试沙盒与真实桌面

套件必须通过 `DESKSTATION_DATA` 指向 `%TEMP%\ds-*` 沙盒。
**任何会执行 `loc:organize` 的套件都必须加沙盒硬检查**（参考 `e2e-shell-icons.mjs`），
否则会真的搬走用户桌面文件（已发生过多次，每次都能 `undoAll` 还原）。

### 7. 数据安全自查（每次收工必做）

```powershell
"桌面: $((Get-ChildItem ([Environment]::GetFolderPath('Desktop')) -Force | Measure-Object).Count) 项"
"收纳箱: $((Get-ChildItem "$env:USERPROFILE\DeskStation\inbox" -Force -ErrorAction SilentlyContinue | Measure-Object).Count) 项"
```

桌面基线 **41 项左右**、收纳箱 **0 项**。数字不对立刻 `undoAll()` 还原。

---

## 八、测试体系

- 单测：`npm test`（Vitest，35 个，`src/shared/__tests__/`）
- e2e：Playwright + Electron，74 个脚本在 `scripts/e2e-*.mjs`
- 全量：`node scripts/run-all-tests.mjs [过滤词]`（`ATTEMPTS=1`，`CHUNK=6`）
- 安全全量：`node scripts/run-full-safe.mjs`（跑前跑后快照真实桌面，文件少了自动 `undoAll` 救）

**测试环境变量**：

| 变量 | 作用 |
|---|---|
| `DESKSTATION_DATA` | 数据沙盒目录（必须设） |
| `DS_SKIP_FIRST_RUN=1` | 跳过新手引导/首次询问 |
| `DS_NO_ORGANIZE=1` | 禁止自动整理 |
| `DS_READONLY_UI=1` | 只读界面 |
| `DS_NO_RELAUNCH=1` | 禁止自我重启 |
| `DS_SCAN_CONCURRENCY` | 强制扫描并发 |

**Playwright 注意**：`firstWindow()` 可能返回小窗，要按 URL 选（含 `index.html` 的是主窗口）。
写探针时把结果**写到文件**再读，别依赖 stdout（GUI 子进程输出经常丢）。

---

## 九、下一步（建议优先级）

1. **实现「重装即新机」五条**（需求明确、方案已定，见「四-1」）
2. **给 `applyOrganize` 加 `userInitiated` 硬闸门** —— 治「桌面文件自发被整理」的根本手段
3. 修 `e2e-mini-resize-cat` 拖动断言
4. 全量测试争取一次全绿
5. 清理 `release`（现在 5 个安装包 582MB，可只留最新 2 个）

---

## 十、给新会话的开场白

```
先读 PROGRESS.md，了解项目状态。
当前 0.1.83，git db70d10，桌面 41 项 / 收纳箱 0 项。
下一步做「重装即新机」五条规则。
铁律：不动用户文件、每步真测试、每步 git 存档、诚实报告。
```
