/** Runs the filters (filterOps.ts) off the page, so sliders stay smooth on a big layer. */
import { runFilter, type FilterKind, type Params } from './filterOps'

export type FilterJob = { id: number; kind: FilterKind; params: Params; width: number; height: number; buffer: ArrayBuffer }
export type FilterDone = { id: number; buffer?: ArrayBuffer; error?: string }

const post = (m: FilterDone, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(m, transfer)

self.onmessage = (e: MessageEvent<FilterJob>) => {
  const { id, kind, params, width, height, buffer } = e.data
  try {
    const out = runFilter(kind, new Uint8ClampedArray(buffer), width, height, params)
    post({ id, buffer: out.buffer as ArrayBuffer }, [out.buffer as ArrayBuffer])
  } catch (err) {
    post({ id, error: (err as Error).message })
  }
}
