import { Agent } from '@earendil-works/pi-agent-core';
import { createModels, createProvider, type Model } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import type { LlmSettings } from '../../config/settings.js';

const SYSTEM_PROMPT = [
  '你是旅游景点的资料编辑。用 2~3 句中文客观介绍这个景点：它是什么、有什么值得看的、适合什么样的游客。',
  '不编造具体数据（价格、电话、营业时间）；没有把握的信息就写笼统一些。',
  '不写营销话术，不用 Markdown 标记，直接输出纯文本。',
].join('\n');

/** 介绍按地点缓存 24 小时：内容不随时间变，没必要反复花模型的调用。 */
const INTRO_TTL_MS = 24 * 60 * 60 * 1000;
const introCache = new Map<string, { at: number; intro: string }>();

/**
 * 生成一个景点的介绍文案（纯文本）。
 * 高德的 deep_info（景区官方介绍）是付费扩展字段，普通密钥拿不到，所以这里用模型按地名写一段，
 * 前端会标注“AI 生成”。同一条 poiId 的结果缓存复用。
 */
export async function generatePoiIntro(llm: LlmSettings, poiId: string, name: string, city?: string): Promise<string> {
  const cached = introCache.get(poiId);
  if (cached && Date.now() - cached.at < INTRO_TTL_MS) return cached.intro;

  const agent = buildGatewayAgent(llm);
  const timeout = setTimeout(() => agent.abort(), Math.max(30_000, llm.timeoutMs));
  try {
    await agent.prompt(`请介绍景点「${name}」${city ? `（位于${city}）` : ''}。`);
    await agent.waitForIdle();
  } finally {
    clearTimeout(timeout);
  }

  const intro = lastAssistantText(agent);
  const errorMessage = agent.state.errorMessage?.trim();
  if (!intro) throw new Error(errorMessage ? `模型没有返回介绍：${errorMessage.slice(0, 140)}` : '模型没有返回介绍');

  introCache.set(poiId, { at: Date.now(), intro });
  return intro;
}

/** 用设置里的网关配置造一个无工具的一次性 Agent（和 chat-session 的网关接入方式一致）。 */
function buildGatewayAgent(llm: LlmSettings): Agent {
  if (!llm.baseUrl || !llm.apiKey || !llm.model) {
    throw new Error('还没有配置模型，请到设置里填写接口地址、API Key 和模型名');
  }
  const models = createModels();
  const gatewayModel: Model<'openai-completions'> = {
    id: llm.model,
    name: llm.model,
    api: 'openai-completions',
    provider: 'trip-gateway',
    baseUrl: llm.baseUrl,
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
      baseUrl: llm.baseUrl,
      auth: { apiKey: { name: '模型网关 API Key', resolve: async () => ({ auth: { apiKey: llm.apiKey } }) } },
      models: [gatewayModel],
      api: openAICompletionsApi(),
    }),
  );
  const model = models.getModel('trip-gateway', llm.model);
  if (!model) throw new Error(`模型“${llm.model}”不在网关的模型列表里`);
  return new Agent({
    streamFn: (streamModel, streamContext, options) => models.streamSimple(streamModel, streamContext, options),
    initialState: { model, systemPrompt: SYSTEM_PROMPT, tools: [] },
    toolExecution: 'sequential',
  });
}

function lastAssistantText(agent: Agent): string | undefined {
  const messages = agent.state.messages;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role !== 'assistant') continue;
    const content = message.content;
    if (!Array.isArray(content)) continue;
    const text = content
      .filter((block) => (block as { type?: string }).type === 'text')
      .map((block) => (block as { text: string }).text)
      .join('')
      .trim();
    if (text) return text;
  }
  return undefined;
}
