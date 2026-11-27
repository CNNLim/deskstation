import { contextBridge } from 'electron'

/**
 * 渲染进程没有任何 node 权限。
 * 这里的键在 M1 后续任务（Task 8）里逐个补齐，且必须与 src/shared/ipc.ts 一一对应。
 */
const api = {
  ping: (): string => 'pong',
}

contextBridge.exposeInMainWorld('api', api)

export type DeskStationApi = typeof api
