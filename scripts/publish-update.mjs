/**
 * 发布更新。
 *
 * 用法：
 *   node scripts/publish-update.mjs --notes "这次改了什么"
 *   node scripts/publish-update.mjs --base https://example.com/ds --notes "..."   # 顺便把地址烧进包
 *   node scripts/publish-update.mjs --no-bake                                       # 只生成文件，不改 package.json
 *
 * 做三件事：
 *   1) 把当前版本安装包复制成「桌面工作站-测试版-<版本>.exe」，放进 release/update-publish/
 *   2) 生成 latest.json（版本号 / 说明 / 文件名，给了 --base 就带上下载直链）
 *   3) 给了 --base 时把 package.json 的 updateUrl 写成 <base>/latest.json
 *      —— 这样下一次打包出的程序「联网就能更新」，用户不用去设置里填地址
 *
 * 上传只需要把 release/update-publish/ 里的两个文件传到那个地址即可。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const getArg = (name) => {
  const i = args.indexOf('--' + name)
  return i >= 0 ? (args[i + 1] ?? '') : ''
}
const has = (name) => args.includes('--' + name)

const pkgPath = 'package.json'
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
const version = pkg.version
const notes = getArg('notes') || `${version} 版本更新`
const base = getArg('base').replace(/\/+$/, '')

const setup = join('release', `DeskStation-Setup-${version}.exe`)
if (!existsSync(setup)) {
  console.error(`找不到安装包 ${setup}。先跑 npm run dist。`)
  process.exit(1)
}

const outDir = join('release', 'update-publish')
mkdirSync(outDir, { recursive: true })

const fileName = `桌面工作站-测试版-${version}.exe`
copyFileSync(setup, join(outDir, fileName))
console.log(`[1/3] 安装包已复制：${join(outDir, fileName)}（${Math.round(statSync(setup).size / 1024 / 1024)} MB）`)

const manifest = { version, notes, file: fileName, publishedAt: new Date().toISOString().slice(0, 10) }
if (base) manifest.url = `${base}/${encodeURIComponent(fileName)}`
writeFileSync(join(outDir, 'latest.json'), JSON.stringify(manifest, null, 2), 'utf8')
console.log(`[2/3] 清单已生成：${join(outDir, 'latest.json')}`)

if (base && !has('no-bake')) {
  pkg.updateUrl = `${base}/latest.json`
  writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
  console.log(`[3/3] 已写入 package.json 的 updateUrl = ${pkg.updateUrl}`)
  console.log('      重新打包后，装到别人电脑上就能直接联网检查更新（无需设置）')
} else {
  console.log('[3/3] 跳过「烧地址」：本次只生成待上传文件')
}

console.log(`
上传这两样东西到同一个目录（顺序无所谓）：
  ${fileName}
  latest.json
然后把该目录的地址填进「设置 → 关于与致谢 → 更新源地址」，或打包时用 --base 预先烧进去。

当前 release/update-publish/ 内容：
${readdirSync(outDir)
  .map((f) => '  · ' + f)
  .join('\n')}
`)
