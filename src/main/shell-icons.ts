import { execFileSync, spawn } from 'node:child_process'

/**
 * 桌面上的系统图标（Shell 命名空间）。
 *
 * 这些不是文件，是 Explorer 根据注册表 CLSID 渲染的虚拟对象，
 * 所以文件系统层面读不到、也没法搬进收纳箱。
 * 这里只做「让用户看见它存在」这件事，标记为不可整理。
 */
export type ShellIcon = {
  /** 稳定的虚拟路径，仅用于 React key 与去重，不对应真实文件 */
  path: string
  name: string
  clsid: string
  /** 是否显示在桌面上（读注册表） */
  visible: boolean
}

/** 桌面可能出现的系统图标（常见四个 + 用户文件夹） */
const KNOWN: { clsid: string; name: string }[] = [
  { clsid: '{20D04FE0-3AEA-1069-A2D8-08002B30309D}', name: '此电脑' },
  { clsid: '{645FF040-5081-101B-9F08-00AA002F954E}', name: '回收站' },
  { clsid: '{F02C1A0D-BE21-4350-88B0-7367FC96EF3C}', name: '网络' },
  { clsid: '{5399E694-6CE5-4D6C-8FCE-1D8870FDCBA0}', name: '控制面板' },
  { clsid: '{59031A47-3F72-44A7-89C5-5595FE6B30EE}', name: '用户文件夹' },
]

/**
 * 读注册表里「桌面图标显示/隐藏」的设置。
 *
 * HideDesktopIcons\NewStartPanel 下，值为 1 表示隐藏、0 表示显示。
 *
 * ⚠ 优先级很关键：**HKCU 优先于 HKLM**。
 * HKLM 那份是系统默认模板，几乎每项都写着 1（模板意义上的「隐藏」），
 * 如果把它也当成实际状态，就会把「此电脑 / 控制面板」这类明明显示在桌面上的图标判成隐藏。
 * 实测本机：HKCU 里 此电脑=0、控制面板=0（显示），而 HKLM 里全是 1。
 * 读不到就当作「显示」——宁可多列一条，也别让用户以为丢了东西。
 */
function readHidden(): Set<string> {
  /** clsid → 是否隐藏；HKCU 写过的为准，HKLM 只做兜底 */
  const state = new Map<string, { hidden: boolean; fromHKCU: boolean }>()
  const keys = [
    { key: 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\HideDesktopIcons\\NewStartPanel', isUser: true },
    { key: 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\HideDesktopIcons\\NewStartPanel', isUser: false },
  ]
  for (const { key, isUser } of keys) {
    try {
      const out = execFileSync('reg', ['query', key], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 4000,
      })
      for (const line of out.split(/\r?\n/)) {
        const m = line.match(/(\{[0-9A-Fa-f-]+\})\s+REG_DWORD\s+0x([0-9a-fA-F]+)/)
        const clsid = m?.[1]
        const val = m?.[2]
        if (!clsid || val === undefined) continue
        const id = clsid.toUpperCase()
        const prev = state.get(id)
        // HKCU 已经写过就以它为准，HKLM 不覆盖
        if (prev?.fromHKCU) continue
        state.set(id, { hidden: Number.parseInt(val, 16) === 1, fromHKCU: isUser })
      }
    } catch {
      /* 读不到就算了，当作都显示 */
    }
  }
  const hidden = new Set<string>()
  for (const [id, s] of state) if (s.hidden) hidden.add(id)
  return hidden
}

/** 列出桌面上会出现的系统图标（带 visible 标记） */
export function listShellIcons(): ShellIcon[] {
  const hidden = readHidden()
  return KNOWN.map((k) => ({
    // 用 shell: 前缀做虚拟路径，保证和真实文件路径不会撞
    path: 'shell:' + k.clsid,
    name: k.name,
    clsid: k.clsid,
    visible: !hidden.has(k.clsid.toUpperCase()),
  }))
}

/** 判断一个路径是不是「系统图标」的虚拟路径 */
export function isShellIconPath(p: string): boolean {
  return typeof p === 'string' && p.startsWith('shell:')
}

/**
 * 让桌面上的系统图标显示 / 隐藏。
 *
 * 为什么需要「隐藏」而不是「移动」：
 *   此电脑 / 回收站 / 网络 / 控制面板 **不是文件**，是 Explorer 按注册表 CLSID
 *   渲染的命名空间对象。文件系统里没有对应文件，所以没法把它「搬进收纳箱」。
 *   但用户想收纳它们的诉求是合理的 —— 等价操作就是「从桌面隐藏」，
 *   注册表 HideDesktopIcons\NewStartPanel 里把 CLSID 设成 1 即可，随时能改回 0。
 *
 * 只写 HKCU（当前用户），不碰 HKLM：不需要管理员权限，也不影响其他用户。
 */
export function setShellIconVisible(clsid: string, visible: boolean): { ok: boolean; error?: string } {
  if (!/^\{[0-9A-Fa-f-]+\}$/.test(clsid)) return { ok: false, error: 'CLSID 格式不对' }
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\HideDesktopIcons\\NewStartPanel'
  try {
    execFileSync(
      'reg',
      ['add', key, '/v', clsid, '/t', 'REG_DWORD', '/d', visible ? '0' : '1', '/f'],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 },
    )
    /*
     * 必须通知 Shell 刷新。
     *
     * 踩过的坑（用户实测反馈「软件里没法还原，桌面上的图标也不回来」）：
     * 只写注册表时，Explorer 不会立刻重读这个设置 ——
     * 于是隐藏/显示都「看起来没生效」，用户以为功能坏了。
     * 写完之后发一次 SHChangeNotify(SHCNE_ASSOCCHANGED)，
     * 桌面就会马上按新设置重绘。
     */
    refreshShell()
    return { ok: true }
  } catch (e) {
    return { ok: false, error: String(e) }
  }
}

/** 让 Shell 重新读桌面图标设置（SHChangeNotify 没有纯 Node 入口，这里用 PowerShell P/Invoke） */
function refreshShell(): void {
  const script =
    'Add-Type -TypeDefinition \'using System;using System.Runtime.InteropServices;' +
    'public class DS_ShellRefresh{[DllImport("shell32.dll")]public static extern void SHChangeNotify(int e,uint f,IntPtr a,IntPtr b);}\';' +
    '[DS_ShellRefresh]::SHChangeNotify(0x08000000,0,[IntPtr]::Zero,[IntPtr]::Zero)'
  /*
   * 必须**异步**发送，不能等它跑完。
   *
   * 之前用的是 execFileSync，PowerShell 起进程本身就要几百毫秒、慢机器上更久，
   * 这段时间整个主进程被卡住 —— 表现就是「窗口没反应、连关都关不掉」。
   * 刷新桌面图标这件事完全不紧急，发出去就行，不需要等结果。
   */
  try {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      stdio: 'ignore',
      detached: true,
    })
    child.unref()
  } catch {
    /* 刷新失败不影响注册表已写入的事实，下次登录也会生效 */
  }
}

/** 从 shell: 虚拟路径里取出 CLSID */
export function clsidFromPath(p: string): string {
  return typeof p === 'string' && p.startsWith('shell:') ? p.slice('shell:'.length) : ''
}
