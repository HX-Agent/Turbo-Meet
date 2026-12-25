import fs from 'node:fs'
import path from 'node:path'
import { cfg } from './config.ts'

export type DiarizationSegment = {
  start: number
  end: number
  speaker: number
}

export type DiarizationStatus = {
  available: boolean
  provider: 'cpu'
  sampleRate: number | null
  reason: 'ready' | 'missing_segmentation_model' | 'missing_embedding_model' | 'runtime_unavailable'
}

const segmentationNames = ['segmentation.onnx', 'speaker-segmentation.onnx']
const embeddingNames = ['embedding.onnx', 'speaker-embedding.onnx']
const firstExisting = (names: string[]) =>
  names.map((name) => path.join(cfg.diarizationModel, name)).find((file) => fs.existsSync(file))

export const diarizationFiles = () => ({
  segmentation: firstExisting(segmentationNames),
  embedding: firstExisting(embeddingNames),
})

export function diarizationStatus(): DiarizationStatus {
  const files = diarizationFiles()
  if (!files.segmentation)
    return { available: false, provider: 'cpu', sampleRate: null, reason: 'missing_segmentation_model' }
  if (!files.embedding)
    return { available: false, provider: 'cpu', sampleRate: null, reason: 'missing_embedding_model' }
  return { available: true, provider: 'cpu', sampleRate: 16000, reason: 'ready' }
}

export const hasDiarization = () => diarizationStatus().available

type NativeDiarizer = {
  sampleRate: number
  process(samples: Float32Array): Array<{ start: number; end: number; speaker: number }>
}
let native: NativeDiarizer | undefined
let loading: Promise<NativeDiarizer> | undefined

async function loadDiarizer(): Promise<NativeDiarizer> {
  const status = diarizationStatus()
  if (!status.available) throw Error('缺少共享麦说话人分离模型')
  if (native) return native
  loading ??= (async () => {
    try {
      const { default: api } = await import('sherpa-onnx-node')
      const files = diarizationFiles()
      const value = new api.OfflineSpeakerDiarization({
        segmentation: {
          pyannote: { model: files.segmentation },
          numThreads: 2,
          provider: 'cpu',
        },
        embedding: { model: files.embedding, numThreads: 2, provider: 'cpu' },
        clustering: { numClusters: -1, threshold: 0.5 },
        minDurationOn: 0.3,
        minDurationOff: 0.1,
      })
      native = value as NativeDiarizer
      return native
    } catch {
      throw Error('说话人分离运行时不可用')
    } finally {
      loading = undefined
    }
  })()
  return loading
}

export function normalizeDiarizationSegments(
  segments: Array<{ start: number; end: number; speaker: number }>,
  durationSeconds: number,
): DiarizationSegment[] {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) throw Error('音频时长无效')
  return segments
    .filter(
      (segment) =>
        Number.isFinite(segment.start) &&
        Number.isFinite(segment.end) &&
        Number.isInteger(segment.speaker) &&
        segment.speaker >= 0 &&
        segment.end > segment.start,
    )
    .map((segment) => ({
      start: Math.max(0, Math.min(durationSeconds, segment.start)),
      end: Math.max(0, Math.min(durationSeconds, segment.end)),
      speaker: segment.speaker,
    }))
    .filter((segment) => segment.end - segment.start >= 0.05)
    .sort((a, b) => a.start - b.start || a.speaker - b.speaker)
}

export async function diarize(samples: Float32Array, sampleRate = 16000): Promise<DiarizationSegment[]> {
  if (!(samples instanceof Float32Array) || !samples.length) throw Error('音频样本无效')
  const engine = await loadDiarizer()
  if (sampleRate !== engine.sampleRate) throw Error('说话人分离只接受 16kHz 音频')
  const segments = engine.process(samples)
  return normalizeDiarizationSegments(segments, samples.length / sampleRate)
}
