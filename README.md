# DeskStation · 桌面管理工作站

一个只做一件事的 Windows 桌面工具：**把桌面收干净，且永远能退回去。**

桌面上的文件、文件夹、快捷方式，一键收进「收纳箱」；每个被搬走的文件都记着它原来在哪，可以单独还原，也可以一键全部放回原位。全盘搜索是只读的——只读路径与元数据，从不打开文件内容。

> 目标用户是"桌面永远堆满、但不敢乱动"的人。所以设计上的第一原则是：**不做不可逆的事。**

![浏览界面](site/assets/app-browse.png)

---

## 它做什么

| 功能 | 说明 |
|---|---|
| **桌面收纳** | 桌面文件移入收纳箱，按类型分组（文档/图片/软件/压缩包…）；支持自动、手动、只整理某一类 |
| **收纳箱可撤销** | 逐个还原或全部还原，还原记录逐条留档，被占用的文件会跳过并说明原因 |
| **全盘搜索** | 只读索引（路径 + 元数据），不读文件内容；支持文件名与应用名 |
| **贴边小窗** | 常用软件与文件夹钉在屏幕边缘，悬停展开、移开收起 |
| **今日待办** | 独立小窗，优先级用颜色区分 |
| **多收纳箱** | 可以建多个收纳箱，各自命名与位置，随时切换 |

## 它不做什么

这四条是硬约束，写在代码的启动检查里，不是宣传语：

1. **不上传任何内容** —— 索引、收纳记录、待办都只存在本机 SQLite 里。程序里唯一的联网动作是「检查更新」，而且只请求你自己配置的更新源，未配置就完全离线。
2. **不改你的文件内容** —— 全盘索引只走元数据；整理桌面＝移动到收纳箱，路径与来源都留档。
3. **卸载不删数据** —— 卸载只移除程序本体，`%USERPROFILE%\DeskStation` 里的收纳箱与记录一律保留，并在卸载前提示位置。
4. **不弹广告、不驻留偷跑** —— 只有托盘一个图标；索引在你不用电脑时才跑。

## 技术栈

- **Electron 45** + **React 19** + **TypeScript**，`electron-vite` 构建
- 数据层：`node:sqlite`（Electron 内置，无需原生模块编译）
- 打包：electron-builder（NSIS 安装包，支持自定义安装目录与卸载前备份）
- 无运行时第三方依赖（`dependencies` 为空）

## 开发

需要 **Node.js ≥ 24**（用到 `node:sqlite`，Node 22 需加 `--experimental-sqlite` 标志）和 Windows（本工具依赖桌面/资源管理器行为）。

```bash
git clone <this-repo>
cd deskstation
npm install

npm run dev      # 开发模式，热更新
npm test         # 单元测试（vitest）
npm run build    # 只构建，产物在 out/
npm start        # 预览构建结果
```

## 打包

```bash
npm run dist
```

产物在 `release/`：

- `win-unpacked/` —— 免安装目录版
- `DeskStation-Setup-<version>.exe` —— NSIS 安装包

构建前请确认没有正在运行的实例，否则 `release/win-unpacked/resources/app.asar` 会被占用（`EBUSY`）。

## 目录结构

```
src/
  main/         主进程：窗口、托盘、索引、收纳、更新、IPC
  preload/      contextBridge 暴露给渲染进程的 API
  renderer/     React 界面（pages / components）
site/           官网（纯静态，可直接丢到任意托管）
scripts/        构建、图标、发布、e2e 与若干排查脚本
deploy/         自建服务器上线官网的 Nginx 配置
docs/           设计与部署文档
build/          electron-builder 资源（图标等）
```

## 数据在哪

| 内容 | 位置 |
|---|---|
| 索引库 | `%USERPROFILE%\DeskStation\data\index.db` |
| 收纳箱 | `%USERPROFILE%\DeskStation\inbox` |
| 更新包 | `%USERPROFILE%\DeskStation\data\updates` |

这些都在本机，不随仓库分发。

## 已知限制

- **仅 Windows**：大量逻辑依赖 Windows 的资源管理器、快捷方式与桌面行为。
- **非管理员运行**：安装到用户目录，不改系统级设置。
- 首次全盘索引需要几分钟（按盘符内容量），之后增量更新。

## 许可证

[MIT](LICENSE)
