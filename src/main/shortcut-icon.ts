import { app, shell } from 'electron'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 让桌面/开始菜单的快捷方式永远显示当前的图标。
 *
 * 背景：快捷方式原来是「exe 路径 + 索引 0」。Windows 的图标缓存按这个键存，
 * 升级替换 exe 之后缓存不一定失效 —— 用户看到的就是「装完还是旧图标」。
 * 实测跑 ie4uinit -show 也不一定立刻生效。
 *
 * 做法：把图标复制成「内容哈希命名」的文件（icon-<hash8>.ico），再把快捷方式
 * 的 IconLocation 指过去。图标一变哈希就变 → 缓存键就是新的 → 必然重画。
 * 旧的哈希文件顺手清掉，不留垃圾。
 *
 * 只在打包环境生效：开发时没有稳定的安装目录，也不该去改用户快捷方式。
 */
export function ensureShortcutIcon(installDir: string, iconSource: string): { ok: boolean; icon?: string; note?: string } {
  if (!app.isPackaged) return { ok: false, note: '开发环境跳过' }
  try {
    if (!existsSync(iconSource)) return { ok: false, note: '安装包里没有 icon.ico' }

    const buf = readFileSync(iconSource)
    const hash = createHash('sha1').update(buf).digest('hex').slice(0, 8)
    const resources = join(installDir, 'resources')
    mkdirSync(resources, { recursive: true })
    const iconFile = join(resources, `icon-${hash}.ico`)
    if (!existsSync(iconFile)) copyFileSync(iconSource, iconFile)

    // 清掉旧哈希文件（保留当前这个）
    for (const f of readdirSync(resources)) {
      if (/^icon-[0-9a-f]{8}\.ico$/.test(f) && join(resources, f) !== iconFile) {
        rmSync(join(resources, f), { force: true })
      }
    }

    const exe = process.execPath
    const targets = [
      join(process.env['USERPROFILE'] ?? '', 'Desktop', '桌面工作站.lnk'),
      join(process.env['APPDATA'] ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', '桌面工作站.lnk'),
      join(process.env['PUBLIC'] ?? 'C:\\Users\\Public', 'Desktop', '桌面工作站.lnk'),
    ]

    let updated = 0
    for (const lnk of targets) {
      if (!existsSync(lnk)) continue
      try {
        const cur = shell.readShortcutLink(lnk)
        // 只动指向本程序的快捷方式，别碰用户自己的东西
        if ((cur.target ?? '').toLowerCase() !== exe.toLowerCase()) continue
        if ((cur.icon ?? '').toLowerCase() === iconFile.toLowerCase() && cur.iconIndex === 0) continue
        shell.writeShortcutLink(lnk, 'update', { target: cur.target, icon: iconFile, iconIndex: 0 })
        updated += 1
      } catch {
        /* 单个快捷方式失败不影响别的 */
      }
    }
    return { ok: true, icon: iconFile, note: `更新了 ${updated} 个快捷方式` }
  } catch (e) {
    return { ok: false, note: String(e) }
  }
}
