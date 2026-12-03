// 起一个静态文件服务，模拟「公网更新源」：node scripts/serve-updates.mjs 8791
import { createServer } from 'node:http'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { join, extname, normalize } from 'node:path'

const port = Number(process.argv[2] ?? 8791)
const root = join(process.cwd(), 'release', 'update-publish')
const MIME = {
  '.json': 'application/json; charset=utf-8',
  '.exe': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
}

const server = createServer((req, res) => {
  const url = decodeURIComponent((req.url ?? '/').split('?')[0])
  const rel = normalize(url).replace(/^([/\\])+/, '')
  const file = join(root, rel || 'latest.json')
  if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found')
    return
  }
  const stat = statSync(file)
  res.writeHead(200, {
    'content-type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
    'content-length': stat.size,
  })
  createReadStream(file).pipe(res)
})

server.listen(port, '127.0.0.1', () => {
  console.log(`更新源已启动: http://127.0.0.1:${port}/latest.json  (根目录 ${root})`)
})
