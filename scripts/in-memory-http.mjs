import http from 'node:http';
import { duplexPair } from 'node:stream';

// Run actual HTTP parsers and WebSocket upgrades without binding a TCP port.
export function loopback(server, address = '127.0.0.1') {
  const agent = new http.Agent({ keepAlive: false });
  agent.createConnection = () => {
    const [client, peer] = duplexPair();
    peer.remoteAddress = address;
    for (const socket of [client, peer]) {
      socket.setTimeout = socket.setNoDelay = socket.setKeepAlive = () => socket;
      socket.ref = socket.unref = () => socket;
    }
    server.emit('connection', peer);
    return client;
  };
  const request = (url, { method, headers, body, signal } = {}) => new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers, agent, signal }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve(new Response(res.statusCode === 204 ? null : Buffer.concat(chunks), {
        status: res.statusCode, headers: res.headers,
      })));
    });
    req.on('error', reject);
    req.end(body);
  });
  return { agent, request };
}
