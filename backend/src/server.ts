import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import Fastify, { type FastifyError, type FastifyRequest, type FastifyReply } from 'fastify';
import cors from '@fastify/cors';
import { loadSettings, repoRoot, type Settings } from './config/settings.js';
import { SettingsStore } from './config/settings-store.js';
import { AmapClient, AmapError, type AmapErrorKind } from './services/amap/client.js';
import { AmapService } from './services/amap/service.js';
import { TripConflictError, TripNotFoundError, TripStore } from './services/trips/trip-store.js';
import { directionsRoutes, weatherRoutes } from './routes/travel.js';
import { PlanTaskManager } from './services/planning/plan-tasks.js';
import { ChatSessionManager } from './services/planning/chat-session.js';
import { ProfileStore } from './services/profile/profile-store.js';
import { profileRoutes } from './routes/profile.js';
import { planRoutes } from './routes/plan.js';
import { serveFrontend } from './routes/frontend.js';
import { healthRoutes } from './routes/health.js';
import { HttpError } from './routes/http-error.js';
import { mapRoutes } from './routes/map.js';
import { placesRoutes } from './routes/places.js';
import { settingsRoutes } from './routes/settings.js';
import { tripRoutes } from './routes/trips.js';

export interface ServerOptions {
  /** 测试时替换网络请求。 */
  fetchImpl?: typeof fetch;
  /** 测试时把高德请求的间隔调小。 */
  amapMinIntervalMs?: number;
  /** 前端构建产物的目录，默认是 frontend/dist。 */
  frontendDistDir?: string;
}

const AMAP_ERROR_STATUS: Record<AmapErrorKind, number> = {
  invalid: 400,
  not_found: 404,
  network: 502,
  remote: 502,
  config: 503,
  quota: 503,
};

/** 统一的错误格式 { error: { message } }；内部细节只进日志，不回给前端。 */
function errorHandler(error: FastifyError, request: FastifyRequest, reply: FastifyReply) {
  if (error instanceof AmapError) {
    const status = AMAP_ERROR_STATUS[error.kind];
    if (status >= 500) request.log.warn(`高德接口调用失败：${error.message}`);
    reply.code(status).send({ error: { message: error.message, infocode: error.infocode || undefined } });
    return;
  }
  if (error instanceof TripNotFoundError || error instanceof TripConflictError) {
    reply.code(error instanceof TripNotFoundError ? 404 : 409).send({ error: { message: error.message } });
    return;
  }
  if (error instanceof HttpError) {
    if (error.statusCode >= 500) request.log.warn(error.message);
    reply.code(error.statusCode).send({ error: { message: error.message } });
    return;
  }

  const status = error.statusCode && error.statusCode >= 400 && error.statusCode < 600 ? error.statusCode : 500;
  if (status >= 500) request.log.error(error);
  reply.code(status).send({ error: { message: status >= 500 ? '服务器内部错误' : error.message || '请求失败' } });
}

export function buildServer(
  settings: Settings = loadSettings(),
  { fetchImpl = fetch, amapMinIntervalMs, frontendDistDir = resolve(repoRoot, 'frontend', 'dist') }: ServerOptions = {},
) {
  // 设置页填过的值覆盖在 .env 上面，客户端每次请求时才去读，保存后立刻生效
  const store = new SettingsStore(settings, resolve(settings.dataDir, 'runtime-settings.json'));
  const client = new AmapClient(() => store.get().amap, fetchImpl, { minIntervalMs: amapMinIntervalMs });
  const amap = new AmapService((path, params) => client.get(path, params));
  const trips = new TripStore(resolve(settings.dataDir, 'trips'));
  const profile = new ProfileStore(resolve(settings.dataDir, 'profile.json'));
  // 规划任务启动时才读设置，设置页改完立刻生效
  const plans = new PlanTaskManager(() => ({ settings: store.get(), amap, trips }));
  // 每条线路一个对话会话；llm 配置每轮都从设置里现读
  const chats = new ChatSessionManager((llm) => ({ amap, trips }));

  const app = Fastify({ logger: { level: settings.logLevel } });
  app.register(cors, { origin: settings.corsOrigins, credentials: true });
  app.setErrorHandler(errorHandler);
  // 不带请求体的请求也可能带着 content-type: application/json（不少请求库会这样），空请求体按 {} 处理
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => {
    const raw = String(body).trim();
    if (raw === '') {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(raw));
    } catch {
      done(new HttpError(400, '请求体不是合法的 JSON'), undefined);
    }
  });
  app.register(healthRoutes, { store });
  app.register(settingsRoutes, { store, fetchImpl });
  app.register(mapRoutes, { store, fetchImpl });
  app.register(placesRoutes, { amap, store });
  app.register(weatherRoutes, { amap });
  app.register(directionsRoutes, { amap });
  app.register(tripRoutes, { trips, store, chats });
  app.register(profileRoutes, { profile });
  app.register(planRoutes, { plans });
  serveFrontend(app, frontendDistDir);

  return app;
}

async function main() {
  const settings = loadSettings();
  const app = buildServer(settings);
  await app.listen({ host: settings.host, port: settings.port });
}

// 被测试或其他模块引入时不监听端口，只有作为入口执行时才启动服务。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
