import type { FastifyPluginAsync } from 'fastify';
import { compile, obj, oneOf, opt, str } from '@earendil-works/pi-schema';
import type { SettingsStore } from '../config/settings-store.js';
import { generatePoiIntro } from '../services/planning/poi-intro.js';
import { PLACE_CATEGORY_IDS, type AmapService } from '../services/amap/service.js';
import { COORDINATE, pick, toLngLat, validate } from './validate.js';
import { HttpError } from './http-error.js';

const SuggestQuery = compile(
  obj({
    keyword: str({ minLength: 1, maxLength: 50 }),
    city: opt(str({ maxLength: 50, description: '限定在这座城市里找' })),
  }),
);

const ResolveQuery = compile(
  obj({
    keyword: str({ minLength: 1, maxLength: 50 }),
    poiId: opt(str({ pattern: '^[A-Za-z0-9]+$', description: '从输入提示里选的地点编号' })),
    district: opt(str({ minLength: 1, maxLength: 60, description: '从输入提示里带过来的上级行政区' })),
  }),
);

const SearchQuery = compile(
  obj({
    keyword: opt(str({ minLength: 1, maxLength: 50 })),
    category: opt(oneOf(PLACE_CATEGORY_IDS)),
    region: opt(str({ minLength: 1, maxLength: 50, description: '城市名或区县名' })),
    center: opt(COORDINATE),
    radius: opt(str({ pattern: '^\\d{1,5}$', description: '周边搜索的半径，米，默认 2000' })),
    page: opt(str({ pattern: '^[1-9]\\d{0,2}$', description: '页码，从 1 开始' })),
    pageSize: opt(str({ pattern: '^[1-9]\\d?$', description: '每页条数，最多 25' })),
  }),
);

const DetailParams = compile(obj({ poiId: str({ pattern: '^[A-Za-z0-9]+$' }) }));

const IntroQuery = compile(
  obj({
    name: str({ minLength: 1, maxLength: 60, description: '站点名，给模型当介绍主题' }),
    city: opt(str({ maxLength: 60 })),
  }),
);

export interface AmapRoutesOptions {
  amap: AmapService;
  /** 生成景点介绍时读模型配置。 */
  store: SettingsStore;
}

/** 地点相关接口：补全、目的地解析、搜索、详情、介绍。 */
export const placesRoutes: FastifyPluginAsync<AmapRoutesOptions> = async (app, { amap, store }) => {
  app.get('/api/places/suggest', async (request, reply) => {
    const query = validate(SuggestQuery, pick(request.query, 'keyword', 'city'), reply);
    if (!query) return;
    return { suggestions: await amap.suggest(query.keyword, query.city) };
  });

  app.get('/api/places/resolve', async (request, reply) => {
    const query = validate(ResolveQuery, pick(request.query, 'keyword', 'poiId', 'district'), reply);
    if (!query) return;
    return { destination: await amap.resolveDestination(query.keyword, { poiId: query.poiId, district: query.district }) };
  });

  app.get('/api/places/search', async (request, reply) => {
    const query = validate(
      SearchQuery,
      pick(request.query, 'keyword', 'category', 'region', 'center', 'radius', 'page', 'pageSize'),
      reply,
    );
    if (!query) return;
    return amap.search({
      keyword: query.keyword,
      category: query.category,
      region: query.region,
      center: query.center ? toLngLat(query.center) : undefined,
      radiusMeters: query.radius ? Number(query.radius) : undefined,
      page: query.page ? Number(query.page) : undefined,
      pageSize: query.pageSize ? Number(query.pageSize) : undefined,
    });
  });

  app.get('/api/places/:poiId', async (request, reply) => {
    const params = validate(DetailParams, pick(request.params, 'poiId'), reply);
    if (!params) return;
    return amap.placeDetail(params.poiId);
  });

  app.get('/api/places/:poiId/intro', async (request, reply) => {
    const params = validate(DetailParams, pick(request.params, 'poiId'), reply);
    if (!params) return;
    const query = validate(IntroQuery, pick(request.query, 'name', 'city'), reply);
    if (!query) return;
    const llm = store.get().llm;
    if (!llm.baseUrl || !llm.apiKey || !llm.model) {
      throw new HttpError(503, '还没有配置模型，请到设置里填写接口地址、API Key 和模型名');
    }
    try {
      return { intro: await generatePoiIntro(llm, params.poiId, query.name, query.city) };
    } catch (reason) {
      if (reason instanceof HttpError) throw reason;
      throw new HttpError(502, '景点介绍暂时生成不了，稍后再试');
    }
  });
};
