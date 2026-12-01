import type { JSX } from 'react'

/**
 * 桌面系统图标的专属图形（此电脑 / 回收站 / 网络 / 控制面板 / 用户文件夹）。
 *
 * 为什么需要它：
 *   这些不是**文件**，是 Explorer 按注册表 CLSID 渲染的命名空间对象，
 *   路径是虚拟的（shell:{CLSID}），文件系统里取不到图标。
 *   之前统一按 isDir 处理 → 一律画成蓝色文件夹，
 *   用户看到的就是「回收站/此电脑变成文件夹了」。
 *
 * 为什么用内置 SVG 而不是现场提取系统图标：
 *   · 提取要走 SHGetFileInfo + PowerShel/COM，慢且在不同机器上可能失败；
 *   · 失败时又会退回「空白」或「文件夹」，同一个问题再出现一次；
 *   · SVG 任何尺寸都清晰，还能跟着主题色走。
 *   这几个图标的形状是稳定的（回收站就是垃圾桶、此电脑就是显示器），
 *   自己画反而更可控。
 */

const CLSID = {
  computer: '{20D04FE0-3AEA-1069-A2D8-08002B30309D}',
  recycle: '{645FF040-5081-101B-9F08-00AA002F954E}',
  network: '{F02C1A0D-BE21-4350-88B0-7367FC96EF3C}',
  control: '{5399E694-6CE5-4D6C-8FCE-1D8870FDCBA0}',
  user: '{59031A47-3F72-44A7-89C5-5595FE6B30EE}',
} as const

/** 从虚拟路径 shell:{CLSID} 取出类型 */
export function shellKindOf(path: string): keyof typeof CLSID | null {
  if (!path || !path.startsWith('shell:')) return null
  const clsid = path.slice('shell:'.length).toUpperCase()
  for (const [k, v] of Object.entries(CLSID)) {
    if (v.toUpperCase() === clsid) return k as keyof typeof CLSID
  }
  return null
}

function Computer({ s }: { s: number }): JSX.Element {
  return (
    <svg width={s} height={s} viewBox="0 0 48 48" aria-hidden focusable="false">
      <defs>
        <linearGradient id="sc" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#7fc4f5" />
          <stop offset="100%" stopColor="#4a9fe0" />
        </linearGradient>
      </defs>
      <rect x="5" y="9" width="38" height="24" rx="2.5" fill="url(#sc)" stroke="#2f7fbd" strokeWidth="1.4" />
      <rect x="7.5" y="11.5" width="33" height="19" rx="1.5" fill="#dff0ff" />
      <rect x="20" y="33" width="8" height="4" fill="#8fb8d4" />
      <rect x="14" y="37" width="20" height="3" rx="1.5" fill="#9fc4dd" stroke="#2f7fbd" strokeWidth="1" />
    </svg>
  )
}

function Recycle({ s }: { s: number }): JSX.Element {
  return (
    <svg width={s} height={s} viewBox="0 0 48 48" aria-hidden focusable="false">
      <path d="M12 16h24l-2.2 24a3 3 0 0 1-3 2.7H17.2a3 3 0 0 1-3-2.7z" fill="#cfd8e0" stroke="#8b98a5" strokeWidth="1.4" />
      <rect x="9.5" y="11.5" width="29" height="4.5" rx="2.2" fill="#e3e9ef" stroke="#8b98a5" strokeWidth="1.2" />
      <path d="M19.5 11.5c0-2.2 2-4 4.5-4s4.5 1.8 4.5 4" fill="none" stroke="#8b98a5" strokeWidth="1.6" />
      <path d="M20 21v16M28 21v16" stroke="#9aa7b4" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="24" cy="29" r="6.4" fill="none" stroke="#2f9e63" strokeWidth="1.8" />
      <path d="M24 23.6l2 3.2h-4z" fill="#2f9e63" />
    </svg>
  )
}

function Network({ s }: { s: number }): JSX.Element {
  return (
    <svg width={s} height={s} viewBox="0 0 48 48" aria-hidden focusable="false">
      <defs>
        <linearGradient id="sn" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#7fc4f5" />
          <stop offset="100%" stopColor="#4a9fe0" />
        </linearGradient>
      </defs>
      <rect x="14" y="16" width="30" height="20" rx="2" fill="url(#sn)" stroke="#2f7fbd" strokeWidth="1.3" />
      <rect x="16" y="18" width="26" height="16" rx="1.2" fill="#dff0ff" />
      <rect x="26" y="36" width="7" height="3.4" fill="#8fb8d4" />
      <rect x="21" y="39.4" width="17" height="2.6" rx="1.3" fill="#9fc4dd" stroke="#2f7fbd" strokeWidth="1" />
      <circle cx="15" cy="17" r="8.6" fill="#2f9e63" stroke="#1f7a4a" strokeWidth="1.2" />
      <ellipse cx="15" cy="17" rx="3.4" ry="8.6" fill="none" stroke="#cdebd8" strokeWidth="1.1" />
      <path d="M6.6 14.4h16.8M6.6 19.6h16.8" stroke="#cdebd8" strokeWidth="1.1" />
    </svg>
  )
}

function ControlPanel({ s }: { s: number }): JSX.Element {
  return (
    <svg width={s} height={s} viewBox="0 0 48 48" aria-hidden focusable="false">
      <rect x="5" y="10" width="38" height="28" rx="3" fill="#eaf3fb" stroke="#4a9fe0" strokeWidth="1.6" />
      <path d="M24 10h16a3 3 0 0 1 3 3v22a3 3 0 0 1-3 3H24z" fill="#2f6feb" opacity="0.14" />
      <circle cx="17" cy="24" r="7" fill="#e8a33d" stroke="#c07f1e" strokeWidth="1.2" />
      <path d="M17 17a7 7 0 0 1 0 14z" fill="#2f6feb" />
      <rect x="28" y="17.5" width="11" height="3.6" rx="1.8" fill="#9fc4dd" />
      <rect x="28" y="24" width="11" height="3.6" rx="1.8" fill="#9fc4dd" />
      <circle cx="36" cy="19.3" r="2.6" fill="#2f6feb" />
      <circle cx="31" cy="25.8" r="2.6" fill="#2f9e63" />
    </svg>
  )
}

function UserFolder({ s }: { s: number }): JSX.Element {
  return (
    <svg width={s} height={s} viewBox="0 0 48 48" aria-hidden focusable="false">
      <defs>
        <linearGradient id="su" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ffd77a" />
          <stop offset="100%" stopColor="#f0b23c" />
        </linearGradient>
      </defs>
      <path d="M6 13.5A3.5 3.5 0 0 1 9.5 10h9.2c.9 0 1.7.3 2.4.9l2.3 2.1h15.1A3.5 3.5 0 0 1 42 16.5v2.5H6z" fill="url(#su)" opacity="0.85" />
      <path d="M6 17.5A3.5 3.5 0 0 1 9.5 14h29A3.5 3.5 0 0 1 42 17.5v18A3.5 3.5 0 0 1 38.5 39h-29A3.5 3.5 0 0 1 6 35.5z" fill="url(#su)" />
      <circle cx="24" cy="24" r="4.4" fill="#fff" opacity="0.82" />
      <path d="M16.5 33.5c1.2-3.4 4-5.2 7.5-5.2s6.3 1.8 7.5 5.2z" fill="#fff" opacity="0.82" />
    </svg>
  )
}

/** 按虚拟路径渲染对应的系统图标；不是系统图标则返回 null（调用方自行兜底） */
export default function ShellGlyph({ path, size = 26 }: { path: string; size?: number }): JSX.Element | null {
  const kind = shellKindOf(path)
  if (!kind) return null
  const s = size
  switch (kind) {
    case 'computer':
      return <Computer s={s} />
    case 'recycle':
      return <Recycle s={s} />
    case 'network':
      return <Network s={s} />
    case 'control':
      return <ControlPanel s={s} />
    case 'user':
      return <UserFolder s={s} />
    default:
      return null
  }
}
