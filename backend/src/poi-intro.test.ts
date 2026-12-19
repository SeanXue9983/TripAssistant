import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { loadSettings } from './config/settings.js';
import { buildServer } from './server.js';

const secrets = ['llm-secret-value'];

const configured = {
  ...loadSettings({}),
  logLevel: 'silent',
  llm: { apiKey: 'llm-secret-value', baseUrl: 'http://127.0.0.1:9/v1', model: 'test-model', timeoutMs: 1000 },
};

const dataDirs: string[] = [];
const newSettings = (overrides: Partial<ReturnType<typeof loadSettings>> = {}) => {
  const dataDir = mkdtempSync(join(tmpdir(), 'trip-intro-'));
  dataDirs.push(dataDir);
  return { ...configured, dataDir, ...overrides };
};

afterAll(() => {
  for (const dir of dataDirs) rmSync(dir, { recursive: true, force: true });
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const chunk = (delta: Record<string, unknown>, finishReason: string | null = null) =>
  JSON.stringify({
    id: 'chatcmpl-1',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'test-model',
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  });

const sseResponse = (lines: string[]) =>
  new Response(lines.map((line) => `data: ${line}`).join('\n\n') + '\n\ndata: [DONE]\n\n', {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });

describe('GET /api/places/:poiId/intro', () => {
  it('用模型生成介绍并返回', async () => {
    const bodies: unknown[] = [];
    const fake = async (input: string | URL | Request, init?: RequestInit) => {
      if (!String(input).includes('/chat/completions')) return new Response('not prepared', { status: 404 });
      bodies.push(JSON.parse(String(init?.body ?? '{}')));
      return sseResponse([chunk({ role: 'assistant', content: '灵隐寺是杭州著名的千年古刹，香火鼎盛。' }), chunk({}, 'stop')]);
    };
    vi.stubGlobal('fetch', fake);
    const app = buildServer(newSettings(), { amapMinIntervalMs: 1, frontendDistDir: join(tmpdir(), 'trip-frontend-not-built') });
    try {
      const response = await app.inject({ method: 'GET', url: '/api/places/B023B02842/intro?name=%E7%81%B5%E9%9A%90%E5%AF%BA&city=%E6%9D%AD%E5%B7%9E' });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toEqual({ intro: '灵隐寺是杭州著名的千年古刹，香火鼎盛。' });
      const body = bodies[0] as { messages: Array<{ role: string; content: string | Array<{ type: string; text?: string }> }> };
      const lastUser = body.messages.filter((message) => message.role === 'user').at(-1);
      const userMessage = typeof lastUser?.content === 'string' ? lastUser.content : (lastUser?.content ?? []).map((block) => block.text ?? '').join('');
      expect(userMessage).toContain('灵隐寺');
      expect(userMessage).toContain('杭州');
    } finally {
      await app.close();
      vi.unstubAllGlobals();
    }
  });

  it('同一条 poiId 走缓存，不再调模型', async () => {
    let gatewayCalls = 0;
    const fake = async (input: string | URL | Request) => {
      if (!String(input).includes('/chat/completions')) return new Response('not prepared', { status: 404 });
      gatewayCalls += 1;
      return sseResponse([chunk({ role: 'assistant', content: '断桥残雪是西湖十景之一。' }), chunk({}, 'stop')]);
    };
    vi.stubGlobal('fetch', fake);
    const app = buildServer(newSettings(), { amapMinIntervalMs: 1, frontendDistDir: join(tmpdir(), 'trip-frontend-not-built') });
    try {
      const first = await app.inject({ method: 'GET', url: '/api/places/B001/intro?name=%E6%96%AD%E6%A1%A5%E6%AE%8B%E9%9B%AA' });
      const second = await app.inject({ method: 'GET', url: '/api/places/B001/intro?name=%E6%96%AD%E6%A1%A5%E6%AE%8B%E9%9B%AA' });
      expect(first.statusCode).toBe(200);
      expect(second.statusCode).toBe(200);
      expect(second.json()).toEqual(first.json());
      expect(gatewayCalls).toBe(1);
    } finally {
      await app.close();
      vi.unstubAllGlobals();
    }
  });

  it('没配模型时返回 503', async () => {
    const fake = async () => new Response('not prepared', { status: 404 });
    vi.stubGlobal('fetch', fake);
    const app = buildServer(
      newSettings({ llm: { apiKey: '', baseUrl: '', model: '', timeoutMs: 1000 } }),
      { amapMinIntervalMs: 1, frontendDistDir: join(tmpdir(), 'trip-frontend-not-built') },
    );
    try {
      const response = await app.inject({ method: 'GET', url: '/api/places/B001/intro?name=%E6%96%AD%E6%A1%A5%E6%AE%8B%E9%9B%AA' });
      expect(response.statusCode).toBe(503);
      expect(response.json().error.message).toContain('还没有配置模型');
    } finally {
      await app.close();
      vi.unstubAllGlobals();
    }
  });

  it('模型调用失败时返回 502', async () => {
    const fake = async (input: string | URL | Request) => {
      if (!String(input).includes('/chat/completions')) return new Response('not prepared', { status: 404 });
      return json({ error: { message: 'bad key' } }, 401);
    };
    vi.stubGlobal('fetch', fake);
    const app = buildServer(newSettings(), { amapMinIntervalMs: 1, frontendDistDir: join(tmpdir(), 'trip-frontend-not-built') });
    try {
      const response = await app.inject({ method: 'GET', url: '/api/places/B002/intro?name=%E9%9B%B7%E5%B3%B0%E5%A1%94' });
      expect(response.statusCode).toBe(502);
      expect(response.json().error.message).toContain('介绍');
    } finally {
      await app.close();
      vi.unstubAllGlobals();
    }
  });
});
