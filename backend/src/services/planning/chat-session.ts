// 行程对话会话：每个线路一个（内存里的）多轮 Agent。模型通过工具直接修改行程草稿，
// 一轮对话结束后把改动保存回线路存储；页面刷新不丢后端里的会话，后端重启才会丢。
import { Agent, type AgentTool } from '@earendil-works/pi-agent-core';
import { createModels, createProvider, type Model } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { arr, int, obj, oneOf, opt, str } from '@earendil-works/pi-schema';
import type { Trip } from '@trip/contract';
import type { LlmSettings } from '../../config/settings.js';
import type { AmapService } from '../amap/service.js';
import { TripConflictError, TripNotFoundError, type TripStore } from '../trips/trip-store.js';

export interface ChatTurnResult {
  reply: string;
  /** 改动后的完整线路（changed=false 时就是原样）。 */
  trip: Trip;
  changed: boolean;
  /** 本轮改动处数。 */
  changes: number;
}

export interface ChatDeps {
  llm: LlmSettings;
  amap: AmapService;
  trips: TripStore;
}

const DAY_BOUNDS = '那一天不存在（行程只有有限的天数）';

const SYSTEM_PROMPT = [
  '你是线路详情页里的行程助手，帮用户调整现有的行程。',
  '',
  '规则：',
  '- 动手前先用 get_itinerary 看一眼当前行程（行程可能刚被用户手动改过，别凭记忆）。',
  '- 只通过工具改行程；改动完成后用一两句中文告诉用户改了什么，不要复述整个行程。',
  '- 回复用 Markdown 排版，方便阅读：多个要点用列表（每条一行），关键信息（时间、地点名、结论）用**加粗**；不用表格、标题和代码块；列表前后留空行。',
  '- 加新站点必须先用 search_place 搜到地点，再用返回的 poiId 添加，不要编造地点。',
  '- 调整时间时注意前后衔接：相邻站点之间留出交通时间，别出现 13:00 结束下一站却写 12:30 开始的情况。',
  '- 用户的问题和行程无关时，简短回答并说明你只能帮忙改行程。',
  '- 全部用中文；语气自然，不写营销话术。',
].join('\n');

/** 工具名 → 给用户看的进行中文案。 */
const CHAT_TOOL_LABELS: Record<string, string> = {
  get_itinerary: '正在查看当前行程…',
  search_place: '正在搜索地点…',
  add_stop: '正在添加站点…',
  remove_stop: '正在删除站点…',
  move_stop: '正在移动站点…',
  update_stop: '正在修改站点信息…',
  set_day_title: '正在修改当天主题…',
  add_day: '正在新增一天…',
  remove_day: '正在删除一天…',
  set_title: '正在修改线路名称…',
};

class ChatSession {
  private agent?: Agent;
  private draft!: Trip;
  private baseUpdatedAt = '';
  private changes = 0;

  constructor(
    private readonly tripId: string,
    private readonly deps: ChatDeps,
  ) {}

  /** 一轮对话：取最新行程 → 跑 Agent → 保存改动。onProgress 把进行中的步骤推给前端。 */
  async send(message: string, onProgress?: (message: string) => void): Promise<ChatTurnResult> {
    const latest = await this.deps.trips.get(this.tripId);
    if (!latest) throw new TripNotFoundError();
    this.draft = JSON.parse(JSON.stringify(latest)) as Trip;
    this.baseUpdatedAt = latest.updatedAt;
    this.changes = 0;

    const agent = await this.ensureAgent();
    const progress = (text: string) => onProgress?.(text);
    const unsubscribe = agent.subscribe((event) => {
      if (event.type === 'tool_execution_start') {
        progress(CHAT_TOOL_LABELS[event.toolName] ?? '正在处理…');
      }
    });
    const timeout = setTimeout(() => agent.abort(), Math.max(30_000, this.deps.llm.timeoutMs));
    try {
      await agent.prompt(message);
      await agent.waitForIdle();
    } finally {
      unsubscribe();
      clearTimeout(timeout);
    }

    const replyText = this.lastAssistantText(agent);
    const errorMessage = agent.state.errorMessage?.trim();
    if (!replyText && errorMessage) {
      throw new Error(`模型没有返回结果：${errorMessage.slice(0, 140)}`);
    }

    const reply = replyText ?? (this.changes > 0 ? `已按你的要求调整了行程（${this.changes} 处改动）。` : '好，行程没有改动。');

    if (this.changes === 0) {
      return { reply, trip: latest, changed: false, changes: 0 };
    }

    try {
      const saved = await this.deps.trips.save(this.tripId, this.toContent(), this.baseUpdatedAt);
      return { reply, trip: saved, changed: true, changes: this.changes };
    } catch (error) {
      if (error instanceof TripConflictError) {
        throw new Error('这条线路在别处被改过，刚才的调整没有保存。请刷新页面后再试一次。');
      }
      throw error;
    }
  }

  private toContent() {
    const trip = this.draft;
    return {
      title: trip.title,
      coverUrl: trip.coverUrl,
      destination: trip.destination,
      origin: trip.origin,
      schedule: trip.schedule,
      days: trip.days,
      advice: trip.advice,
      climateNote: trip.climateNote,
      status: trip.status,
      source: trip.source,
      preferences: trip.preferences,
    };
  }

  private lastAssistantText(agent: Agent): string | undefined {
    const messages = agent.state.messages;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (!message || message.role !== 'assistant') continue;
      const content = message.content;
      if (!Array.isArray(content)) continue;
      const text = content
        .filter((block) => block.type === 'text')
        .map((block) => (block as { text: string }).text)
        .join('')
        .trim();
      if (text) return text;
    }
    return undefined;
  }

  private async ensureAgent(): Promise<Agent> {
    if (this.agent) return this.agent;
    if (!this.deps.llm.baseUrl || !this.deps.llm.apiKey || !this.deps.llm.model) {
      throw new Error('还没有配置模型，请到设置里填写接口地址、API Key 和模型名');
    }
    const models = createModels();
    const gatewayModel: Model<'openai-completions'> = {
      id: this.deps.llm.model,
      name: this.deps.llm.model,
      api: 'openai-completions',
      provider: 'trip-gateway',
      baseUrl: this.deps.llm.baseUrl,
      reasoning: false,
      input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128_000,
      maxTokens: 32_768,
    };
    models.setProvider(
      createProvider({
        id: 'trip-gateway',
        name: '模型网关',
        baseUrl: this.deps.llm.baseUrl,
        auth: { apiKey: { name: '模型网关 API Key', resolve: async () => ({ auth: { apiKey: this.deps.llm.apiKey } }) } },
        models: [gatewayModel],
        api: openAICompletionsApi(),
      }),
    );
    const model = models.getModel('trip-gateway', this.deps.llm.model);
    if (!model) throw new Error(`模型“${this.deps.llm.model}”不在网关的模型列表里`);

    const session = this;
    const tools: AgentTool<any>[] = [
      {
        name: 'get_itinerary',
        label: '查看行程',
        description: '拿到当前行程的完整内容（含每个站点的 id）。动手改之前先看这个。',
        parameters: obj({}),
        execute: async () => {
          const text = JSON.stringify(
            {
              title: session.draft.title,
              schedule: session.draft.schedule,
              days: session.draft.days.map((day, index) => ({
                dayIndex: index,
                title: day.title ?? '',
                date: day.date ?? '',
                stops: day.stops.map((stop) => ({
                  id: stop.id,
                  name: stop.name,
                  kind: stop.kind,
                  startTime: stop.startTime ?? '',
                  minutes: stop.minutes ?? undefined,
                  cost: stop.cost ?? undefined,
                  note: stop.note ?? '',
                })),
              })),
            },
            null,
            0,
          );
          return { content: [{ type: 'text', text }], details: undefined };
        },
      },
      {
        name: 'search_place',
        label: '搜索地点',
        description: '在高德上搜地点，返回带 poiId 的列表；加新站点时用这里的 poiId。',
        parameters: obj({ keyword: str({ minLength: 1 }), category: opt(oneOf(['sight', 'meal', 'lodging', 'shopping'])) }),
        execute: async (_id, params) => {
          const page = await session.deps.amap.search({ keyword: params.keyword, category: params.category, center: session.draft.destination.location, radiusMeters: 10_000, pageSize: 6 });
          if (page.places.length === 0) return { content: [{ type: 'text', text: '没有找到相关地点。' }], details: undefined };
          const lines = page.places.map((place) => `- ${place.name}｜poiId:${place.poiId}｜${place.address ?? ''}${place.cost ? `｜人均¥${place.cost}` : ''}`);
          return { content: [{ type: 'text', text: lines.join('\n') }], details: undefined };
        },
      },
      {
        name: 'add_stop',
        label: '添加站点',
        description: '在某一天末尾加一个站点。poiId 来自 search_place 的结果。',
        parameters: obj({
          dayIndex: int({ minimum: 0, description: '第几天，从 0 开始' }),
          poiId: str({ description: 'search_place 返回的地点编号' }),
          startTime: opt(str({ pattern: '^\\d{2}:\\d{2}$' })),
          minutes: opt(int({ minimum: 0 })),
          note: opt(str()),
        }),
        execute: async (_id, params) => {
          const day = session.draft.days[params.dayIndex];
          if (!day) return session.toolError(DAY_BOUNDS);
          const place = await session.deps.amap.placeDetail(params.poiId);
          day.stops.push({
            id: crypto.randomUUID().slice(0, 8),
            kind: session.kindOf(place.category),
            name: place.name,
            poiId: place.poiId,
            address: place.address,
            location: place.location,
            startTime: params.startTime,
            minutes: params.minutes,
            cost: place.cost,
            note: params.note,
          });
          return session.toolDone(`已把「${place.name}」加到第 ${params.dayIndex + 1} 天`);
        },
      },
      {
        name: 'remove_stop',
        label: '删除站点',
        description: '按 id 删除一个站点。',
        parameters: obj({ stopId: str() }),
        execute: async (_id, params) => {
          for (const [dayIndex, day] of session.draft.days.entries()) {
            const index = day.stops.findIndex((stop) => stop.id === params.stopId);
            if (index >= 0) {
              const [removed] = day.stops.splice(index, 1);
              return session.toolDone(`已删除第 ${dayIndex + 1} 天的「${removed?.name ?? ''}」`);
            }
          }
          return session.toolError('没有找到这个站点，先用 get_itinerary 确认 id');
        },
      },
      {
        name: 'move_stop',
        label: '移动站点',
        description: '把站点挪到某一天的某个位置（position 从 0 开始，不填就放到末尾）。',
        parameters: obj({ stopId: str(), dayIndex: int({ minimum: 0 }), position: opt(int({ minimum: 0 })) }),
        execute: async (_id, params) => {
          for (const day of session.draft.days) {
            const index = day.stops.findIndex((stop) => stop.id === params.stopId);
            if (index >= 0) {
              const [item] = day.stops.splice(index, 1);
              if (!item) return session.toolError('站点不见了，先用 get_itinerary 确认');
              const target = session.draft.days[params.dayIndex];
              if (!target) return session.toolError(DAY_BOUNDS);
              const position = Math.min(params.position ?? target.stops.length, target.stops.length);
              target.stops.splice(position, 0, item);
              return session.toolDone(`已把「${item.name}」移到第 ${params.dayIndex + 1} 天${params.position === undefined ? '末尾' : `第 ${position + 1} 位`}`);
            }
          }
          return session.toolError('没有找到这个站点，先用 get_itinerary 确认 id');
        },
      },
      {
        name: 'update_stop',
        label: '修改站点',
        description: '改一个站点的名称、到达时间、停留分钟、费用或备注。只传要改的字段，传空字符串表示清掉。',
        parameters: obj({
          stopId: str(),
          name: opt(str()),
          startTime: opt(str({ pattern: '^\\d{2}:\\d{2}$|^$' })),
          minutes: opt(int({ minimum: 0 })),
          cost: opt(int({ minimum: 0 })),
          note: opt(str()),
        }),
        execute: async (_id, params) => {
          for (const day of session.draft.days) {
            const stop = day.stops.find((item) => item.id === params.stopId);
            if (!stop) continue;
            const touched: string[] = [];
            if (params.name !== undefined && params.name.trim()) {
              stop.name = params.name.trim();
              touched.push(`名称改为「${stop.name}」`);
            }
            if (params.startTime !== undefined) {
              stop.startTime = params.startTime || undefined;
              touched.push(`到达时间改为 ${stop.startTime ?? '（已清除）'}`);
            }
            if (params.minutes !== undefined) {
              stop.minutes = params.minutes;
              touched.push(`停留 ${stop.minutes} 分钟`);
            }
            if (params.cost !== undefined) {
              stop.cost = params.cost;
              touched.push(`费用 ¥${stop.cost}`);
            }
            if (params.note !== undefined) {
              stop.note = params.note || undefined;
              touched.push(`备注改为「${stop.note ?? '（已清除）'}」`);
            }
            if (touched.length === 0) return session.toolError('没有给出任何要改的字段');
            return session.toolDone(`已把「${stop.name}」的${touched.join('、')}`);
          }
          return session.toolError('没有找到这个站点，先用 get_itinerary 确认 id');
        },
      },
      {
        name: 'set_day_title',
        label: '改一天的主题',
        description: '给某一天起个主题名。',
        parameters: obj({ dayIndex: int({ minimum: 0 }), title: str({ minLength: 1 }) }),
        execute: async (_id, params) => {
          const day = session.draft.days[params.dayIndex];
          if (!day) return session.toolError(DAY_BOUNDS);
          day.title = params.title.trim();
          return session.toolDone(`第 ${params.dayIndex + 1} 天的主题改为「${day.title}」`);
        },
      },
      {
        name: 'add_day',
        label: '加一天',
        description: '在行程末尾加一天，返回新一天的 dayIndex。',
        parameters: obj({}),
        execute: async () => {
          session.draft.days.push({ stops: [] });
          const index = session.draft.days.length - 1;
          session.syncSchedule();
          return session.toolDone(`已加到 ${session.draft.days.length} 天（新的一天 dayIndex=${index}）`);
        },
      },
      {
        name: 'remove_day',
        label: '删一天',
        description: '删掉某一天（连同里面的站点），行程至少要留一天。',
        parameters: obj({ dayIndex: int({ minimum: 0 }) }),
        execute: async (_id, params) => {
          if (session.draft.days.length <= 1) return session.toolError('行程至少要保留一天');
          const day = session.draft.days[params.dayIndex];
          if (!day) return session.toolError(DAY_BOUNDS);
          session.draft.days.splice(params.dayIndex, 1);
          session.syncSchedule();
          return session.toolDone(`已删除第 ${params.dayIndex + 1} 天`);
        },
      },
      {
        name: 'set_title',
        label: '改线路名称',
        description: '改整条线路的名称。',
        parameters: obj({ title: str({ minLength: 1, maxLength: 60 }) }),
        execute: async (_id, params) => {
          const previous = session.draft.title;
          session.draft.title = params.title.trim();
          return session.toolDone(`线路名称从「${previous}」改为「${session.draft.title}」`);
        },
      },
    ];

    this.agent = new Agent({
      streamFn: (streamModel, streamContext, options) => models.streamSimple(streamModel, streamContext, options),
      initialState: { model, systemPrompt: SYSTEM_PROMPT, tools },
      toolExecution: 'sequential',
    });
    return this.agent;
  }

  private kindOf(category: string): 'sight' | 'meal' | 'lodging' | 'shopping' | 'transport' {
    return category === 'meal' || category === 'lodging' || category === 'shopping' || category === 'transport' ? category : 'sight';
  }

  /** 天数变化后，让固定时间的结束日期 / 灵活时间的天数跟着对齐。 */
  private syncSchedule(): void {
    const draft = this.draft;
    if (draft.schedule.mode === 'fixed') {
      const start = new Date(draft.schedule.startDate);
      if (Number.isNaN(start.getTime())) return;
      const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + draft.days.length - 1);
      const pad = (value: number) => String(value).padStart(2, '0');
      draft.schedule = { ...draft.schedule, endDate: `${end.getFullYear()}-${pad(end.getMonth() + 1)}-${pad(end.getDate())}` };
      draft.days = draft.days.map((day, index) => {
        const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index);
        return { ...day, date: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` };
      });
    } else {
      draft.schedule = { ...draft.schedule, days: draft.days.length };
    }
  }

  private toolError(message: string) {
    return { content: [{ type: 'text' as const, text: message }], details: undefined, isError: true };
  }

  private toolDone(message: string) {
    this.changes += 1;
    return { content: [{ type: 'text' as const, text: message }], details: undefined };
  }
}

export class ChatSessionManager {
  private readonly sessions = new Map<string, ChatSession>();

  constructor(private readonly deps: (llm: LlmSettings) => Omit<ChatDeps, 'llm'>) {}

  async send(
    tripId: string,
    llm: LlmSettings,
    message: string,
    onProgress?: (message: string) => void,
  ): Promise<ChatTurnResult> {
    let session = this.sessions.get(tripId);
    if (!session) {
      session = new ChatSession(tripId, { ...this.deps(llm), llm });
      this.sessions.set(tripId, session);
    }
    return session.send(message, onProgress);
  }

  forget(tripId: string): void {
    this.sessions.delete(tripId);
  }
}
