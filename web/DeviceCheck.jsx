import React, { useEffect, useRef, useState } from 'react'
import { Mic, Video, Volume2, ChevronDown } from 'lucide-react'

const messages = {
  NotAllowedError: '未获得权限。请在地址栏的网站设置中允许使用设备。',
  NotFoundError: '没有找到对应设备，请检查连接。',
  NotReadableError: '无法读取设备，可能正被其他程序占用。',
  SecurityError: '当前浏览器禁止访问设备。请检查 HTTPS 与站点权限。',
}
// Never connect a preview track to LiveKit or to a recording stream.
export default function DeviceCheck() {
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState('')
  const [notice, setNotice] = useState('')
  const video = useRef(null),
    meter = useRef(null),
    seq = useRef(0),
    active = useRef(null)
  function stop() {
    seq.current++
    const resource = active.current
    active.current = null
    if (resource) {
      if (resource.frame) cancelAnimationFrame(resource.frame)
      clearTimeout(resource.timer)
      resource.stream?.getTracks().forEach((track) => track.stop())
      resource.context?.close().catch(() => {})
    }
    if (video.current) video.current.srcObject = null
  }
  function reset() {
    stop()
    setMode('')
    setNotice('')
  }
  useEffect(() => {
    const hide = () => {
      if (document.hidden) reset()
    }
    document.addEventListener('visibilitychange', hide)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      stop()
    }
  }, [])
  async function check(kind) {
    reset()
    if (mode === kind) return
    const token = seq.current
    const resource = (active.current = {})
    setMode(kind)
    try {
      if (kind === 'speaker') {
        const context = (resource.context = new AudioContext())
        await context.resume()
        if (seq.current !== token) return
        const tone = context.createOscillator(),
          gain = context.createGain()
        const now = context.currentTime
        gain.gain.setValueAtTime(0, now)
        gain.gain.linearRampToValueAtTime(0.07, now + 0.04)
        gain.gain.linearRampToValueAtTime(0, now + 0.65)
        tone.connect(gain).connect(context.destination)
        tone.start()
        tone.stop(now + 0.65)
        resource.timer = setTimeout(() => {
          if (seq.current === token) {
            reset()
            setNotice('如果没有听到提示音，请检查系统输出设备和音量。')
          }
        }, 750)
        return
      }
      if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(Error(), { name: 'SecurityError' })
      setNotice('请在浏览器中允许本次设备检查。')
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: kind === 'mic',
        video: kind === 'video',
      })
      if (seq.current !== token) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      resource.stream = stream
      const track = stream.getTracks()[0]
      track.onended = () => {
        if (seq.current === token) {
          reset()
          setNotice('设备已断开，请重新检查。')
        }
      }
      if (kind === 'video') {
        video.current.srcObject = stream
        await video.current.play()
        if (seq.current !== token) return
        setNotice(track.label || '摄像头画面正常')
      } else {
        const context = (resource.context = new AudioContext())
        await context.resume()
        if (seq.current !== token) return
        const analyser = context.createAnalyser()
        analyser.fftSize = 512
        context.createMediaStreamSource(stream).connect(analyser)
        const samples = new Float32Array(analyser.fftSize)
        function update() {
          if (token !== seq.current || !meter.current) return
          analyser.getFloatTimeDomainData(samples)
          meter.current.value = Math.min(
            1,
            Math.sqrt(samples.reduce((s, x) => s + x * x, 0) / samples.length) * 7,
          )
          resource.frame = requestAnimationFrame(update)
        }
        update()
        setNotice('请说几句话，观察音量条是否变化。')
      }
      resource.timer = setTimeout(() => {
        if (seq.current === token) {
          reset()
          setNotice('本次检查已自动结束。')
        }
      }, 30000)
    } catch (e) {
      if (seq.current === token) {
        reset()
        setNotice(messages[e.name] || '设备检查失败，可先入会再切换设备。')
      }
    }
  }
  return (
    <div className="deviceCheck">
      <button
        type="button"
        className="deviceHead"
        aria-expanded={open}
        onClick={() => {
          reset()
          setOpen(!open)
        }}
      >
        <Mic />
        会前设备检查
        <ChevronDown />
      </button>
      {open && (
        <div className="deviceBody">
          <small>检查只在本机进行。切换、收起或入会即停止。</small>
          <div className="deviceButtons">
            {[
              ['mic', '麦克风', Mic],
              ['video', '摄像头', Video],
              ['speaker', '扬声器', Volume2],
            ].map(([k, label, I]) => (
              <button type="button" key={k} aria-pressed={mode === k} onClick={() => check(k)}>
                <I />
                {mode === k ? '停止' : label}
              </button>
            ))}
          </div>
          <video ref={video} playsInline muted hidden={mode !== 'video'} />
          <meter ref={meter} min="0" max="1" aria-label="麦克风输入音量" hidden={mode !== 'mic'} />
          <small role="status">{notice}</small>
        </div>
      )}
    </div>
  )
}
