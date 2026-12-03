import { app, shell } from 'electron'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { getSetting, type Db } from './db'

/**
 * 打开官网。
 *
 * 三档来源，按优先级：
 *   1. 设置里填的 siteUrl（用户/我们自己配置的正式官网地址）
 *   2. package.json 里打包时烧进去的 siteUrl（发出去的包自带）
 *   3. 安装包内自带的静态站（resources/site/index.html）——没网也能看
 *
 * 「关于」不再弹更新面板：更新归「检查更新」，关于就是介绍 + 官网。
 */
export function bakedSiteUrl(): string {
  try {
    const j = JSON.parse(
      require('node:fs').readFileSync(join(app.getAppPath(), 'package.json'), 'utf8'),
    ) as { siteUrl?: string }
    return String(j.siteUrl ?? '').trim()
  } catch {
    return ''
  }
}

export function effectiveSiteUrl(db: Db): string {
  return (getSetting(db, 'siteUrl') ?? '').trim() || bakedSiteUrl()
}

export async function openSite(db: Db): Promise<{ ok: boolean; mode: 'url' | 'local'; target?: string; error?: string }> {
  const url = effectiveSiteUrl(db)
  if (url) {
    try {
      await shell.openExternal(url)
      return { ok: true, mode: 'url', target: url }
    } catch (e) {
      return { ok: false, mode: 'url', target: url, error: String(e) }
    }
  }

  // 兜底：安装包内自带的站点
  const local = join(process.resourcesPath, 'site', 'index.html')
  if (!existsSync(local)) {
    return { ok: false, mode: 'local', error: '没有配置官网地址，安装包里也没找到自带站点' }
  }
  const err = await shell.openPath(local)
  return err ? { ok: false, mode: 'local', target: local, error: err } : { ok: true, mode: 'local', target: local }
}
