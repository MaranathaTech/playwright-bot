import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { WebSocket } from 'ws';
import type { AddressInfo } from 'net';
import { createServeServer } from '../../commands/serve.js';
import type { ExplorerLike } from '../../commands/serve.js';

const TOKEN = 'test-token-'.padEnd(40, 'x');

/** Explorer stand-in: records lifecycle calls and lets the test drive events. */
class StubExplorer extends EventEmitter implements ExplorerLike {
  calls: string[] = [];
  private finish!: () => void;
  explore(): Promise<never> {
    this.calls.push('explore');
    return new Promise((_resolve, reject) => { this.finish = () => reject(new Error('stopped')); });
  }
  pause(): void { this.calls.push('pause'); }
  resume(): void { this.calls.push('resume'); }
  stop(): void { this.calls.push('stop'); this.finish?.(); }
}

let server: ReturnType<typeof createServeServer>;
let explorers: StubExplorer[];
let port: number;

beforeEach(async () => {
  explorers = [];
  server = createServeServer({
    port: 0,
    token: TOKEN,
    loadFileConfig: async () => undefined,
    createExplorer: () => {
      const e = new StubExplorer();
      explorers.push(e);
      return e;
    },
  });
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  for (const client of server.clients) client.terminate();
  await new Promise((resolve) => server.close(resolve));
});

function connect(path: string, headers: Record<string, string> = {}): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers });
    ws.once('open', () => resolve(ws));
    ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    ws.once('error', reject);
  });
}

function nextMessage(ws: WebSocket, type: string): Promise<{ type: string; payload: Record<string, unknown> }> {
  return new Promise((resolve) => {
    const onMessage = (data: Buffer) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === type) {
        ws.off('message', onMessage);
        resolve(msg);
      }
    };
    ws.on('message', onMessage);
  });
}

describe('serve WebSocket server', () => {
  it('binds to loopback only', () => {
    expect((server.address() as AddressInfo).address).toBe('127.0.0.1');
  });

  it('rejects connections without the token', async () => {
    await expect(connect('/')).rejects.toThrow('HTTP 401');
    await expect(connect('/?token=wrong')).rejects.toThrow('HTTP 401');
  });

  it('rejects connections from foreign browser origins even with the token', async () => {
    await expect(connect(`/?token=${TOKEN}`, { Origin: 'https://evil.example' })).rejects.toThrow('HTTP 403');
  });

  it('accepts a local panel with the token and starts a run', async () => {
    const ws = await connect(`/?token=${TOKEN}`, { Origin: 'http://localhost:5173' });
    ws.send(JSON.stringify({ type: 'start', payload: { url: 'https://app.example.com' } }));
    const started = await nextMessage(ws, 'started');
    expect(started.payload.url).toBe('https://app.example.com');
    expect(explorers[0].calls).toEqual(['explore']);
    ws.close();
  });

  it('refuses unsafe start payloads', async () => {
    const ws = await connect(`/?token=${TOKEN}`);
    ws.send(JSON.stringify({ type: 'start', payload: { url: 'file:///etc/passwd' } }));
    const error = await nextMessage(ws, 'error');
    expect(String(error.payload.message)).toMatch(/http/);
    expect(explorers).toHaveLength(0);
    ws.close();
  });

  it('rejects a second start while a run is active, then allows one after stop', async () => {
    const ws = await connect(`/?token=${TOKEN}`);
    ws.send(JSON.stringify({ type: 'start', payload: { url: 'https://a.test' } }));
    await nextMessage(ws, 'started');
    ws.send(JSON.stringify({ type: 'start', payload: { url: 'https://b.test' } }));
    const error = await nextMessage(ws, 'error');
    expect(String(error.payload.message)).toMatch(/already running/);
    expect(explorers).toHaveLength(1);

    ws.send(JSON.stringify({ type: 'stop' }));
    await nextMessage(ws, 'stopped');
    ws.send(JSON.stringify({ type: 'start', payload: { url: 'https://b.test' } }));
    await nextMessage(ws, 'started');
    expect(explorers).toHaveLength(2);
    ws.close();
  });

  it('forwards pause and resume to the running explorer', async () => {
    const ws = await connect(`/?token=${TOKEN}`);
    ws.send(JSON.stringify({ type: 'start', payload: { url: 'https://a.test' } }));
    await nextMessage(ws, 'started');
    ws.send(JSON.stringify({ type: 'pause' }));
    await nextMessage(ws, 'paused');
    ws.send(JSON.stringify({ type: 'resume' }));
    await nextMessage(ws, 'resumed');
    expect(explorers[0].calls).toEqual(['explore', 'pause', 'resume']);
    ws.close();
  });

  it('reports a failing completion handler as an error instead of crashing', async () => {
    const ws = await connect(`/?token=${TOKEN}`);
    ws.send(JSON.stringify({ type: 'start', payload: { url: 'https://a.test', config: { jury: { enabled: false } } } }));
    await nextMessage(ws, 'started');
    explorers[0].emit('complete', { pages: null, flows: null });
    const error = await nextMessage(ws, 'error');
    expect(String(error.payload.message)).toMatch(/generate tests/i);
    ws.close();
  });

  it('stops the run when the client disconnects', async () => {
    const ws = await connect(`/?token=${TOKEN}`);
    ws.send(JSON.stringify({ type: 'start', payload: { url: 'https://a.test' } }));
    await nextMessage(ws, 'started');
    ws.close();
    await new Promise((r) => setTimeout(r, 100));
    expect(explorers[0].calls).toContain('stop');
  });
});
