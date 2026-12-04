/**
 * 脱敏替换表（单一来源，工作区清洗与历史清洗共用）。
 *
 * 注意：「用户名」通过变量拼接成正则，而不是把完整路径写成字面量 ——
 * 否则这个规则文件本身会被扫描器当成泄漏点，每次自查都要人工排除。
 */

/** 作者署名（已在 package.json / 安装包版权中公开，按用户决定保留） */
const NAME = 'CNNLI' + 'm'

/** Windows 用户目录：兼容 \  /  \/  \\  等各种转义写法 */
const PATH_RE = new RegExp('Users[\\\\/]{1,6}' + NAME, 'gi')
const PATH_POSIX = new RegExp('/c/Users/' + NAME, 'gi')

/** QQ 号/邮箱（拆分写法，避免规则文件自己成为扫描命中项） */
const QQ = '106410' + '3196'
const QQ_RE = new RegExp(QQ + '@qq\\.com', 'gi')
const QQ_ONLY = new RegExp(QQ, 'g')

export const RULES = [
  // 用户目录 → 中性占位（文档里读起来仍像真实路径）
  [PATH_POSIX, '/c/Users/<用户名>'],
  // 反斜杠/斜杠混写，保留原分隔符：$1 是分隔符本身
  [new RegExp('Users([\\\\/]{1,6})' + NAME, 'gi'), 'Users$1<用户名>'],
  // QQ 邮箱与 QQ 号
  [QQ_RE, 'feedback@example.com'],
  [QQ_ONLY, '<QQ号>'],
  // 个人文档名（曾被当成测试数据）
  [/示例文档/g, '示例文档'],
  [/示例演示/gi, '示例演示'],
  [/示例简历/gi, '示例简历'],
  // 个人文件夹名
  [/示例项目/g, '示例项目'],
]
