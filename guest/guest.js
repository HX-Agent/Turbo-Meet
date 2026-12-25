const $ = (selector) => document.querySelector(selector)
const [, kind, mid, code] = location.hash.split('/')
const form = $('form'),
  status = $('#status'),
  join = $('#join')
let current,
  timer,
  joining = false
const alertUser = (text) => {
  $('#error').textContent = text
}
const setStatus = (text) => {
  status.textContent = text
}
window.addEventListener('hashchange', () => location.reload())
async function preview() {
  if (joining || current) return
  if (kind !== 'guest' || !mid || !code) return setStatus('请使用主持人发来的完整访客链接。')
  try {
    const res = await fetch('/preview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mid, code }),
      signal: AbortSignal.timeout(10000),
    })
    if (joining || current) return
    if (res.status === 404) {
      form.hidden = true
      return setStatus('邀请已失效或会议已结束，请向主持人确认。')
    }
    if (!res.ok) throw Error()
    const m = await res.json()
    $('#title').textContent = $('header b').textContent = m.title
    $('#notice').hidden = !m.record && !m.useAI
    $('#consent').required = !$('#notice').hidden
    $('#notice span').textContent =
      '我同意' +
      (m.record ? '会议录音和转写，原始资料保留 ' + m.days + ' 天。' : '') +
      (m.useAI ? '使用本地模型整理会议内容。' : '')
    $('#record').hidden = !m.record
    form.hidden = false
    join.disabled = m.status !== 'live'
    join.textContent = join.disabled ? '等待主持人开始' : '加入会议'
    setStatus(join.disabled ? '会议尚未开始，此页面会自动刷新。' : '会议进行中')
    if (join.disabled) timer = setTimeout(preview, 5000)
  } catch {
    setStatus('暂时无法连接主持人，正在重试…')
    timer = setTimeout(preview, 6000)
  }
}

function startCall(ctx, ws) {
  const tracks = new Map(),
    devices = new Map()
  let worklet,
    active = true
  const live = () => active && ws.readyState === WebSocket.OPEN
  const toggleEmpty = () => {
    $('#empty').hidden = !!$('figure') || !$('#mine').hidden
  }
  const button = (kind, on) => {
    const node = $('#' + kind)
    node.setAttribute('aria-pressed', String(on))
    node.textContent = (on ? '关闭' : '开启') + (kind === 'mic' ? '麦克风' : '摄像头')
  }
  function stop(kind) {
    const d = devices.get(kind)
    if (!d) return
    devices.delete(kind)
    d.stream.getTracks().forEach((t) => t.stop())
    d.input?.disconnect()
    d.node?.disconnect()
    if (kind === 'cam') {
      clearInterval(d.interval)
      $('#mine').hidden = true
      $('#mine').srcObject = null
      toggleEmpty()
    }
    if (live()) ws.send(kind + ' off')
    button(kind, false)
  }
  async function enable(kind) {
    alertUser('')
    if (devices.has(kind)) return stop(kind)
    const mic = kind === 'mic'
    $('#' + kind).disabled = true
    try {
      await ctx.resume()
      const stream = await navigator.mediaDevices.getUserMedia(
        mic
          ? { audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }
          : { video: { width: { ideal: 480 }, height: { ideal: 270 }, frameRate: { ideal: 12 } } },
      )
      if (!live()) return stream.getTracks().forEach((t) => t.stop())
      const d = { stream }
      devices.set(kind, d)
      stream.getTracks()[0].onended = () => stop(kind)
      if (mic) {
        worklet ||= ctx.audioWorklet.addModule('/mic.js')
        await worklet
        if (!live() || devices.get(kind) !== d) return
        d.input = ctx.createMediaStreamSource(stream)
        d.node = new AudioWorkletNode(ctx, 'meeting-mic')
        d.node.port.onmessage = (e) => {
          if (live() && devices.get(kind) === d && ws.bufferedAmount < 100000) ws.send(e.data)
        }
        d.input.connect(d.node).connect(ctx.destination)
      } else {
        const video = $('#mine')
        video.srcObject = stream
        video.hidden = false
        await video.play()
        if (!live() || devices.get(kind) !== d) return
        toggleEmpty()
        const canvas = document.createElement('canvas')
        canvas.width = 480
        canvas.height = 270
        const paint = canvas.getContext('2d')
        d.interval = setInterval(() => {
          if (!live() || ws.bufferedAmount > 40000 || !video.videoWidth) return
          const scale = Math.min(480 / video.videoWidth, 270 / video.videoHeight)
          const w = video.videoWidth * scale,
            h = video.videoHeight * scale
          paint.fillRect(0, 0, 480, 270)
          paint.drawImage(video, (480 - w) / 2, (270 - h) / 2, w, h)
          canvas.toBlob(
            (blob) => {
              if (live() && devices.get(kind) === d && blob && blob.size < 120000)
                ws.send(new Blob([new Uint8Array([2, 0]), blob]))
            },
            'image/jpeg',
            0.5,
          )
        }, 135)
      }
      ws.send(kind + ' on')
      button(kind, true)
    } catch {
      stop(kind)
      alertUser('无法启用设备，请用新版浏览器打开并允许使用' + (mic ? '麦克风' : '摄像头') + '。')
    } finally {
      $('#' + kind).disabled = false
    }
  }
  const hide = (track) => {
    if (!track?.figure) return
    URL.revokeObjectURL(track.img.src)
    track.figure.remove()
    track.figure = null
    toggleEmpty()
  }
  function receive(buffer) {
    const [type, id] = new Uint8Array(buffer, 0, 2)
    const track = tracks.get(id)
    if (!track) return
    if (type === 1) {
      if (ctx.state !== 'running' || track.next > ctx.currentTime + 0.35) return
      const pcm = new Int16Array(buffer, 2)
      const sound = ctx.createBuffer(1, pcm.length, 16000)
      const samples = sound.getChannelData(0)
      for (let i = 0; i < pcm.length; i++) samples[i] = pcm[i] / 32768
      const player = ctx.createBufferSource()
      player.buffer = sound
      player.connect(ctx.destination)
      const start = track.next > ctx.currentTime ? track.next : ctx.currentTime + 0.08
      player.start(start)
      track.next = start + sound.duration
    } else if (type === 2) {
      if (!track.figure) {
        track.figure = document.createElement('figure')
        track.img = document.createElement('img')
        const label = document.createElement('figcaption')
        label.textContent = track.name
        track.figure.append(track.img, label)
        $('#grid').prepend(track.figure)
        toggleEmpty()
      }
      const old = track.img.src
      track.img.src = URL.createObjectURL(new Blob([new Uint8Array(buffer, 2)], { type: 'image/jpeg' }))
      if (old) URL.revokeObjectURL(old)
    }
  }
  $('#mic').onclick = () => enable('mic')
  $('#cam').onclick = () => enable('cam')
  $('#resume').onclick = () => ctx.resume()
  ctx.onstatechange = () => {
    $('#resume').hidden = ctx.state === 'running'
  }
  $('#leave').onclick = () => ws.close(1000, '已离开会议')
  const timeout = setTimeout(() => ws.close(4000, '连接超时，请重试'), 30000)
  ws.binaryType = 'arraybuffer'
  ws.onopen = () =>
    ws.send(JSON.stringify({ mid, code, name: $('#name').value.trim(), consent: $('#consent').checked }))
  ws.onmessage = (e) => {
    if (typeof e.data !== 'string') return receive(e.data)
    const msg = JSON.parse(e.data)
    if (msg.joined) {
      clearTimeout(timeout)
      $('#lobby').hidden = true
      $('#call').hidden = false
      $('#resume').hidden = ctx.state === 'running'
      alertUser('')
    }
    if (msg.people)
      $('#people').textContent =
        '参会 ' + (msg.people.length + 1) + ' 人 · 你' + msg.people.map((n) => '、' + n).join('')
    if (msg.track !== undefined) tracks.set(msg.track, msg)
    if (msg.hide !== undefined) hide(tracks.get(msg.hide))
    if (msg.drop !== undefined) {
      hide(tracks.get(msg.drop))
      tracks.delete(msg.drop)
    }
    if (msg.muted) {
      stop('mic')
      alertUser('主持人已将你静音。')
    }
  }
  ws.onclose = (e) => {
    active = false
    clearTimeout(timeout)
    stop('mic')
    stop('cam')
    for (const track of tracks.values()) hide(track)
    ctx.close()
    $('#lobby').hidden = false
    $('#call').hidden = true
    current = null
    joining = false
    join.disabled = false
    setStatus(e.reason || '连接已断开，请核对网络后重新加入。')
    if (e.code !== 1000) timer = setTimeout(preview, 5500)
  }
}
form.onsubmit = (e) => {
  e.preventDefault()
  if (joining || current || !$('#name').value.trim()) return
  joining = true
  clearTimeout(timer)
  join.disabled = true
  setStatus('正在连接会议…')
  try {
    const ctx = new AudioContext()
    ctx.resume()
    current = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/call')
    startCall(ctx, current)
  } catch {
    joining = false
    join.disabled = false
    setStatus('请使用新版 Edge、Chrome 或 Safari 浏览器打开链接。')
  }
}
window.addEventListener('pagehide', () => current?.close())
preview()
