// 后端接口的调用封装。路径都用相对的 /api：开发时走 Vite 的代理，部署时前后端同一个服务。
import type {
  Destination,
  LngLat,
  Place,
  PlacePage,
  PlanRequest,
  PlanSnapshot,
  PublicSettings,
  RouteLeg,
  SettingsPatch,
  Suggestion,
  TravelMode,
  Trip,
  TripContent,
  TripSummary,
  UserProfile,
  WeatherForecast,
} from '@trip/contract';

/** 接口返回的错误。message 是后端给的、可以直接给用户看的提示。 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError(0, '连不上后端服务，请确认服务已经启动');
  }

  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }

  if (!response.ok) {
    const message = (body as { error?: { message?: string } } | null)?.error?.message;
    throw new ApiError(response.status, message || `请求失败（HTTP ${response.status}）`);
  }
  return body as T;
}

const get = <T>(path: string) => request<T>(path, { headers: { accept: 'application/json' } });

const send = <T>(method: 'POST' | 'PUT', path: string, payload?: unknown, headers: Record<string, string> = {}) =>
  request<T>(path, {
    method,
    headers: { accept: 'application/json', ...(payload === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });

/** 把查询参数拼到路径后面；值为 undefined 的不带。 */
function withQuery(path: string, params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(name, String(value));
  }
  return search.size > 0 ? `${path}?${search}` : path;
}

export interface Health {
  status: string;
  llm: { configured: boolean; model: string | null };
  amap: { webKey: boolean; jsKey: boolean };
}

/** 前端加载高德地图要用的配置。JS API Key 本来就会出现在浏览器的请求地址里，安全密钥留在后端。 */
export interface MapConfig {
  jsKey: string;
  secured: boolean;
}

export interface ConnectionReport {
  ok: boolean;
  message: string;
}

export type PlaceCategoryId = 'sight' | 'meal' | 'lodging' | 'shopping' | 'airport' | 'trainStation';

export interface PlaceQuery {
  keyword?: string;
  category?: PlaceCategoryId;
  region?: string;
  center?: LngLat;
  radiusMeters?: number;
  page?: number;
  pageSize?: number;
}

const point = ({ lng, lat }: LngLat) => `${lng},${lat}`;

export const api = {
  health: () => get<Health>('/api/health'),
  mapConfig: () => get<MapConfig>('/api/map/config'),

  suggest: (keyword: string, city?: string) => get<{ suggestions: Suggestion[] }>(withQuery('/api/places/suggest', { keyword, city })),
  resolve: (keyword: string, hints: { poiId?: string; district?: string } = {}) =>
    get<{ destination: Destination }>(withQuery('/api/places/resolve', { keyword, ...hints })),
  searchPlaces: (query: PlaceQuery) =>
    get<PlacePage>(
      withQuery('/api/places/search', {
        keyword: query.keyword,
        category: query.category,
        region: query.region,
        center: query.center ? point(query.center) : undefined,
        radius: query.radiusMeters,
        page: query.page,
        pageSize: query.pageSize,
      }),
    ),
  place: (poiId: string) => get<Place>(`/api/places/${encodeURIComponent(poiId)}`),
  /** 景点介绍文案（模型按地名生成，后端按 poiId 缓存 24 小时）。 */
  poiIntro: (poiId: string, name: string, city?: string) =>
    get<{ intro: string }>(withQuery(`/api/places/${encodeURIComponent(poiId)}/intro`, { name, city })).then((body) => body.intro),

  weather: (adcode: string) => get<WeatherForecast>(withQuery('/api/weather', { adcode })),
  route: (mode: TravelMode, origin: LngLat, destination: LngLat, city?: string) =>
    get<{ route: RouteLeg }>(withQuery('/api/directions', { mode, origin: point(origin), destination: point(destination), city })),
  /** 一天的站点按驾车时间排成顺路的一条：第一个点固定为起点，返回原始下标的新顺序。 */
  optimizeOrder: (points: LngLat[]) => send<{ order: number[] }>('POST', '/api/directions/order', { points }),

  settings: () => get<PublicSettings>('/api/settings'),
  saveSettings: (patch: SettingsPatch) => send<PublicSettings>('PUT', '/api/settings', patch),
  resetSettings: () => request<PublicSettings>('/api/settings', { method: 'DELETE', headers: { accept: 'application/json' } }),
  testSettings: (patch?: SettingsPatch) => send<{ llm: ConnectionReport; amap: ConnectionReport }>('POST', '/api/settings/test', patch),
  listModels: (patch?: SettingsPatch) => send<{ models: string[] }>('POST', '/api/settings/models', patch),

  plan: {
    /** 发起一次 AI 规划，返回任务快照（含 taskId）。 */
    start: (request: PlanRequest) => send<PlanSnapshot>('POST', '/api/plan', request),
    snapshot: (taskId: string) => get<PlanSnapshot>(`/api/plan/${encodeURIComponent(taskId)}`),
    cancel: (taskId: string) => send<PlanSnapshot>('POST', `/api/plan/${encodeURIComponent(taskId)}/cancel`),
  },

  trips: () => get<{ trips: TripSummary[] }>('/api/trips'),  createTrip: (content: TripContent) => send<Trip>('POST', '/api/trips', content),
  trip: (id: string) => get<Trip>(`/api/trips/${encodeURIComponent(id)}`),
  /** 整条保存。带上上次拿到的 updatedAt：别处改过会报冲突（409）。 */
  saveTrip: (id: string, content: TripContent, updatedAt?: string) =>
    send<Trip>('PUT', `/api/trips/${encodeURIComponent(id)}`, content, updatedAt ? { 'if-match': `"${updatedAt}"` } : {}),
  deleteTrip: (id: string) => request<void>(`/api/trips/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  profile: {
    get: () => get<UserProfile>('/api/profile'),
    save: (profile: UserProfile) => send<UserProfile>('PUT', '/api/profile', profile),
  },
};

/** 把错误变成一句可以给用户看的话。 */
export function messageOf(error: unknown): string {
  if (error instanceof ApiError || error instanceof Error) return error.message;
  return String(error);
}
