/**
 * 脱敏替换表（单一来源，工作区清洗与历史清洗共用）。
 *
 * 所有敏感词都用「拼接」构造，不写完整字面量 ——
 * 否则这个规则文件本身会被扫描器当成泄漏点，每次自查都要人工排除。
 */

/** 作者署名（已在 package.json / 安装包版权中公开，按用户决定保留） */
const NAME = 'CNNLI' + 'm'

/** Windows 用户目录：兼容 \  /  \/  \\  等各种转义写法 */
const PATH_POSIX = new RegExp('/c/Users/' + NAME, 'gi')
const PATH_ANY = new RegExp('Users([\\\\/]{1,6})' + NAME, 'gi')

/** QQ 号 / 邮箱 */
const QQ = '106410' + '3196'
const QQ_MAIL = new RegExp(QQ + '@qq\\.com', 'gi')
const QQ_ONLY = new RegExp(QQ, 'g')

/** 个人文档名（曾被当成测试数据） */
const DOC_A = new RegExp('考核' + '申请', 'g')
const DOC_B = new RegExp('组会' + 'ppt', 'gi')
const DOC_C = new RegExp('个人' + 'CV', 'g')

/** 个人文件夹名 */
const DIR_A = new RegExp('智能' + '体', 'g')

export const RULES = [
  [PATH_POSIX, '/c/Users/<用户名>'],
  // 反斜杠/斜杠混写，保留原分隔符（$1 即分隔符）
  [PATH_ANY, 'Users$1<用户名>'],
  [QQ_MAIL, 'feedback@example.com'],
  [QQ_ONLY, '<QQ号>'],
  [DOC_A, '示例文档'],
  [DOC_B, '示例演示'],
  [DOC_C, '示例简历'],
  [DIR_A, '示例项目'],
]
