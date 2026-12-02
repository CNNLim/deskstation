import type { TourStep } from './components/Tour'

/**
 * 新手引导文案。
 *
 * 写文案的三个原则：
 *  ① 先说「这对你有什么用」，再说「点哪里」—— 用户不关心功能名，关心能解决什么
 *  ② 每一步只讲一件事，句子短，不用术语
 *  ③ 明确告诉他「不会有危险」——第一次用「整理桌面」这种功能会紧张
 *
 * 目标元素用 data-tour 标记，界面改版时找不到就跳过这一步，不会把引导弄崩。
 */
export const TOUR_STEPS: TourStep[] = [
  {
    target: 'nav',
    title: '这里是三个主区域',
    body: '「浏览」用来翻文件夹和预览文件；「收纳」把桌面上的东西归类整理；「设置」放所有开关。先带你走一遍最常用的。',
  },
  {
    target: 'search',
    title: '想找东西，直接搜',
    body: '打三个字以上就开始搜。默认只在桌面、下载、文档、图片这些常用位置里找（想找更多，去「设置 → 索引」加范围）。支持文件名和路径，比在资源管理器里一层层点快得多。',
  },
  {
    target: 'sidebar',
    title: '左边是位置列表',
    body: '桌面、文档、下载这些常用位置都在这里，点一下就能进。收纳箱也在其中——整理过的文件会先放进收纳箱，不会凭空消失。',
    before: () => {
      const b = Array.from(document.querySelectorAll('button')).find(
        (x) => (x.textContent ?? '').trim() === '浏览',
      )
      if (b) b.click()
    },
  },
  {
    target: 'files',
    title: '文件可以右键',
    body: '在任意文件上点右键：打开、定位、复制路径、还原到原位。想边看边比的时候，可以「钉住预览」——鼠标移开也不会换走。',
  },
  {
    target: 'nav',
    title: '收纳：把桌面变干净',
    body: '进「收纳」页，勾选要整理的项，点「整理勾选的」。程序只搬你勾的，一个都不会多动。整理完随时能一键还原。',
    before: () => {
      const b = Array.from(document.querySelectorAll('button')).find(
        (x) => (x.textContent ?? '').trim() === '收纳',
      )
      if (b) b.click()
    },
  },
  {
    target: 'organize-toolbar',
    title: '只搬你勾选的',
    body: '勾选状态不会被自动刷新清掉，勾完再慢慢确认。想全部整理就点「全选」。文件会被移进收纳箱，原位置都记着账，随时能还原。',
  },
  {
    target: 'nav',
    title: '小窗：常用文件放桌面',
    body: '在「收纳」里右键任意分类（文档/图片/软件…），可以「汇总成一个小窗」——一整类变成桌面上的一个图标格子，点一下就打开。小窗右上角有钉住和关闭。',
  },
  {
    target: 'nav',
    title: '设置里还能改这些',
    body: '外观、面板、索引、收纳规则、存储位置都在「设置」。想重看这段引导：设置 → 关于与致谢 → 重看新手引导。',
    before: () => {
      const b = Array.from(document.querySelectorAll('button')).find(
        (x) => (x.textContent ?? '').trim() === '设置',
      )
      if (b) b.click()
    },
  },
  {
    target: 'nav',
    title: '可以开始了',
    body: '建议第一步：去「收纳」看一眼你的桌面被分成了哪几类，心里有数之后再决定整理什么。放心，所有动作都能还原。',
    before: () => {
      const b = Array.from(document.querySelectorAll('button')).find(
        (x) => (x.textContent ?? '').trim() === '浏览',
      )
      if (b) b.click()
    },
  },
]
