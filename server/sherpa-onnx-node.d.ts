declare module 'sherpa-onnx-node' {
  export class OfflineSpeakerDiarization {
    constructor(config: {
      segmentation?: unknown
      embedding?: unknown
      clustering?: { numClusters?: number; threshold?: number }
      minDurationOn?: number
      minDurationOff?: number
    })
    sampleRate: number
    process(samples: Float32Array): Array<{ start: number; end: number; speaker: number }>
  }
  const api: { OfflineSpeakerDiarization: typeof OfflineSpeakerDiarization }
  export default api
}
