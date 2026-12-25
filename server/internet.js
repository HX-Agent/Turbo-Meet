// This listener is the tunnel's only upstream. Never forward requests to the host app.
import express from 'express'
import { createServer } from 'node:http'
import { WebSocketServer, WebSocket } from 'ws'
import { fileURLToPath } from 'node:url'
import { cfg } from './config.ts'
import { guestMeeting, guestInfo, admitGuest } from './api.js'
import { connectMedia } from './internet-media.js'

const files = fileURLToPath(new URL('../guest/', import.meta.url))

export function guestServer() {
  if (!cfg.trial || cfg.demo) throw Error('只允许独立试会空间启动访客入口')
  const app = express()
  const server = createServer(app)
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 122880, perMessageDeflate: false })
  const active = new Set()
  app.disable('x-powered-by')
  app.use((req, res, next) => {
    res.set({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy':
        "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; img-src 'self' blob:; connect-src 'self' wss:; form-action 'none'",
      'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()',
    })
    if (!cfg.guestOrigin || req.get('host') !== new URL(cfg.guestOrigin).host) return res.sendStatus(403)
    next()
  })
  app.get('/', (req, res) => res.sendFile('index.html', { root: files }))
  for (const file of ['guest.js', 'guest.css', 'mic.js'])
    app.get('/' + file, (req, res) => res.sendFile(file, { root: files }))
  app.get('/logo.svg', (req, res) => res.sendFile('logo.svg', { root: 'public' }))
  app.get('/ready', (req, res) => res.send('AMeet guest gateway'))
  app.post('/preview', express.json({ limit: '2kb' }), async (req, res) => {
    if (req.get('origin') !== cfg.guestOrigin) return res.sendStatus(403)
    res.json(guestInfo(await guestMeeting(req.body.mid, req.body)))
  })
  app.use((req, res) => res.sendStatus(404))
  app.use((err, req, res, next) => res.status(404).json({ error: '访客链接已失效，请联系主持人。' }))
  server.on('upgrade', (req, socket, head) => {
    const origin = cfg.guestOrigin
    if (
      !origin ||
      req.url !== '/call' ||
      req.headers.host !== new URL(origin).host ||
      req.headers.origin !== origin ||
      sockets.clients.size >= 16
    )
      return socket.destroy()
    sockets.handleUpgrade(req, socket, head, (ws) => {
      const timeout = setTimeout(() => ws.terminate(), 7000)
      ws.on('error', () => ws.terminate())
      ws.on('close', () => {
        clearTimeout(timeout)
        active.delete(ws)
      })
      ws.once('message', async (data, binary) => {
        clearTimeout(timeout)
        try {
          if (binary || data.length > 2048) throw Error()
          const body = JSON.parse(data)
          const m = await guestMeeting(body.mid, body)
          if (active.size >= 3) return ws.close(4001, '试会访客已满，请稍后再试')
          active.add(ws)
          const grant = await admitGuest(m, body)
          if (ws.readyState !== WebSocket.OPEN) return
          await connectMedia(ws, grant)
        } catch {
          ws.close(4002, '无法入会，请确认会议已开始、链接有效且已勾选必要授权')
        }
      })
    })
  })
  server.closeGuests = () => {
    for (const client of sockets.clients) client.terminate()
    server.close()
  }
  return server
}
