import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { loadSettings } from './config/settings.js';
import { buildServer } from './server.js';

const configured = {
  ...loadSettings({}),
  logLevel: 'silent',
  llm: { apiKey: 'llm-secret-value', baseUrl: 'http://127.0.0.1:8787/v1', model: 'test-model', timeoutMs: 15_000 },
  amap: {
    webKey: 'webkey-secret-value',
    webSecret: '',
    jsKey: 'jskey-secret-value',
    securityCode: 'code-secret-value',
  },
};

const dataDirs: string[] = [];
const newSettings = () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'trip-chat-'));
  dataDirs.push(dataDir);
  return { ...configured, dataDir };
};

afterAll(() => {
  for (const dir of dataDirs) rmSync(dir, { recursive: true, force: true });
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const amapOk = (body: Record<string, unknown>) => json({ status: '1', info: 'OK', infocode: '10000', ...body });

const DEMO_TRIP = {
  title: '杭州 2 日',
  destination: { name: '杭州市', location: { lng: 120.155, lat: 30.274 }, adcode: '330100' },
  schedule: { mode: 'fixed', startDate: '2026-12-08', endDate: '2026-12-09' },
  days: [
    {
      title: '西湖边',
      stops: [
        { id: 's1', kind: 'sight', name: '断桥残雪', location: { lng: 120.155, lat: 30.274 }, startTime: '09:00', minutes: 40 },
        { id: 's2', kind: 'meal', name: '楼外楼', location: { lng: 120.146, lat: 30.252 }, cost: 95 },
      ],
    },
    { title: '运河', stops: [{ id: 's3', kind: 'sight', name: '拱宸桥', location: { lng: 120.157, lat: 30.329 } }] },
  ],
  status: 'ready',
  source: 'ai',
  preferences: {},
};

async function withChatServer(
  overrides: Record<string, () => Response>,
  run: (app: ReturnType<typeof buildServer>) => Promise<void>,
) {
  const fetchImpl = async (input: string | URL) => {
    const url = new URL(String(input));
    const override = overrides[url.pathname];
    if (override) return override();
    switch (url.pathname) {
      case '/v5/place/detail':
        return amapOk({ pois: [{ name: '灵隐寺', id: 'B023B02842', address: '西湖区法云弄1号', location: '120.101406,30.240826', typecode: '110105', business: { cost: '45' } }] });
      default:
        return new Response('not prepared', { status: 404 });
    }
  };
  const app = buildServer(newSettings(), { amapMinIntervalMs: 1, fetchImpl: fetchImpl as typeof fetch });
  try {
    await run(app);
  } finally {
    await app.close();
  }
}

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

const DEMO_ITINERARY = {
  title: '杭州 2 日精选',
  days: [
    { title: '湖边一天', stops: [{ candidate: 1, startTime: '09:00', minutes: 90, note: '早上人少' }] },
    { stops: [{ candidate: 1 }] },
  ],
  advice: '记得带伞',
};

/** 一轮对话的假模型：按脚本依次发工具调用，最后收尾。 */
function stubChat(script: Array<{ tool?: string; args?: unknown; text?: string }>, seenBodies: unknown[] = []): void {
  const fake = async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).includes('/chat/completions')) {
      return new Response('not prepared', { status: 404 });
    }
    const body = JSON.parse(String(init?.body ?? '{}'));
    seenBodies.push(body);
    const step = script[seenBodies.length - 1] ?? script.at(-1);
    if (!step) return sseResponse([chunk({ role: 'assistant', content: '好' }), chunk({}, 'stop')]);
    if (step.tool) {
      return sseResponse([
        chunk({ role: 'assistant' }),
        chunk({ tool_calls: [{ index: 0, id: `call_${seenBodies.length}`, type: 'function', function: { name: step.tool, arguments: JSON.stringify(step.args ?? {}) } }] }),
        chunk({}, 'tool_calls'),
      ]);
    }
    return sseResponse([chunk({ role: 'assistant', content: step.text ?? '好' }), chunk({}, 'stop')]);
  };
  vi.stubGlobal('fetch', fake);
}

const DEMO_TRIP_REQUEST = { message: '断桥残雪多待一会儿' };

/** 解析对话流的 NDJSON 事件行。 */
function parseEvents(body: string): Array<Record<string, any>> {
  return body
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

describe('/api/trips/:id/chat', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('流式返回进度并保存改动', async () => {
    const seen: unknown[] = [];
    stubChat([{ tool: 'update_stop', args: { stopId: 's1', minutes: 120 } }, { text: '已把断桥残雪的停留时间改到 2 小时。' }], seen);
    await withChatServer({}, async (app) => {
      const created = (await app.inject({ method: 'POST', url: '/api/trips', payload: DEMO_TRIP })).json();

      const response = await app.inject({ method: 'POST', url: `/api/trips/${created.id}/chat`, payload: { message: '断桥残雪多待一会儿' } });
      expect(response.statusCode).toBe(200);
      expect(response.headers['content-type']).toContain('application/x-ndjson');

      const events = parseEvents(response.body);
      const progress = events.filter((event) => event.type === 'progress');
      expect(progress.length).toBeGreaterThan(0);
      expect(progress[0]?.message).toBeTruthy();
      const done = events.at(-1)!;
      expect(done).toMatchObject({ type: 'done', changed: true, changes: 1, reply: '已把断桥残雪的停留时间改到 2 小时。' });
      expect(done.trip.days[0].stops[0]).toMatchObject({ minutes: 120 });

      const trip = (await app.inject({ method: 'GET', url: `/api/trips/${created.id}` })).json();
      expect(trip.days[0].stops[0]).toMatchObject({ minutes: 120 });
      expect(trip.days[0].stops[1].cost).toBe(95);
    });
  });

  it('多轮对话保留上下文：第二次请求带着之前的消息', async () => {
    const seen: unknown[] = [];
    stubChat([{ tool: 'update_stop', args: { stopId: 's2', cost: 88 } }, { text: '改好了。' }, { text: '嗯嗯。' }], seen);
    await withChatServer({}, async (app) => {
      const created = (await app.inject({ method: 'POST', url: '/api/trips', payload: DEMO_TRIP })).json();
      await app.inject({ method: 'POST', url: `/api/trips/${created.id}/chat`, payload: { message: '楼外楼便宜一点' } });
      const second = await app.inject({ method: 'POST', url: `/api/trips/${created.id}/chat`, payload: { message: '谢谢' } });

      const events = parseEvents(second.body);
      expect(events.at(-1)).toMatchObject({ type: 'done', changed: false });
      expect((await app.inject({ method: 'GET', url: `/api/trips/${created.id}` })).json().days[0].stops[1]).toMatchObject({ cost: 88 });

      const secondBody = seen[2] as { messages: Array<{ role: string }> };
      const roles = secondBody.messages.map((message) => message.role);
      expect(roles.filter((role) => role === 'user').length).toBeGreaterThanOrEqual(2);
      expect(roles).toContain('tool');
    });
  });

  it('没有改动时不保存，线路原样', async () => {
    const seen: unknown[] = [];
    stubChat([{ text: '我只是回答一下，不动行程。' }], seen);
    await withChatServer({}, async (app) => {
      const created = (await app.inject({ method: 'POST', url: '/api/trips', payload: DEMO_TRIP })).json();
      const before = (await app.inject({ method: 'GET', url: `/api/trips/${created.id}` })).json();

      const response = await app.inject({ method: 'POST', url: `/api/trips/${created.id}/chat`, payload: { message: '杭州有什么好吃的？' } });
      const events = parseEvents(response.body);
      expect(events.at(-1)).toMatchObject({ type: 'done', changed: false });

      const after = (await app.inject({ method: 'GET', url: `/api/trips/${created.id}` })).json();
      expect(after.updatedAt).toBe(before.updatedAt);
    });
  });

  it('模型编造 poiId：工具报错，行程不改', async () => {
    const seen: unknown[] = [];
    stubChat([{ tool: 'add_stop', args: { dayIndex: 0, poiId: 'BOGUS' } }, { text: '没加成。' }], seen);
    await withChatServer({ '/v5/place/detail': () => amapOk({ pois: [] }) }, async (app) => {
      const created = (await app.inject({ method: 'POST', url: '/api/trips', payload: DEMO_TRIP })).json();
      const response = await app.inject({ method: 'POST', url: `/api/trips/${created.id}/chat`, payload: { message: '加一个不存在的点' } });
      const events = parseEvents(response.body);
      expect(events.at(-1)).toMatchObject({ type: 'done', changed: false });
      expect((await app.inject({ method: 'GET', url: `/api/trips/${created.id}` })).json().days[0].stops).toHaveLength(2);
    });
  });

  it('消息为空时回 400，线路不存在时回 404', async () => {
    await withChatServer({}, async (app) => {
      const created = (await app.inject({ method: 'POST', url: '/api/trips', payload: DEMO_TRIP })).json();
      const empty = await app.inject({ method: 'POST', url: `/api/trips/${created.id}/chat`, payload: { message: '' } });
      expect(empty.statusCode).toBe(400);
      const missing = await app.inject({ method: 'POST', url: '/api/trips/nope/chat', payload: { message: '你好' } });
      expect(missing.statusCode).toBe(404);
    });
  });

  it('模型接口挂了：流里带失败事件', async () => {
    const fake = async (input: string | URL | Request) =>
      String(input).includes('/chat/completions') ? json({ error: 'bad key' }, 401) : new Response('not prepared', { status: 404 });
    vi.stubGlobal('fetch', fake);
    await withChatServer({}, async (app) => {
      const created = (await app.inject({ method: 'POST', url: '/api/trips', payload: DEMO_TRIP })).json();
      const response = await app.inject({ method: 'POST', url: `/api/trips/${created.id}/chat`, payload: { message: '你好' } });
      expect(response.statusCode).toBe(200);
      const events = parseEvents(response.body);
      expect(events.some((event) => event.type === 'failed' && event.message)).toBe(true);
    });
  });

  it('没有配置模型时回 503', async () => {
    await withChatServer({}, async (app) => {
      const settingsApp = buildServer({ ...newSettings(), llm: { apiKey: '', baseUrl: '', model: '', timeoutMs: 1000 } }, { amapMinIntervalMs: 1 });
      try {
        const created = (await settingsApp.inject({ method: 'POST', url: '/api/trips', payload: DEMO_TRIP })).json();
        const response = await settingsApp.inject({ method: 'POST', url: `/api/trips/${created.id}/chat`, payload: { message: '你好' } });
        expect(response.statusCode).toBe(503);
        expect(response.json().error.message).toContain('还没有配置模型');
      } finally {
        await settingsApp.close();
      }
    });
  });
});
