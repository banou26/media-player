import type { FhPacer, FhStream } from './flyhigh_web.js'

/** A phase requested by the pacer, with a wall-clock presentation time. */
export type Request = { id: number, t: number, due_ms: number, probe?: boolean }

/** The slot the pacer chose for this display tick. */
export type Picture = { source: number } | { output: number }

/** FlyHigh v0.22.0 browser adapters used by the host. */
export function pacerDefaults(): { min_present_interval_ms?: number }
export function warmUp(device: GPUDevice, stream: FhStream): Promise<void>
export class ReadbackNudge {
  constructor(device: GPUDevice)
  wrap<T>(promise: Promise<T>): Promise<T>
}
export class CanvasPresenter {
  constructor(device: GPUDevice, canvas: HTMLCanvasElement, stream: FhStream)
  ctx: GPUCanvasContext
  present(frame: Picture): void
}
export class VideoSource {
  constructor(device: GPUDevice, stream: FhStream)
  write(slot: number, video: HTMLVideoElement): void
}
export class CostSampler {
  constructor(pacer: Pick<FhPacer, 'costSample' | 'wantsPair'>, nudge: ReadbackNudge)
  push(stream: FhStream, slot: number, pts: number): { statsPending: boolean }
  generate(stream: FhStream, request: Request, out: number): boolean
}
