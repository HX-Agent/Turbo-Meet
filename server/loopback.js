import os from 'node:os'
import net from 'node:net'
import dgram from 'node:dgram'
// Windows WebRTC may omit every loopback ICE candidate. Advertise the host's
// WSL adapter while restricting relay traffic to the host's own addresses.
const interfaces = os.networkInterfaces()
export const adapter = Object.entries(interfaces)
  .find(([k]) => /^vEthernet \(WSL/i.test(k))?.[1]
  .find((i) => i.family === 'IPv4')?.address
export function relay(tcpPort = 7881, udpPort = 7882) {
  if (!adapter) return []
  const local = () =>
    new Set(
      Object.values(os.networkInterfaces())
        .flat()
        .map((i) => i.address),
    )
  const addresses = local()
  const tcp = net.createServer((s) => {
    if (!addresses.has(s.remoteAddress)) return s.destroy()
    const c = net.connect(tcpPort, '127.0.0.1')
    for (const [a, b] of [
      [s, c],
      [c, s],
    ]) {
      a.on('error', () => b.destroy())
      a.on('close', () => b.destroy())
      a.pipe(b)
    }
  })
  tcp.listen(tcpPort, adapter)
  const udp = dgram.createSocket('udp4'),
    peers = new Map()
  udp.on('message', (buf, { address, port }) => {
    if (!addresses.has(address)) return
    const key = address + ':' + port
    let peer = peers.get(key)
    if (!peer) {
      if (peers.size >= 256) return
      const socket = dgram.createSocket('udp4')
      peer = { socket }
      peers.set(key, peer)
      socket.on('error', () => {})
      socket.on('message', (b) => udp.send(b, port, address))
      socket.connect(udpPort, '127.0.0.1', () => socket.send(buf))
    } else if (peer.socket.remoteAddress)
      try {
        peer.socket.send(buf)
      } catch {}
    clearTimeout(peer.timer)
    peer.timer = setTimeout(() => {
      peers.delete(key)
      peer.socket.close()
    }, 60000)
  })
  udp.bind(udpPort, adapter)
  return [tcp, udp]
}
