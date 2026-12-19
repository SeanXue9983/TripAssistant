<script setup lang="ts">
// 线路详情页：展示 + 手动编辑。所有改动先落到本地草稿，自动保存到后端（If-Match 防互踩）。
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import type { AMapMap, AMapMarker, AMapNamespace, AMapOverlay } from '@/lib/amap-types';
import type { Destination, LngLat, Place, PlaceCategory, RouteLeg, Schedule, Stop, Trip, WeatherForecast } from '@trip/contract';
import { ApiError, api, messageOf, type PlaceCategoryId } from '@/lib/api';
import { renderMarkdown } from '@/lib/markdown';
import { formatDate, addDays, clockLabel, distanceLabel, durationLabel, scheduleDays, scheduleLabel, shortDate, toDate, weekdayLabel, yuan } from '@/lib/format';
import { openSettings } from '@/lib/app-config';
import { showToast } from '@/lib/toast';
import { tripToContent } from '@/lib/trip';
import AppIcon from '@/components/AppIcon.vue';
import ConfirmDialog from '@/components/ConfirmDialog.vue';
import DatePopover from '@/components/DatePopover.vue';
import DestinationField from '@/components/DestinationField.vue';
import MapView from '@/components/MapView.vue';
import PoiPanel from '@/components/PoiPanel.vue';

const route = useRoute();
const router = useRouter();

const trip = ref<Trip | null>(null);
const state = ref<'loading' | 'ready' | 'error'>('loading');
const errorText = ref('');
const midTab = ref<'itin' | 'wb'>('itin');
const activeDay = ref(0);
const weather = ref<WeatherForecast | null>(null);
const weatherState = ref<'loading' | 'ready' | 'out-of-range' | 'error'>('loading');
const arrival = ref<RouteLeg | null>(null);
const arrivalState = ref<'loading' | 'ready' | 'no-origin' | 'error'>('loading');

const DAY_COLORS = ['#2b6ef2', '#8a5cf0', '#0ea5a4', '#e5920f', '#d8437d', '#5b8def', '#7c9a1e'];
const dayColor = (index: number) => DAY_COLORS[index % DAY_COLORS.length] ?? '#2b6ef2';
const KIND_LABELS: Record<string, string> = { sight: '景点', meal: '美食', lodging: '酒店', shopping: '购物', transport: '交通' };
const KIND_OF_CATEGORY: Record<string, Stop['kind']> = { sight: 'sight', meal: 'meal', lodging: 'lodging', shopping: 'shopping', transport: 'transport' };
const labelOfPlace = (place: Place) => KIND_LABELS[KIND_OF_CATEGORY[place.category] ?? ''] ?? '地点';

async function load(): Promise<void> {
  state.value = 'loading';
  errorText.value = '';
  try {
    trip.value = await api.trip(String(route.params.id));
    state.value = 'ready';
    activeDay.value = 0;
    if (map && amap) drawStops();
    void loadWeather();
    void loadArrival();
    schedulePrefetch();
    prefetchPlaceDetails();
  } catch (reason) {
    state.value = 'error';
    errorText.value = messageOf(reason);
  }
}

const dayCount = computed(() => (trip.value ? Math.max(scheduleDays(trip.value.schedule), trip.value.days.length) : 0));
const stopCount = computed(() => trip.value?.days.reduce((sum, day) => sum + day.stops.length, 0) ?? 0);

/** 某一天的日期（YYYY-MM-DD）：优先用线路里存的，固定时间就按开始日期推算。 */
function dateOfStop(dayIndex: number): string | null {
  const tripValue = trip.value;
  if (!tripValue) return null;
  const day = tripValue.days[dayIndex];
  if (day?.date) return day.date;
  if (tripValue.schedule.mode === 'fixed') {
    const start = toDate(tripValue.schedule.startDate);
    return formatDate(new Date(start.getFullYear(), start.getMonth(), start.getDate() + dayIndex));
  }
  return null;
}

const dateLineOf = (dayIndex: number): string => {
  const date = dateOfStop(dayIndex);
  return date ? `${shortDate(date)} · ${weekdayLabel(date)}` : '';
};

// ---------- 天气 ----------
const withinForecast = computed(() => {
  const tripValue = trip.value;
  if (!tripValue || tripValue.schedule.mode !== 'fixed') return false;
  const first = weather.value?.days.at(0);
  const last = weather.value?.days.at(-1);
  if (!first || !last) return false;
  const start = toDate(tripValue.schedule.startDate);
  return start >= toDate(first.date) && start <= toDate(last.date);
});

/** 总览上的天气摘要：取出行第一天的预报；灵活时间或超出预报范围时为空。 */
const overviewWeather = computed(() => {
  const schedule = trip.value?.schedule;
  if (!schedule || schedule.mode !== 'fixed') return undefined;
  const start = schedule.startDate;
  return weather.value?.days.find((day) => day.date === start);
});

/** 正在看的某一天。 */
const activeBlock = computed(() => {
  const tripValue = trip.value;
  if (!tripValue || activeDay.value <= 0) return null;
  const day = tripValue.days[activeDay.value - 1];
  if (!day) return null;
  return { day, index: activeDay.value - 1 };
});

async function loadWeather(): Promise<void> {
  const adcode = trip.value?.destination.adcode;
  if (!adcode) {
    weatherState.value = 'error';
    return;
  }
  weatherState.value = 'loading';
  try {
    weather.value = await api.weather(adcode);
    weatherState.value = 'ready';
  } catch {
    weatherState.value = 'error';
  }
}

// ---------- 如何到达 ----------
function cityCode(tripValue: Trip): string | undefined {
  const adcode = tripValue.destination.adcode;
  return adcode ? `${adcode.slice(0, 4)}00` : undefined;
}

async function loadArrival(): Promise<void> {
  const tripValue = trip.value;
  if (!tripValue?.origin) {
    arrivalState.value = 'no-origin';
    return;
  }
  arrivalState.value = 'loading';
  try {
    const { route: leg } = await api.route('drive', tripValue.origin.location, tripValue.destination.location, cityCode(tripValue));
    arrival.value = leg;
    arrivalState.value = 'ready';
  } catch {
    arrivalState.value = 'error';
  }
}

const budgetRows = computed(() => {
  const budget = trip.value?.budget;
  if (!budget) return [];
  const rows = [
    { key: 'tickets', label: '门票', value: budget.tickets, color: '#7aa9f7' },
    { key: 'meals', label: '餐饮', value: budget.meals, color: '#4b8dfd' },
    { key: 'lodging', label: '住宿', value: budget.lodging, color: '#2b6ef2' },
    { key: 'transport', label: '交通', value: budget.transport, color: '#8a5cf0' },
    { key: 'shopping', label: '购物', value: budget.shopping, color: '#e866a6' },
  ];
  const max = Math.max(...rows.map((row) => row.value), 1);
  return rows.filter((row) => row.value > 0).map((row) => ({ ...row, percent: Math.round((row.value / max) * 100) }));
});

// ---------- 自动保存 ----------
const saveState = ref<'idle' | 'saving' | 'saved' | 'error' | 'conflict'>('idle');
const saveError = ref('');
const savedAt = ref('');
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let saving = false;
let pendingAfterSave = false;
/** 对话改行程跑着的时候，页面自己的自动保存先让路。 */
let chatDeferredSave = false;
let chatTurnBusy = false;
let pageEditedDuringChat = false;

/** 改了内容：安排一次自动保存。 */
function touch(): void {
  if (!trip.value) return;
  if (chatTurnBusy) pageEditedDuringChat = true;
  saveState.value = 'idle';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void persist(), 800);
}

async function persist(): Promise<void> {
  const current = trip.value;
  if (!current) return;
  if (saving) {
    pendingAfterSave = true;
    return;
  }
  if (chatTurnBusy) {
    chatDeferredSave = true;
    return;
  }
  saving = true;
  saveState.value = 'saving';
  saveError.value = '';
  try {
    const saved = await api.saveTrip(current.id, tripToContent(current), current.updatedAt);
    // 保存期间可能又有新改动：只带回后端维护的字段，别覆盖用户正在编辑的内容
    trip.value = { ...current, updatedAt: saved.updatedAt, budget: saved.budget, coverUrl: saved.coverUrl };
    saveState.value = 'saved';
    savedAt.value = clockLabel(saved.updatedAt);
  } catch (reason) {
    if (reason instanceof ApiError && reason.status === 409) {
      saveState.value = 'conflict';
    } else {
      saveState.value = 'error';
      saveError.value = messageOf(reason);
    }
  } finally {
    saving = false;
    if (pendingAfterSave) {
      pendingAfterSave = false;
      void persist();
    }
  }
}

const conflictOpen = computed(() => saveState.value === 'conflict');

async function reloadAfterConflict(): Promise<void> {
  saveState.value = 'idle';
  await load();
}

// ---------- 对话改行程 ----------
interface ChatMessage {
  id: number;
  role: 'user' | 'ai';
  text: string;
  /** AI 模型的回复按 Markdown 渲染；错误提示等内部文案保持纯文本。 */
  md?: boolean;
  undoable?: boolean;
  undone?: boolean;
}
const chatMessages = ref<ChatMessage[]>([]);
/** 收起对话：左栏变成左下角的悬浮气泡，详情和地图扩大。 */
const chatCollapsed = ref(false);
const miniText = ref('');

/** 展开完整对话区；mini 框里已输入的文字带过去。 */
function expandChat(): void {
  if (!chatCollapsed.value) return;
  chatCollapsed.value = false;
  chatInput.value = miniText.value;
  miniText.value = '';
}

/** 在悬浮输入框里回车/点发送：展开对话区并把这句话发给 AI。 */
async function sendFromMini(): Promise<void> {
  const text = miniText.value.trim();
  miniText.value = '';
  chatCollapsed.value = false;
  if (text) await sendChat(text);
}
const chatInput = ref('');
const chatTyping = ref(false);
/** 当前进行中的步骤文案，显示在"正在调整行程"的气泡里。 */
const chatProgress = ref('');
const chatScroll = ref<HTMLElement | null>(null);
const undoStack = ref<Array<{ key: number; snapshot: Trip }>>([]);
let chatSeq = 0;

const QUICK_ASKS = ['把行程排得轻松一点', '推荐一家舒适的酒店', '下雨天怎么调整'];

function scrollChat(): void {
  void nextTick(() => {
    const el = chatScroll.value;
    if (el) el.scrollTop = el.scrollHeight;
  });
}

async function sendChat(text?: string): Promise<void> {
  const message = (text ?? chatInput.value).trim();
  if (!message || chatTyping.value || !trip.value) return;
  chatInput.value = '';
  chatMessages.value = [...chatMessages.value, { id: ++chatSeq, role: 'user', text: message }];
  chatTyping.value = true;
  chatTurnBusy = true;
  pageEditedDuringChat = false;
  const snapshot = JSON.parse(JSON.stringify(trip.value)) as Trip;
  const aiId = ++chatSeq;
  chatProgress.value = '正在思考…';
  scrollChat();
  try {
    // 流式读取：进度事件实时更新气泡文案，最终行携带回复与改动后的行程
    const response = await fetch(`/api/trips/${encodeURIComponent(trip.value.id)}/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
      body: JSON.stringify({ message }),
    });
    if (!response.ok || !response.body) {
      const payload = await response.json().catch(() => null);
      throw new ApiError(response.status, payload?.error?.message ?? `请求失败（HTTP ${response.status}）`);
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let streamClosed = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        streamClosed = true;
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line) continue;
        const event = JSON.parse(line) as { type: string; message?: string; reply?: string; trip?: Trip; changed?: boolean; changes?: number };
        if (event.type === 'progress' && event.message) {
          chatProgress.value = event.message;
          scrollChat();
        } else if (event.type === 'done') {
          streamClosed = true;
          applyChatResult(aiId, snapshot, event.reply ?? '', event.changed === true, event.changes ?? 0, event.trip);
        } else if (event.type === 'failed') {
          streamClosed = true;
          throw new ApiError(502, event.message ?? '模型没有返回结果');
        }
      }
    }
    void streamClosed;
  } catch (reason) {
    chatMessages.value = [...chatMessages.value, { id: aiId, role: 'ai', text: messageOf(reason) }];
    if (reason instanceof ApiError && (reason.status === 409 || reason.status === 404)) {
      await load();
    }
  } finally {
    chatTyping.value = false;
    chatTurnBusy = false;
    chatProgress.value = '';
    if (chatDeferredSave) {
      chatDeferredSave = false;
      void persist();
    }
    scrollChat();
  }
}

/** 把最终结果落到对话消息与行程草稿上。 */
function applyChatResult(aiId: number, snapshot: Trip, reply: string, changed: boolean, changes: number, newTrip?: Trip): void {
  const message: ChatMessage = { id: aiId, role: 'ai', text: reply, md: true };
  if (changed && newTrip) {
    undoStack.value = [...undoStack.value.slice(-4), { key: aiId, snapshot }];
    message.undoable = true;
    trip.value = newTrip;
    saveState.value = 'saved';
    savedAt.value = clockLabel(newTrip.updatedAt);
    if (pageEditedDuringChat) showToast('对话期间页面上的手动改动被覆盖了');
  }
  chatMessages.value = [...chatMessages.value, message];
}

function undoChat(message: ChatMessage): void {
  const top = undoStack.value.at(-1);
  if (!top || top.key !== message.id) {
    showToast('只能撤销最近一次对话改动');
    return;
  }
  undoStack.value = undoStack.value.slice(0, -1);
  message.undone = true;
  // 内容回到对话前，但保存时间保留现在的：不然带着旧时间去保存必然冲突
  const current = trip.value;
  const restored = JSON.parse(JSON.stringify(top.snapshot)) as Trip;
  trip.value = current ? { ...restored, updatedAt: current.updatedAt } : restored;
  touch();
  showToast('已撤销这次对话改动');
}

// ---------- 编辑：工具 ----------
/** 对草稿做一处改动并安排自动保存。mutator 直接改副本。 */
function update(mutator: (draft: Trip) => void): void {
  const current = trip.value;
  if (!current) return;
  // reactive 代理没法用 structuredClone，线路内容是纯 JSON，用 JSON 克隆
  const draft = JSON.parse(JSON.stringify(current)) as Trip;
  mutator(draft);
  trip.value = draft;
  touch();
}

function buildDay(draft: Trip, index: number): Trip['days'][number] {
  if (draft.schedule.mode === 'fixed') {
    const start = toDate(draft.schedule.startDate);
    return { date: formatDate(addDays(start, index)), stops: [] };
  }
  return { stops: [] };
}

/** 天数变化后，让 schedule（固定时间的结束日期 / 灵活时间的天数）和日期跟着对齐。 */
function syncSchedule(draft: Trip): void {
  const count = draft.days.length;
  while (draft.days.length < count) draft.days.push(buildDay(draft, draft.days.length));
  if (draft.schedule.mode === 'fixed') {
    const start = toDate(draft.schedule.startDate);
    draft.schedule = { ...draft.schedule, endDate: formatDate(addDays(start, count - 1)) };
    draft.days = draft.days.map((day, index) => ({ ...day, date: formatDate(addDays(start, index)) }));
  } else {
    draft.schedule = { ...draft.schedule, days: count };
  }
}

// ---------- 编辑：站点 ----------
const menuStop = ref<{ day: number; id: string } | null>(null);
const movingStop = ref<{ day: number; id: string } | null>(null);
const editingStop = ref<{ day: number; id: string } | null>(null);
const editForm = ref({ name: '', startTime: '', minutes: '', cost: '', note: '' });
const confirmStop = ref<{ day: number; id: string; name: string } | null>(null);
const confirmDay = ref<number | null>(null);
const optimizingDay = ref<number | null>(null);

function findStop(dayIndex: number, stopId: string): Stop | undefined {
  return trip.value?.days[dayIndex]?.stops.find((stop) => stop.id === stopId);
}

function openEdit(dayIndex: number, stopId: string): void {
  const stop = findStop(dayIndex, stopId);
  if (!stop) return;
  editingStop.value = { day: dayIndex, id: stopId };
  editForm.value = {
    name: stop.name,
    startTime: stop.startTime ?? '',
    minutes: stop.minutes === undefined ? '' : String(stop.minutes),
    cost: stop.cost === undefined ? '' : String(stop.cost),
    note: stop.note ?? '',
  };
}

/** 数字字段：空字符串表示清掉，非数字忽略。 */
function optionalNumber(value: string): number | undefined {
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

function saveEdit(): void {
  const target = editingStop.value;
  if (!target || !editForm.value.name.trim()) {
    showToast('站点名称不能为空');
    return;
  }
  const startTime = editForm.value.startTime.trim();
  update((draft) => {
    const stop = draft.days[target.day]?.stops.find((item) => item.id === target.id);
    if (!stop) return;
    stop.name = editForm.value.name.trim();
    stop.startTime = startTime || undefined;
    stop.minutes = optionalNumber(editForm.value.minutes);
    stop.cost = optionalNumber(editForm.value.cost);
    stop.note = editForm.value.note.trim() || undefined;
  });
  editingStop.value = null;
  showToast('站点已更新');
}

function removeStop(): void {
  const target = confirmStop.value;
  if (!target) return;
  confirmStop.value = null;
  update((draft) => {
    const day = draft.days[target.day];
    if (day) day.stops = day.stops.filter((stop) => stop.id !== target.id);
  });
  menuStop.value = null;
  showToast('已删除这一站');
}

function moveStopBy(dayIndex: number, stopId: string, delta: number): void {
  update((draft) => {
    const stops = draft.days[dayIndex]?.stops;
    if (!stops) return;
    const index = stops.findIndex((stop) => stop.id === stopId);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= stops.length) return;
    const [item] = stops.splice(index, 1);
    if (!item) return;
    stops.splice(target, 0, item);
  });
  menuStop.value = null;
}

// ---------- 拖拽排序（同一天内上下拖动） ----------
const dragStop = ref<{ day: number; id: string } | null>(null);
const dropAt = ref<{ day: number; index: number; before: boolean } | null>(null);

function onStopDragStart(event: DragEvent, dayIndex: number, stopId: string): void {
  dragStop.value = { day: dayIndex, id: stopId };
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', stopId);
  }
}

function onStopDragOver(event: DragEvent, dayIndex: number, index: number): void {
  if (!dragStop.value || dragStop.value.day !== dayIndex) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  dropAt.value = { day: dayIndex, index, before: event.clientY < rect.top + rect.height / 2 };
}

function onStopDrop(event: DragEvent, dayIndex: number, index: number): void {
  const drag = dragStop.value;
  const at = dropAt.value;
  onStopDragEnd();
  if (!drag || !at || drag.day !== dayIndex) return;
  event.preventDefault();
  reorderStop(dayIndex, drag.id, at.before ? at.index : at.index + 1);
}

function onStopDragEnd(): void {
  dragStop.value = null;
  dropAt.value = null;
}

function reorderStop(dayIndex: number, stopId: string, insertAt: number): void {
  let moved = false;
  update((draft) => {
    const stops = draft.days[dayIndex]?.stops;
    if (!stops) return;
    const from = stops.findIndex((stop) => stop.id === stopId);
    if (from < 0) return;
    const to = Math.max(0, Math.min(stops.length, insertAt));
    if (to === from || to === from + 1) return;
    const [item] = stops.splice(from, 1);
    if (!item) return;
    stops.splice(to > from ? to - 1 : to, 0, item);
    moved = true;
  });
  if (moved) showToast('顺序已调整');
}

function moveStopToDay(fromDay: number, stopId: string, toDay: number): void {
  const isNewDay = toDay >= dayCount.value;
  movingStop.value = null;
  menuStop.value = null;
  update((draft) => {
    const source = draft.days[fromDay];
    const index = source?.stops.findIndex((stop) => stop.id === stopId) ?? -1;
    if (!source || index < 0) return;
    const [item] = source.stops.splice(index, 1);
    if (!item) return;
    if (toDay >= draft.days.length) draft.days.push({ stops: [] });
    draft.days[toDay]?.stops.push(item);
    syncSchedule(draft);
  });
  showToast(`已移到第 ${toDay + 1} 天${isNewDay ? '（新增）' : ''}`);
}

async function optimizeDay(dayIndex: number): Promise<void> {
  const stops = trip.value?.days[dayIndex]?.stops ?? [];
  const points = stops.filter((stop) => stop.location).map((stop) => stop.location!);
  if (points.length < 3) {
    showToast('站点不少于 3 个再优化顺序');
    return;
  }
  optimizingDay.value = dayIndex;
  try {
    const { order } = await api.optimizeOrder(points);
    update((draft) => {
      const day = draft.days[dayIndex];
      if (!day) return;
      const byLocation = new Map(day.stops.map((stop) => [stop.location ? `${stop.location.lng},${stop.location.lat}` : stop.id, stop]));
      day.stops = order
        .map((index) => points[index])
        .filter((point) => point !== undefined)
        .map((point) => byLocation.get(`${point.lng},${point.lat}`))
        .filter((stop) => stop !== undefined);
    });
    showToast('已按驾车时间重排这一天');
  } catch (reason) {
    showToast(messageOf(reason));
  } finally {
    optimizingDay.value = null;
  }
}

// ---------- 编辑：一天 ----------
function addDay(): void {
  update((draft) => {
    draft.days.push({ stops: [] });
    syncSchedule(draft);
  });
  activeDay.value = dayCount.value;
  showToast(`已加到 ${dayCount.value} 天，记得看看日期`);
}

function removeDay(): void {
  const dayIndex = confirmDay.value;
  confirmDay.value = null;
  if (dayIndex === null) return;
  update((draft) => {
    if (draft.days.length <= 1) return;
    draft.days.splice(dayIndex, 1);
    syncSchedule(draft);
  });
  if ((activeDay.value ?? 0) > dayCount.value) activeDay.value = dayCount.value;
  showToast('已删除这一天');
}

// ---------- 编辑：标题、日期、出发地 ----------
const renameOpen = ref(false);
const dateChip = ref<HTMLButtonElement | null>(null);
const datePopOpen = ref(false);
const originPopOpen = ref(false);
const originAnchor = ref<HTMLButtonElement | null>(null);

function applyRename(title: string): void {
  renameOpen.value = false;
  if (!title || title === trip.value?.title) return;
  update((draft) => {
    draft.title = title;
  });
  showToast('线路已改名');
}

function applySchedule(schedule: Schedule): void {
  datePopOpen.value = false;
  update((draft) => {
    draft.schedule = schedule;
    const count = scheduleDays(schedule);
    while (draft.days.length < count) draft.days.push(buildDay(draft, draft.days.length));
    if (draft.days.length > count) draft.days = draft.days.slice(0, count);
    syncSchedule(draft);
  });
  void loadWeather();
  showToast(`已改为 ${scheduleLabel(schedule)}`);
}

function pickOrigin(picked: Destination): void {
  originPopOpen.value = false;
  update((draft) => {
    draft.origin = {
      name: picked.name,
      poiId: picked.poiId,
      location: picked.center,
      adcode: picked.adcode,
    };
  });
  void loadArrival();
  showToast(`出发地已设为${picked.name}`);
}

// ---------- 编辑：添加站点 ----------
const addPanel = ref<{ day: number } | null>(null);
const addQuery = ref('');
const addCategory = ref<'sight' | 'meal' | 'lodging' | 'shopping' | undefined>(undefined);
const addResults = ref<Place[]>([]);
const addSearching = ref(false);
const addedIds = ref<Set<string>>(new Set());
let addDebounce: ReturnType<typeof setTimeout> | undefined;
let addSearchId = 0;

const ADD_CATEGORIES: Array<{ id: 'sight' | 'meal' | 'lodging' | 'shopping'; label: string }> = [
  { id: 'sight', label: '景点' },
  { id: 'meal', label: '美食' },
  { id: 'lodging', label: '酒店' },
  { id: 'shopping', label: '购物' },
];

function openAddPanel(dayIndex: number): void {
  addPanel.value = { day: dayIndex };
  addQuery.value = '';
  addCategory.value = undefined;
  addResults.value = [];
  addedIds.value = new Set();
}

function searchAdd(): void {
  const keyword = addQuery.value.trim();
  const panel = addPanel.value;
  if (!panel || (!keyword && !addCategory.value)) {
    addResults.value = [];
    addSearching.value = false;
    return;
  }
  const id = addSearchId + 1;
  addSearchId = id;
  addSearching.value = true;
  const tripValue = trip.value;
  const lastStop = [...(tripValue?.days[panel.day]?.stops ?? [])].reverse().find((stop) => stop.location);
  const center = lastStop?.location ?? tripValue?.destination.location;
  api
    .searchPlaces({
      keyword: keyword || undefined,
      category: addCategory.value,
      center,
      radiusMeters: 10000,
      pageSize: 8,
    })
    .then((page) => {
      if (addSearchId !== id) return;
      addResults.value = page.places;
      addSearching.value = false;
    })
    .catch((reason) => {
      if (addSearchId !== id) return;
      addResults.value = [];
      addSearching.value = false;
      showToast(messageOf(reason));
    });
}

function onAddInput(): void {
  clearTimeout(addDebounce);
  addDebounce = setTimeout(searchAdd, 300);
}

function pickAddCategory(id: 'sight' | 'meal' | 'lodging' | 'shopping' | undefined): void {
  addCategory.value = addCategory.value === id ? undefined : id;
  searchAdd();
}

function addStop(place: Place): void {
  const panel = addPanel.value;
  if (!panel || addedIds.value.has(place.poiId)) return;
  addedIds.value = new Set([...addedIds.value, place.poiId]);
  update((draft) => {
    const day = draft.days[panel.day];
    if (!day) return;
    day.stops.push({
      id: crypto.randomUUID().slice(0, 8),
      kind: KIND_OF_CATEGORY[place.category] ?? 'sight',
      name: place.name,
      poiId: place.poiId,
      address: place.address,
      location: place.location,
      cost: place.cost,
    });
  });
}

// ---------- 地图 ----------
const view = ref<InstanceType<typeof MapView> | null>(null);
let amap: AMapNamespace | null = null;
let map: AMapMap | null = null;
const stopMarkers: AMapMarker[] = [];
/** 标记所属的天，和 stopMarkers 一一对应，用于按天显隐。 */
const markerDays: number[] = [];
/** 标记坐标，和 stopMarkers 一一对应，用于按坐标算自适应视野。 */
const markerPoints: LngLat[] = [];
/** 站点 id → 标记内容元素，用于时间线悬停时放大晃动对应标记。 */
const markerEls = new Map<string, HTMLElement>();
const routeLines: AMapOverlay[] = [];
const drawingMode = ref<'none' | 'drive' | 'day'>('none');
const routeDay = ref<number | null>(null);

// 路线缓存：按“模式+坐标对”记忆路线，切换天/模式时秒出，不用重新请求
const routeCache = new Map<string, RouteLeg>();
const routeInflight = new Map<string, Promise<RouteLeg | undefined>>();

function routeKey(mode: 'walk' | 'drive', from: LngLat, to: LngLat): string {
  return `${mode}|${from.lng.toFixed(6)},${from.lat.toFixed(6)}|${to.lng.toFixed(6)},${to.lat.toFixed(6)}`;
}

function cachedRoute(mode: 'walk' | 'drive', from: LngLat, to: LngLat): Promise<RouteLeg | undefined> {
  const key = routeKey(mode, from, to);
  const hit = routeCache.get(key);
  if (hit) return Promise.resolve(hit);
  const inflight = routeInflight.get(key);
  if (inflight) return inflight;
  const tripValue = trip.value;
  if (!tripValue) return Promise.resolve(undefined);
  const request = api
    .route(mode, from, to, cityCode(tripValue))
    .then(({ route: leg }) => {
      routeCache.set(key, leg);
      return leg;
    })
    .catch(() => undefined)
    .finally(() => routeInflight.delete(key));
  routeInflight.set(key, request);
  return request;
}

let prefetchTimer: ReturnType<typeof setTimeout> | undefined;
let prefetching = false;

/** 行程稳定 1.5 秒后，把各天的路线段都预先算好存进缓存。 */
function schedulePrefetch(): void {
  clearTimeout(prefetchTimer);
  prefetchTimer = setTimeout(() => void prefetchRoutes(), 1500);
}

async function prefetchRoutes(): Promise<void> {
  if (!trip.value || prefetching) return;
  prefetching = true;
  try {
    const total = trip.value.days.length;
    for (let dayIndex = 0; dayIndex < total; dayIndex += 1) {
      for (const [from, to] of dayLegs(dayIndex)) {
        await cachedRoute('drive', from, to);
        void fillLegTransport(from, to);
      }
    }
  } finally {
    prefetching = false;
  }
}

// ---------- 站点间建议交通 ----------
/** 2 公里以内建议步行（再远走着就太累了），其余建议驾车。 */
const WALK_SUGGEST_METERS = 2000;

interface LegTransport {
  driveMeters: number;
  driveMinutes: number;
  walkMeters?: number;
  walkMinutes?: number;
}

/** 段落交通信息，键 = drive 路线的缓存键（按坐标对，跨天不串）。 */
const legTransports = reactive(new Map<string, LegTransport>());

/** 驾车路线到手后填一段的交通信息；短距离再补一条步行路线。 */
async function fillLegTransport(from: LngLat, to: LngLat): Promise<void> {
  const drive = routeCache.get(routeKey('drive', from, to));
  if (!drive) return;
  const info: LegTransport = {
    driveMeters: drive.distanceMeters,
    driveMinutes: Math.max(1, Math.round(drive.durationSeconds / 60)),
  };
  if (drive.distanceMeters <= WALK_SUGGEST_METERS) {
    const walk = await cachedRoute('walk', from, to);
    if (walk) {
      info.walkMeters = walk.distanceMeters;
      info.walkMinutes = Math.max(1, Math.round(walk.durationSeconds / 60));
    }
  }
  legTransports.set(routeKey('drive', from, to), info);
}

/** 两站之间的交通信息（legIndex：第 legIndex 站 → 第 legIndex+1 站）。 */
function legInfo(dayIndex: number, legIndex: number): LegTransport | undefined {
  const points = trip.value?.days[dayIndex]?.stops.filter((stop) => stop.location).map((stop) => stop.location!);
  const from = points?.[legIndex];
  const to = points?.[legIndex + 1];
  if (!from || !to) return undefined;
  return legTransports.get(routeKey('drive', from, to));
}

const openLegs = reactive(new Set<string>());

function toggleLeg(dayIndex: number, stopIndex: number): void {
  const key = `${dayIndex}:${stopIndex}`;
  if (openLegs.has(key)) openLegs.delete(key);
  else openLegs.add(key);
}

function legSummary(transport: LegTransport): string {
  if (transport.walkMinutes !== undefined) {
    return `步行约 ${transport.walkMinutes} 分钟 · ${distanceLabel(transport.walkMeters ?? transport.driveMeters)}`;
  }
  return `驾车约 ${transport.driveMinutes} 分钟 · ${distanceLabel(transport.driveMeters)}`;
}

function onMapReady(mapInstance: AMapMap, ns: AMapNamespace): void {
  map = mapInstance;
  amap = ns;
  drawStops();
}

function drawStops(): void {
  if (!map || !amap || !trip.value) return;
  for (const marker of stopMarkers) map.remove(marker);
  stopMarkers.length = 0;
  markerDays.length = 0;
  markerPoints.length = 0;
  markerEls.clear();
  trip.value.days.forEach((day, dayIndex) => {
    // 编号每天从 1 重新数，和时间线上的序号一致；全程全局编号会让第 2 天从“2”开头，对不上卡片
    let numbered = 0;
    day.stops.forEach((stop) => {
      if (!stop.location) return;
      numbered += 1;
      const el = document.createElement('div');
      el.className = 'stop-marker';
      el.style.setProperty('--pin', dayColor(dayIndex));
      el.innerHTML = `<span class="pin"><span class="num">${numbered}</span></span><span class="name">${escapeHtml(stop.name)}</span>`;
      const marker = new amap!.Marker({
        position: [stop.location.lng, stop.location.lat],
        anchor: 'center',
        zIndex: 40,
        content: el,
      });
      marker.on('click', () => {
        scrollToStop(dayIndex, stop.id);
        openPoiPanel(dayIndex, stop.id);
      });
      map!.add(marker);
      stopMarkers.push(marker);
      markerDays.push(dayIndex);
      markerPoints.push(stop.location);
      markerEls.set(stop.id, el);
    });
  });
  const visibleDay = drawingMode.value === 'day' ? routeDay.value : null;
  setMarkersForDay(visibleDay);
  if (drawingMode.value !== 'drive') fitMarkers(visibleDay);
}

/** 按天显隐标记；传 null 显示全部。 */
function setMarkersForDay(dayIndex: number | null): void {
  stopMarkers.forEach((marker, index) => {
    if (dayIndex === null || markerDays[index] === dayIndex) marker.show();
    else marker.hide();
  });
}

/** 按坐标算自适应视野：标记自带的名字标签很宽，setFitView 按元素范围算会把视野撑大一圈，
 * 密集行程（商圈/滨海岸边）就会缩得太远看不清路线，所以直接用站点坐标自己算 zoom。 */
function fitMarkers(dayIndex: number | null): void {
  if (!map) return;
  const points = markerPoints.filter((_, index) => dayIndex === null || markerDays[index] === dayIndex);
  if (points.length === 0) return;
  const maxZoom = dayIndex === null ? 15 : 17;
  const lats = points.map((point) => point.lat);
  const lngs = points.map((point) => point.lng);
  const center: [number, number] = [(Math.min(...lngs) + Math.max(...lngs)) / 2, (Math.min(...lats) + Math.max(...lats)) / 2];
  const latRad = (center[1] * Math.PI) / 180;
  // 只有一个点时给个最小范围（120 米），别顶到最大级
  const spanLngM = Math.max(120, (Math.max(...lngs) - Math.min(...lngs)) * 111320 * Math.cos(latRad)) * 1.3;
  const spanLatM = Math.max(120, (Math.max(...lats) - Math.min(...lats)) * 110574) * 1.3;
  const size = map.getSize();
  const worldMpp = 156543.03392 * Math.cos(latRad);
  const zoomX = Math.log2((worldMpp * (size.width - 170)) / spanLngM);
  const zoomY = Math.log2((worldMpp * (size.height - 150)) / spanLatM);
  const zoom = Math.max(3, Math.min(maxZoom, Math.min(zoomX, zoomY)));
  map.setZoomAndCenter(zoom, center, false, 400);
}

function scrollToStop(dayIndex: number, stopId: string): void {
  midTab.value = 'itin';
  activeDay.value = dayIndex + 1;
  void Promise.resolve().then(() => {
    document.getElementById(`stop-${stopId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  });
}

/** 时间线悬停 ↔ 地图标记联动：给对应标记加 hot（放大 + 晃动），其余撤掉。 */
function highlightStopMarker(stopId: string | null): void {
  markerEls.forEach((el, id) => el.classList.toggle('hot', id === stopId));
}

/** 点击时重放一次晃动动画（class 没变的话动画不会重跑，先强制 reflow）。 */
function pulseStopMarker(stopId: string): void {
  const el = markerEls.get(stopId);
  if (!el) return;
  el.classList.remove('hot');
  void el.offsetWidth;
  el.classList.add('hot');
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch] ?? ch);
}

// ---------- 站点详情弹层：景点详情懒加载（卡片显示开放时间）+ 右侧介绍面板 ----------
const poiPlaces = reactive(new Map<string, Place>());
const poiInflight = new Map<string, Promise<void>>();
const poiPanel = ref<{ dayIndex: number; stopId: string } | null>(null);

/** 拉一个地点的高德详情（开放时间/照片/评分）；同一次会话里只拉一次。 */
function ensurePlace(poiId: string): void {
  if (poiPlaces.has(poiId) || poiInflight.has(poiId)) return;
  const request = api
    .place(poiId)
    .then((place) => poiPlaces.set(poiId, place))
    .catch(() => undefined)
    .finally(() => poiInflight.delete(poiId));
  poiInflight.set(poiId, request);
}

/** 把所有带编号站点的详情都拉一遍：卡片要用图片和开放时间。 */
function prefetchPlaceDetails(): void {
  trip.value?.days.forEach((day) => {
    day.stops.forEach((stop) => {
      if (stop.poiId) ensurePlace(stop.poiId);
    });
  });
}

function openPoiPanel(dayIndex: number, stopId: string): void {
  poiPanel.value = { dayIndex, stopId };
  pulseStopMarker(stopId);
  const stop = trip.value?.days[dayIndex]?.stops.find((item) => item.id === stopId);
  if (stop?.poiId) ensurePlace(stop.poiId);
}

/** 卡片上要显示的开放时间：优先今日，其次全周。 */
function openTimeOf(stop: Stop): string | undefined {
  const place = stop.poiId ? poiPlaces.get(stop.poiId) : undefined;
  return place?.openTimeToday ?? place?.openTimeWeek;
}

/** 卡片左侧的图：行程里存过的优先，没有就用高德详情的第一张。 */
function photoOf(stop: Stop): string | undefined {
  return stop.photoUrl ?? (stop.poiId ? poiPlaces.get(stop.poiId)?.photoUrls?.[0] : undefined);
}

/** 停留时长的文案：40 分钟 / 2 小时 / 1 小时 30 分钟。 */
function stayLabel(minutes: number): string {
  if (minutes >= 60 && minutes % 60 === 0) return `${minutes / 60} 小时`;
  if (minutes > 60) return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`;
  return `${minutes} 分钟`;
}

const poiPanelData = computed(() => {
  const target = poiPanel.value;
  if (!target) return undefined;
  const stop = trip.value?.days[target.dayIndex]?.stops.find((item) => item.id === target.stopId);
  if (!stop) return undefined;
  return {
    stop,
    place: stop.poiId ? poiPlaces.get(stop.poiId) : undefined,
    placeLoading: stop.poiId ? !poiPlaces.has(stop.poiId) : false,
    city: trip.value?.destination.name,
  };
});

/** 某一天的驾车路线段：当天站点首尾相接，第 1 天再补上出发地到第一站。 */
function dayLegs(dayIndex: number): Array<[LngLat, LngLat]> {
  const day = trip.value?.days[dayIndex];
  if (!day) return [];
  const points = day.stops.filter((stop) => stop.location).map((stop) => stop.location!);
  const legs: Array<[LngLat, LngLat]> = [];
  if (dayIndex === 0) {
    const origin = trip.value?.origin?.location;
    const first = points.at(0);
    if (origin && first) legs.push([origin, first]);
  }
  for (let index = 0; index < points.length - 1; index += 1) {
    const from = points[index];
    const to = points[index + 1];
    if (from && to) legs.push([from, to]);
  }
  return legs;
}

async function drawLegs(legs: Array<[LngLat, LngLat]>, color: string): Promise<void> {
  if (!map || !amap) return;
  for (const [from, to] of legs) {
    const leg = await cachedRoute('drive', from, to);
    if (!leg || !map) continue;
    const line = new amap.Polyline({
      path: leg.polyline.map((point) => [point.lng, point.lat]),
      strokeColor: color,
      strokeWeight: 4,
      strokeOpacity: 0.9,
      showDir: true,
    });
    map.add(line);
    routeLines.push(line);
  }
}

function setRouteMode(mode: 'none' | 'drive' | 'day', dayIndex: number | null): void {
  drawingMode.value = mode;
  routeDay.value = mode === 'day' ? dayIndex : null;
  setMarkersForDay(mode === 'day' ? dayIndex : null);
}

function clearRoutes(): void {
  if (!map) return;
  for (const line of routeLines) map.remove(line);
  routeLines.length = 0;
  setRouteMode('none', null);
}

// ---------- 地图分类页签：常驻显示，围绕目的地搜这类地点 ----------
const CATEGORIES: Array<{ id: 'sight' | 'meal' | 'lodging' | 'shopping' | 'airport' | 'trainStation'; label: string }> = [
  { id: 'sight', label: '景点' },
  { id: 'lodging', label: '酒店' },
  { id: 'meal', label: '美食' },
  { id: 'shopping', label: '购物' },
  { id: 'airport', label: '机场' },
  { id: 'trainStation', label: '火车站' },
];
const CATEGORY_COLORS: Record<string, string> = {
  sight: '#2fae7a',
  meal: '#f5893d',
  lodging: '#2b6ef2',
  shopping: '#e866a6',
  transport: '#7a64f8',
  other: '#6b7482',
};
const activeCategory = ref<'sight' | 'meal' | 'lodging' | 'shopping' | 'airport' | 'trainStation' | null>(null);
const loadingPlaces = ref(false);
const poiMarkers: AMapMarker[] = [];

function clearPoiMarkers(): void {
  if (!map) return;
  for (const marker of poiMarkers) map.remove(marker);
  poiMarkers.length = 0;
}

async function pickCategory(category: 'sight' | 'meal' | 'lodging' | 'shopping' | 'airport' | 'trainStation' | null): Promise<void> {
  if (!map || !amap || !trip.value) return;
  if (category === null || activeCategory.value === category) {
    activeCategory.value = null;
    clearPoiMarkers();
    return;
  }
  activeCategory.value = category;
  clearPoiMarkers();
  loadingPlaces.value = true;
  try {
    const page = await api.searchPlaces({ category, center: trip.value.destination.location, radiusMeters: 8000, pageSize: 15 });
    const color = CATEGORY_COLORS[category] ?? CATEGORY_COLORS.other;
    for (const place of page.places) {
      const marker = new amap.Marker({
        position: [place.location.lng, place.location.lat],
        anchor: 'center',
        zIndex: 30,
        content: `<div class="poi-marker"><span class="dot" style="background:${color}"></span><span class="name">${place.name}</span></div>`,
      });
      marker.on('click', () => showToast(place.name));
      map.add(marker);
      poiMarkers.push(marker);
    }
    if (poiMarkers.length === 0) showToast('附近没有找到这类地点，挪一挪地图再试');
  } catch (reason) {
    showToast(messageOf(reason));
  } finally {
    loadingPlaces.value = false;
  }
}

function pickFavorite(): void {
  showToast('收藏功能在后续版本提供');
}

/** 总览的“如何到达”和第 1 天的出发卡片共用：在地图上画出出发地到目的地的自驾路线。 */
async function toggleArrivalRoute(): Promise<void> {
  const tripValue = trip.value;
  const origin = tripValue?.origin;
  if (!map || !amap || !tripValue || !origin) return;
  if (drawingMode.value === 'day' && routeDay.value === -1) {
    clearRoutes();
    setMarkersForDay(null);
    fitMarkers(null);
    return;
  }
  clearRoutes();
  drawingMode.value = 'day';
  routeDay.value = -1;
  setMarkersForDay(0); // 路线开往第 1 天，只保留第 1 天的标记
  await drawArrivalRoute(true);
}

/** 画出（或重画）出发地到目的地的自驾路线；“如何到达”算过就直接复用。 */
async function drawArrivalRoute(announce: boolean): Promise<void> {
  const tripValue = trip.value;
  const origin = tripValue?.origin;
  if (!map || !amap || !tripValue || !origin) return;
  try {
    let leg: RouteLeg | undefined = arrival.value ?? undefined;
    if (!leg) {
      leg = (await cachedRoute('drive', origin.location, tripValue.destination.location)) ?? undefined;
    }
    if (!leg) {
      clearRoutes();
      if (announce) showToast('路线暂时算不出来，稍后再试');
      return;
    }
    const line = new amap.Polyline({
      path: leg.polyline.map((point) => [point.lng, point.lat]),
      strokeColor: '#5b6472',
      strokeWeight: 4,
      strokeOpacity: 0.9,
      showDir: true,
    });
    map.add(line);
    routeLines.push(line);
    view.value?.fit([line, ...stopMarkers.filter((_, index) => markerDays[index] === 0)], 14);
    if (announce) showToast('已显示出发地到目的地的自驾路线');
  } catch (reason) {
    clearRoutes();
    if (announce) showToast(messageOf(reason));
  }
}

/** 总览点某一天：地图只看这一天（标记 + 驾车路线）；再点一次取消。 */
async function showDayRoute(dayIndex: number): Promise<void> {
  if (!map || !amap || !trip.value) return;
  clearRoutes();
  setRouteMode('day', dayIndex);
  const legs = dayLegs(dayIndex);
  if (legs.length === 0) {
    fitMarkers(dayIndex);
    return;
  }
  await drawLegs(legs, dayColor(dayIndex));
  fitMarkers(dayIndex);
}

/** 总览点某一天：跳到那天的详情，并在地图上画出当天的驾车路线。 */
async function openDay(dayIndex: number): Promise<void> {
  activeDay.value = dayIndex + 1;
  await showDayRoute(dayIndex);
  void nextTick(() => {
    document.getElementById('midScroll')?.scrollTo({ top: 0, behavior: 'smooth' });
  });
}

// 行程内容变了就重画标记；画好的路线作废，正在展示的路线（某天/到达）马上按新顺序重画，
// 并安排重新预取（缓存按坐标记忆，没变的段不会重复请求）
watch(
  trip,
  () => {
    if (state.value !== 'ready') return;
    if (map && amap) {
      const mode = drawingMode.value;
      const day = routeDay.value;
      clearRoutes();
      drawStops();
      if (mode === 'day' && day !== null) {
        if (day === -1) void drawArrivalRoute(false);
        else void showDayRoute(day);
      }
    }
    schedulePrefetch();
    prefetchPlaceDetails();
  },
  { deep: true },
);

watch(
  () => route.params.id,
  () => {
    if (route.name === 'trip') void load();
  },
);

onMounted(load);
</script>

<template>
  <div class="trip-page">
    <div v-if="state === 'loading'" class="page-loading"><span class="page-spinner" aria-hidden="true"></span>正在读取线路…</div>

    <div v-else-if="state === 'error'" class="page-error">
      <AppIcon name="alert" :size="34" />
      <p class="pe-title">线路读取失败</p>
      <p class="pe-hint">{{ errorText }}</p>
      <div class="pe-actions">
        <button class="btn btn-primary" type="button" @click="load()">重试</button>
        <button class="btn" type="button" @click="router.push('/')">回到首页</button>
      </div>
    </div>

    <template v-else-if="trip">
      <header class="topbar">
        <a class="brand" href="/" title="返回首页">
          <span class="logo" aria-hidden="true"><AppIcon name="route" :size="17" /></span>
        </a>
        <div class="title-wrap">
          <button class="trip-title" type="button" title="点击改名" @click="renameOpen = true">{{ trip.title }}</button>
          <span class="ai-tag">{{ trip.source === 'ai' ? 'AI规划' : '手动创建' }}</span>
          <button ref="dateChip" class="date-chip" type="button" aria-haspopup="dialog" @click="datePopOpen = true">
            <AppIcon name="calendar" :size="13" />{{ scheduleLabel(trip.schedule) }}
          </button>
        </div>
        <div class="top-right">
          <span v-if="saveState === 'saving'" class="save-hint">正在保存…</span>
          <span v-else-if="saveState === 'saved'" class="save-hint">已自动保存 {{ savedAt }}</span>
          <span v-else-if="saveState === 'error'" class="save-hint bad">
            保存失败
            <button class="mini-btn" type="button" @click="persist()">重试</button>
          </span>
          <span v-else-if="saveState === 'conflict'" class="save-hint warn">
            这条线路在别处被改过
            <button class="mini-btn" type="button" @click="reloadAfterConflict()">重新加载</button>
          </span>
          <button class="btn" type="button" @click="openSettings()">设置</button>
          <button class="btn btn-primary" type="button" @click="router.push('/')">完成</button>
        </div>
      </header>

      <div class="body" :class="{ 'chat-collapsed': chatCollapsed }">
        <section class="col chat" :class="{ collapsed: chatCollapsed }">
          <div class="chat-head">
            <span class="ai-title"><AppIcon name="spark" :size="16" class="spark" />AI小助手</span>
            <span v-if="chatTyping" class="chat-busy">改行程中，自动保存先暂停</span>
            <button class="chat-collapse" type="button" title="收起对话" aria-label="收起对话" @click="chatCollapsed = true">
              <AppIcon name="chevronsLeft" :size="18" />
            </button>
          </div>
          <div ref="chatScroll" class="chat-scroll">
            <div v-if="chatMessages.length === 0 && !chatTyping" class="chat-placeholder">
              <AppIcon name="spark" :size="26" class="cp-icon" />
              <p class="cp-title">对话改行程</p>
              <p class="cp-hint">直接说想怎么改：调时间、换站点、加减天数都可以，改完自动保存。</p>
            </div>
            <template v-for="message in chatMessages" :key="message.id">
              <div v-if="message.role === 'user'" class="msg user">{{ message.text }}</div>
              <div v-else class="msg ai">
                <div v-if="message.md" class="md-body" v-html="renderMarkdown(message.text)"></div>
                <p v-else>{{ message.text }}</p>
                <div v-if="message.undoable && !message.undone" class="msg-actions">
                  <button type="button" @click="undoChat(message)">撤销这次改动</button>
                </div>
                <div v-else-if="message.undone" class="msg-undone">已撤销</div>
              </div>
            </template>
            <div v-if="chatTyping" class="msg ai chat-typing">{{ chatProgress || '正在调整行程…' }}<span class="typing"><i></i><i></i><i></i></span></div>
            <template v-if="chatMessages.length === 0 && !chatTyping">
              <div v-if="trip.advice" class="tips-card">
                <div class="tips-title"><AppIcon name="bulb" :size="15" class="spark" />行程建议</div>
                <p class="tips-text">{{ trip.advice }}</p>
              </div>
              <div v-if="trip.climateNote" class="tips-card">
                <div class="tips-title"><AppIcon name="info" :size="15" class="spark" />气候提示</div>
                <p class="tips-text">{{ trip.climateNote }}</p>
              </div>
              <div v-if="trip.preferences?.notes" class="tips-card">
                <div class="tips-title"><AppIcon name="heart" :size="15" class="spark" />我的偏好</div>
                <p class="tips-text">{{ trip.preferences.notes }}</p>
              </div>
            </template>
          </div>
          <div class="chat-input">
            <div v-if="!chatTyping" class="quick-chips">
              <button v-for="ask in QUICK_ASKS" :key="ask" class="qchip" type="button" @click="sendChat(ask)">{{ ask }}</button>
            </div>
            <div class="input-box">
              <input
                v-model="chatInput"
                type="text"
                :disabled="chatTyping"
                placeholder="想怎么调整行程，直接告诉我"
                aria-label="输入"
                @keydown.enter.prevent="sendChat()"
              />
              <button class="send-btn" type="button" :disabled="chatTyping || !chatInput.trim()" aria-label="发送" @click="sendChat()">
                <AppIcon name="send" :size="16" />
              </button>
            </div>
          </div>
        </section>

        <section class="col mid">
          <div class="mid-head">
            <button class="tm-tab" :class="{ active: midTab === 'itin' }" type="button" @click="midTab = 'itin'">行程详情</button>
            <button class="tm-tab" :class="{ active: midTab === 'wb' }" type="button" @click="midTab = 'wb'">天气与预算</button>
          </div>

          <div v-if="midTab === 'itin'" class="day-tabs">
            <button class="dtab" :class="{ active: activeDay === 0 }" type="button" @click="activeDay = 0; clearRoutes()">总览</button>
            <button v-for="(day, index) in trip.days" :key="index" class="dtab" :class="{ active: activeDay === index + 1 }" type="button" @click="activeDay = index + 1; showDayRoute(index)">
              第 {{ index + 1 }} 天
            </button>
            <button class="dtab-add" type="button" aria-label="新增一天" @click="addDay()"><AppIcon name="plus" :size="14" /></button>
          </div>

          <div class="mid-scroll" id="midScroll">
            <div v-if="midTab === 'itin'">
              <template v-if="activeDay === 0">
                <h2 class="mid-h">总览</h2>
                <div
                  v-for="(day, index) in trip.days"
                  :key="index"
                  class="ov-card"
                  :style="{ '--accent': dayColor(index) }"
                  role="button"
                  tabindex="0"
                  title="点击查看当天详情与路线"
                  @click="openDay(index)"
                  @keydown.enter="openDay(index)"
                >
                  <span class="ov-hint" aria-hidden="true"><AppIcon name="pin" :size="12" /></span>
                  <h4>第 {{ index + 1 }} 天{{ day.title ? ` · ${day.title}` : '' }}</h4>
                  <p>{{ day.stops.map((stop) => stop.name).join(' → ') || '这一天还没有安排' }}</p>
                </div>
                <div class="ov-stats">
                  <div class="stat">
                    <div class="k">天气</div>
                    <div class="v" :class="{ muted: !overviewWeather }">
                      {{ overviewWeather ? `${overviewWeather.dayWeather} ${overviewWeather.nightTemp ?? ''}~${overviewWeather.dayTemp ?? ''}℃` : '见天气页签' }}
                    </div>
                  </div>
                  <div class="stat">
                    <div class="k">预算</div>
                    <div class="v">{{ yuan(trip.budget.total) }}</div>
                  </div>
                  <div class="stat">
                    <div class="k">站点</div>
                    <div class="v">共 {{ stopCount }} 站</div>
                  </div>
                </div>

                <div v-if="arrivalState === 'loading'" class="arrive">
                  <div class="arrive-head">
                    <div class="arrive-title">{{ trip.origin ? `如何从${trip.origin.name}到${trip.destination.name}` : '如何到达' }}</div>
                    <div class="arrive-hint">设置出发地后自动给出</div>
                  </div>
                  <div class="wx-note"><span class="mini-spin" aria-hidden="true"></span>正在计算自驾路线…</div>
                </div>
                <div v-else-if="arrivalState === 'no-origin'" class="arrive">
                  <div class="arrive-head">
                    <div class="arrive-title">如何到达</div>
                    <div class="arrive-hint">设置出发地后自动给出</div>
                  </div>
                  <div class="arrive-empty">
                    <p>在首页设置出发地后，这里会自动给出自驾用时、里程和过路费。</p>
                    <button ref="originAnchor" class="btn-outline" type="button" @click="originPopOpen = !originPopOpen">设置出发地</button>
                  </div>
                </div>
                <div v-else-if="trip.origin && arrivalState === 'ready' && arrival"
                  class="arrive clickable"
                  role="button"
                  tabindex="0"
                  :aria-pressed="drawingMode === 'day' && routeDay === -1"
                  :title="drawingMode === 'day' && routeDay === -1 ? '再点一次隐藏自驾路线' : '点击在地图上显示自驾路线'"
                  @click="toggleArrivalRoute()"
                  @keydown.enter="toggleArrivalRoute()"
                >
                  <div class="arrive-head">
                    <div class="arrive-title">{{ `如何从${trip.origin.name}到${trip.destination.name}` }}</div>
                    <span class="arrive-link" :class="{ on: drawingMode === 'day' && routeDay === -1 }">{{ drawingMode === 'day' && routeDay === -1 ? '点击隐藏路线' : '点击显示自驾路线' }}</span>
                  </div>
                  <div class="arrive-stats">
                    <div class="as-item"><div class="num">{{ durationLabel(arrival.durationSeconds) }}</div><div class="lbl">自驾用时</div></div>
                    <div class="as-item"><div class="num">{{ distanceLabel(arrival.distanceMeters) }}</div><div class="lbl">里程</div></div>
                    <div class="as-item"><div class="num">{{ arrival.tolls !== undefined ? `约 ${yuan(arrival.tolls)}` : '—' }}</div><div class="lbl">过路费</div></div>
                  </div>
                  <div v-if="arrival.tollRoadMeters" class="arrive-note">以高速为主，收费路段约 {{ distanceLabel(arrival.tollRoadMeters) }}。</div>
                </div>
                <div v-else-if="trip.origin && arrivalState === 'error'" class="arrive">
                  <div class="arrive-head">
                    <div class="arrive-title">{{ `如何从${trip.origin.name}到${trip.destination.name}` }}</div>
                  </div>
                  <div class="wx-note">
                    路线暂时算不出来，稍后再试
                    <button class="btn" type="button" @click="loadArrival()">重试</button>
                  </div>
                </div>
              </template>

              <div v-else-if="activeBlock" class="day-block" :style="{ '--pin': dayColor(activeBlock.index) }">
                <div class="db-head">
                  <div>
                    <div class="db-date">{{ dateLineOf(activeBlock.index) || `第 ${activeBlock.index + 1} 天` }}</div>
                    <div class="db-title">{{ activeBlock.day.title || `第 ${activeBlock.index + 1} 天` }}</div>
                  </div>
                  <div class="db-actions">
                    <button class="db-act" type="button" :disabled="optimizingDay === activeBlock.index" @click="optimizeDay(activeBlock.index)">
                      {{ optimizingDay === activeBlock.index ? '正在优化…' : '顺序优化' }}
                    </button>
                    <button v-if="trip.days.length > 1" class="db-act danger" type="button" @click="confirmDay = activeBlock.index">删除这一天</button>
                  </div>
                </div>
                <div v-if="activeBlock.day.summary" class="day-summary">{{ activeBlock.day.summary }}</div>
                <div v-if="activeBlock.index === 0 && trip.origin" class="depart-card" :class="{ on: drawingMode === 'day' && routeDay === -1 }" role="button" tabindex="0" :aria-pressed="drawingMode === 'day' && routeDay === -1" @click="toggleArrivalRoute()" @keydown.enter="toggleArrivalRoute()">
                  <span class="depart-ic"><AppIcon name="car" :size="16" /></span>
                  <span class="depart-body">从<b>{{ trip.origin.name }}</b>出发 · 前往<b>{{ trip.destination.name }}</b></span>
                  <span class="depart-act">{{ drawingMode === 'day' && routeDay === -1 ? '隐藏自驾路线' : '显示自驾路线' }}</span>
                </div>
                <div v-if="activeBlock.day.stops.length === 0" class="day-empty">
                  <p>这一天还没有安排</p>
                  <button class="btn-outline" type="button" @click="openAddPanel(activeBlock.index)">添加站点</button>
                </div>
                <template v-for="(stop, stopIndex) in activeBlock.day.stops" :key="stop.id">
                  <div
                    v-if="stopIndex > 0"
                    class="st-leg"
                    role="button"
                    tabindex="0"
                    @click="toggleLeg(activeBlock.index, stopIndex)"
                    @keydown.enter="toggleLeg(activeBlock.index, stopIndex)"
                  >
                    <div class="st-leg-main">
                      <span class="st-leg-ic"><AppIcon :name="legInfo(activeBlock.index, stopIndex - 1)?.walkMinutes !== undefined ? 'walk' : 'car'" :size="14" /></span>
                      <span v-if="legInfo(activeBlock.index, stopIndex - 1)" class="st-leg-txt">
                        {{ legSummary(legInfo(activeBlock.index, stopIndex - 1)!) }}
                        <AppIcon name="chevron" :size="12" class="st-leg-chevron" :class="{ on: openLegs.has(`${activeBlock.index}:${stopIndex}`) }" />
                      </span>
                      <span v-else class="st-leg-txt dim">正在算两站之间的路线…</span>
                    </div>
                    <div v-if="openLegs.has(`${activeBlock.index}:${stopIndex}`) && legInfo(activeBlock.index, stopIndex - 1)" class="st-leg-more" @click.stop>
                      <div v-if="legInfo(activeBlock.index, stopIndex - 1)?.walkMinutes !== undefined" class="st-leg-row">
                        <AppIcon name="walk" :size="13" />步行约 {{ legInfo(activeBlock.index, stopIndex - 1)?.walkMinutes }} 分钟 · {{ distanceLabel(legInfo(activeBlock.index, stopIndex - 1)?.walkMeters) }}
                      </div>
                      <div class="st-leg-row">
                        <AppIcon name="car" :size="13" />驾车约 {{ legInfo(activeBlock.index, stopIndex - 1)?.driveMinutes }} 分钟 · {{ distanceLabel(legInfo(activeBlock.index, stopIndex - 1)?.driveMeters) }}
                      </div>
                    </div>
                  </div>
                  <div class="station" :id="`stop-${stop.id}`">
                    <div class="rail">
                      <span class="num">{{ stopIndex + 1 }}</span>
                      <span v-if="stopIndex < activeBlock.day.stops.length - 1" class="vline"></span>
                    </div>
                    <div class="st-body">
                      <div
                        class="st-card"
                        :class="{
                          'drag-src': dragStop?.day === activeBlock.index && dragStop?.id === stop.id,
                          'drop-above': dropAt?.day === activeBlock.index && dropAt?.index === stopIndex && dropAt?.before === true,
                          'drop-below': dropAt?.day === activeBlock.index && dropAt?.index === stopIndex && dropAt?.before === false,
                        }"
                        draggable="true"
                        @dragstart="onStopDragStart($event, activeBlock.index, stop.id)"
                        @dragover="onStopDragOver($event, activeBlock.index, stopIndex)"
                        @drop="onStopDrop($event, activeBlock.index, stopIndex)"
                        @dragend="onStopDragEnd()"
                        @mouseenter="highlightStopMarker(stop.id)"
                        @mouseleave="highlightStopMarker(null)"
                        @click="openPoiPanel(activeBlock.index, stop.id)"
                      >
                        <div class="st-photo">
                          <img v-if="photoOf(stop)" :src="photoOf(stop)" :alt="stop.name" loading="lazy" referrerpolicy="no-referrer" />
                          <span v-else class="st-photo-ph"><AppIcon :name="stop.kind === 'transport' ? 'bus' : stop.kind" :size="22" /></span>
                        </div>
                        <div class="st-info">
                          <div class="st-head">
                            <span v-if="stop.startTime" class="st-time">{{ stop.startTime }}</span>
                            <span class="st-name">{{ stop.name }}</span>
                            <span class="st-cat">{{ KIND_LABELS[stop.kind] }}</span>
                            <button
                              class="st-more"
                              type="button"
                              aria-label="更多操作"
                              :class="{ on: menuStop?.id === stop.id }"
                              @click.stop="menuStop = menuStop?.id === stop.id ? null : { day: activeBlock.index, id: stop.id }; movingStop = null"
                            >
                              <AppIcon name="more" :size="14" />
                            </button>
                          </div>
                          <p class="st-line">
                            <span v-if="stop.minutes !== undefined">建议玩 {{ stayLabel(stop.minutes) }}</span>
                            <span v-if="openTimeOf(stop)" class="st-sep">｜ {{ openTimeOf(stop) }}</span>
                          </p>
                          <p v-if="stop.cost !== undefined" class="st-cost">{{ stop.cost === 0 ? '免费' : yuan(stop.cost) }}</p>
                          <p v-if="stop.bookingNote" class="st-booking"><AppIcon name="alert" :size="13" /><span class="st-booking-txt">{{ stop.bookingNote }}</span></p>

                          <div v-if="menuStop?.id === stop.id" class="st-menu" @click.stop>
                            <button type="button" @click="openEdit(activeBlock.index, stop.id); menuStop = null">编辑</button>
                            <button type="button" :disabled="stopIndex === 0" @click="moveStopBy(activeBlock.index, stop.id, -1)">上移</button>
                            <button type="button" :disabled="stopIndex === activeBlock.day.stops.length - 1" @click="moveStopBy(activeBlock.index, stop.id, 1)">下移</button>
                            <button type="button" @click="movingStop = { day: activeBlock.index, id: stop.id }; menuStop = null">移到某一天</button>
                            <button type="button" class="danger" @click="confirmStop = { day: activeBlock.index, id: stop.id, name: stop.name }; menuStop = null">删除</button>
                          </div>

                          <div v-if="movingStop?.id === stop.id" class="st-menu move-pop" @click.stop>
                            <button v-for="(day, dayIndex) in trip.days" :key="dayIndex" type="button" :disabled="dayIndex === movingStop.day" @click="moveStopToDay(movingStop.day, stop.id, dayIndex)">
                              第 {{ dayIndex + 1 }} 天<template v-if="dayIndex === movingStop.day">（当前）</template>
                            </button>
                            <button type="button" class="new-day" @click="moveStopToDay(movingStop.day, stop.id, trip.days.length)">＋ 新增一天并移入</button>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </template>

                <button class="add-stop" type="button" @click="openAddPanel(activeBlock.index)"><AppIcon name="plus" :size="13" />添加站点</button>
              </div>
            </div>

            <div v-else>
              <div class="wb-section">
                <h2 class="wb-h">天气</h2>
                <div class="weather-title">{{ trip.destination.name }} · 未来 {{ weather?.days.length ?? 4 }} 天预报</div>
                <div v-if="weatherState === 'loading'" class="wx-note"><span class="mini-spin" aria-hidden="true"></span>正在读取天气…</div>
                <div v-else-if="weatherState === 'error'" class="wx-note">
                  天气暂时取不到
                  <button class="btn" type="button" @click="loadWeather()">重试</button>
                </div>
                <template v-else-if="weather">
                  <div v-if="withinForecast && weather.days.length > 0" class="weather-grid">
                    <div v-for="day in weather.days.slice(0, 4)" :key="day.date" class="wx">
                      <div class="wd">{{ weekdayLabel(day.date) }}</div>
                      <div class="wdate">{{ shortDate(day.date) }}</div>
                      <div class="wtxt">{{ day.dayWeather }}</div>
                      <div class="wtemp">{{ day.nightTemp ?? '?' }}<small>~{{ day.dayTemp ?? '?' }}℃</small></div>
                    </div>
                  </div>
                  <div v-else class="wx-note">高德只提供 4 天内的预报，出行日期的天气还没出来。</div>
                  <p class="weather-note">{{ weather.city }} · {{ weather.reportTime }} 更新</p>
                </template>
              </div>

              <div class="wb-section">
                <h2 class="wb-h">预算明细</h2>
                <div class="budget-total">总计<b>{{ yuan(trip.budget.total) }}</b></div>
                <div v-for="row in budgetRows" :key="row.key" class="budget-row">
                  <div class="budget-line"><span class="bl-k">{{ row.label }}</span><span class="bl-v">{{ yuan(row.value) }}</span></div>
                  <div class="bar-track"><div class="bar-fill" :style="{ width: `${row.percent}%`, background: row.color }"></div></div>
                </div>
                <p v-if="budgetRows.length === 0" class="wx-note">还没有填费用。</p>
              </div>
            </div>
          </div>
        </section>

        <section class="col map">
          <MapView ref="view" :center="[trip.destination.location.lng, trip.destination.location.lat]" :zoom="12" @ready="onMapReady">
            <div class="map-tabs">
              <button
                v-for="category in CATEGORIES"
                :key="category.id"
                class="mtab"
                :class="{ on: activeCategory === category.id }"
                type="button"
                @click="pickCategory(category.id)"
              >
                <span class="mi"><AppIcon :name="category.id" :size="15" /></span>{{ category.label }}
              </button>
              <button class="mtab" type="button" @click="pickFavorite()"><span class="mi"><AppIcon name="favorite" :size="15" /></span>收藏</button>
            </div>
            <div class="map-attr-legend">
              <span v-for="(day, index) in trip.days" :key="index" class="legend-item">
                <span class="legend-dot" :style="{ background: dayColor(index) }"></span>第 {{ index + 1 }} 天
              </span>
            </div>
          </MapView>
        </section>
      </div>
    </template>
  </div>

  <!-- 编辑站点 -->
  <Teleport to="body">
    <div v-if="editingStop" class="modal-mask" @click.self="editingStop = null">
      <div class="modal-box" role="dialog" aria-modal="true" aria-label="编辑站点" @keydown.esc="editingStop = null">
        <div class="modal-head">
          <div>
            <h2>编辑站点</h2>
            <p>第 {{ editingStop.day + 1 }} 天 · {{ trip?.days[editingStop.day]?.stops.find((s) => s.id === editingStop?.id)?.name }}</p>
          </div>
          <button class="icon-btn" type="button" aria-label="关闭" @click="editingStop = null"><AppIcon name="close" :size="16" /></button>
        </div>
        <div class="modal-body">
          <div class="frow"><label for="stopName">名称</label><input id="stopName" v-model="editForm.name" class="input" type="text" /></div>
          <div class="frow"><label for="stopTime">到达时间</label><input id="stopTime" v-model="editForm.startTime" class="input" type="text" placeholder="如 09:00" /></div>
          <div class="frow"><label for="stopStay">建议停留</label><span class="unit-wrap"><input id="stopStay" v-model="editForm.minutes" class="input" type="text" inputmode="numeric" placeholder="如 90" /><span class="unit">分钟</span></span></div>
          <div class="frow"><label for="stopCost">费用</label><span class="unit-wrap"><input id="stopCost" v-model="editForm.cost" class="input" type="text" inputmode="decimal" placeholder="门票或人均" /><span class="unit">元</span></span></div>
          <div class="frow"><label for="stopNote">备注</label><textarea id="stopNote" v-model="editForm.note" class="input" rows="2" placeholder="一句话提示"></textarea></div>
        </div>
        <div class="modal-foot">
          <button class="btn" type="button" @click="editingStop = null">取消</button>
          <button class="btn btn-primary" type="button" @click="saveEdit()">保存</button>
        </div>
      </div>
    </div>
  </Teleport>

  <!-- 添加站点 -->
  <Teleport to="body">
    <div v-if="addPanel" class="modal-mask" @click.self="addPanel = null">
      <div class="modal-box add-box" role="dialog" aria-modal="true" aria-label="添加站点">
        <div class="modal-head">
          <div>
            <h2>添加站点</h2>
            <p>从高德搜索，加到第 {{ addPanel.day + 1 }} 天的最后</p>
          </div>
          <div class="head-actions">
            <button class="icon-btn" type="button" aria-label="关闭" @click="addPanel = null"><AppIcon name="close" :size="16" /></button>
          </div>
        </div>
        <div class="modal-body">
          <div class="add-search">
            <input v-model="addQuery" class="input" type="text" placeholder="搜索地点，如 断桥残雪" @input="onAddInput()" @keydown.enter.prevent="searchAdd()" />
            <div class="add-tabs">
              <button
                v-for="category in ADD_CATEGORIES"
                :key="category.id"
                type="button"
                class="add-tab"
                :class="{ on: addCategory === category.id }"
                @click="pickAddCategory(category.id)"
              >
                {{ category.label }}
              </button>
            </div>
          </div>
          <div class="add-list">
            <div v-if="addSearching" class="dest-note"><span class="mini-spin" aria-hidden="true"></span>正在搜索…</div>
            <div v-else-if="addResults.length === 0" class="dest-note">{{ addQuery.trim() || addCategory ? '没有找到相关地点，换个写法试试' : '输入关键词，或选一个类别' }}</div>
            <div
              v-for="place in addResults"
              v-else
              :key="place.poiId"
              class="add-row"
              :class="{ added: addedIds.has(place.poiId) }"
            >
              <span class="row-body">
                <span class="row-name">{{ place.name }}</span>
                <span v-if="place.address" class="row-sub">{{ place.address }}</span>
              </span>
              <span class="row-cat">{{ labelOfPlace(place) }}</span>
              <button class="row-add" type="button" :disabled="addedIds.has(place.poiId)" @click="addStop(place)">
                {{ addedIds.has(place.poiId) ? '已添加' : '添加' }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Teleport>

  <!-- 出发地 -->
  <Teleport to="body">
    <div v-if="originPopOpen" class="pop-scrim" @click="originPopOpen = false"></div>
    <div v-if="originPopOpen" class="popover origin-pop" role="dialog" aria-label="设置出发地">
      <div class="origin-title">设置出发地</div>
      <DestinationField variant="inline" :destination="null" placeholder="城市或地标" @select="pickOrigin" />
      <p class="origin-hint">用于计算“如何到达”的自驾路线。</p>
    </div>
  </Teleport>

  <DatePopover :open="datePopOpen" :anchor="dateChip" :schedule="trip?.schedule ?? null" @apply="applySchedule" @close="datePopOpen = false" />

  <!-- 收起后的悬浮输入框：固定在页面左下角；仅回车/发送或点放大按钮才展开完整对话区 -->
  <div v-if="chatCollapsed" class="chat-mini">
    <div class="chat-mini-head">
      <span class="chat-mini-title"><AppIcon name="spark" :size="14" class="spark" />AI助手</span>
      <button class="mini-expand" type="button" title="展开对话" aria-label="展开对话" @click="chatCollapsed = false"><AppIcon name="expand" :size="14" /></button>
    </div>
    <div class="chat-mini-input">
      <AppIcon name="spark" :size="14" class="mini-spark" />
      <input
        v-model="miniText"
        type="text"
        placeholder="任何旅游相关的问题都可以问我哦"
        aria-label="向 AI 助手提问"
        @keydown.enter.prevent="sendFromMini()"
      />
      <button class="mini-send" type="button" aria-label="发送" @click="sendFromMini()"><AppIcon name="send" :size="14" /></button>
    </div>
  </div>

  <ConfirmDialog :open="Boolean(confirmStop)" title="删除这一站？" body="之后还可以重新添加。" confirm-text="删除" @confirm="removeStop()" @cancel="confirmStop = null" />
  <ConfirmDialog
    :open="confirmDay !== null"
    title="删除这一天？"
    body="这一天的站点会一起删掉，之后可以重新添加。"
    confirm-text="删除"
    @confirm="removeDay()"
    @cancel="confirmDay = null"
  />
  <ConfirmDialog :open="renameOpen" title="编辑线路名称" input-label="线路名称" :input-value="trip?.title" confirm-text="保存" :danger="false" @confirm="applyRename($event)" @cancel="renameOpen = false" />
  <ConfirmDialog
    :open="conflictOpen"
    title="这条线路在别处被改过"
    body="重新加载会用服务器上的版本，本地没保存成功的改动会丢掉。"
    confirm-text="重新加载"
    @confirm="reloadAfterConflict()"
    @cancel="saveState = 'idle'"
  />
  <Transition name="poi-slide">
    <PoiPanel v-if="poiPanelData" :stop="poiPanelData.stop" :place="poiPanelData.place" :place-loading="poiPanelData.placeLoading" :city="poiPanelData.city" @close="poiPanel = null" />
  </Transition>
</template>

<style scoped>
.trip-page {
  height: 100vh;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: #eef1f5;
}

.page-loading,
.page-error {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  color: var(--ink2);
  font-size: 13px;
}

.page-spinner {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2.5px solid var(--blue-line);
  border-top-color: var(--blue);
  animation: page-spin 0.9s linear infinite;
}

@keyframes page-spin {
  to {
    transform: rotate(360deg);
  }
}

.pe-title {
  margin: 4px 0 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--ink);
}

.pe-hint {
  margin: 0;
  color: var(--muted);
}

.pe-actions {
  display: flex;
  gap: 8px;
  margin-top: 10px;
}

.topbar {
  height: 56px;
  flex: 0 0 auto;
  background: #fff;
  border-bottom: 1px solid var(--line);
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 18px;
  z-index: 10;
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  text-decoration: none;
  color: inherit;
  flex: 0 0 auto;
}

.brand .logo {
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: linear-gradient(135deg, #4b8dfd, #7a64f8);
  display: grid;
  place-items: center;
  color: #fff;
  box-shadow: 0 5px 12px -6px rgba(80, 100, 240, 0.7);
}

.title-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.trip-title {
  border: 0;
  background: transparent;
  padding: 4px 6px;
  margin: -4px -6px;
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.2px;
  color: var(--ink);
  cursor: pointer;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  border-radius: 8px;
}

.trip-title:hover {
  background: #f4f6fa;
}

.ai-tag {
  flex: 0 0 auto;
  font-size: 11px;
  font-weight: 600;
  color: var(--blue-d);
  background: var(--blue-soft);
  border: 1px solid var(--blue-line);
  border-radius: 6px;
  padding: 2px 7px;
}

.date-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--ink2);
  font-size: 12.5px;
  border: 1px solid var(--line2);
  background: #fff;
  padding: 5px 9px;
  border-radius: 8px;
  flex: 0 0 auto;
  cursor: pointer;
}

.date-chip:hover {
  background: #f6f8fb;
  border-color: var(--blue-line);
  color: var(--ink);
}

.top-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 10px;
  flex: 0 0 auto;
}

.save-hint {
  font-size: 12px;
  color: var(--muted);
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
}

.save-hint.bad {
  color: var(--red-d);
}

.save-hint.warn {
  color: var(--amber);
}

.mini-btn {
  border: 1px solid currentColor;
  background: #fff;
  border-radius: 6px;
  font-size: 11.5px;
  font-weight: 600;
  padding: 2px 8px;
  cursor: pointer;
  color: inherit;
}

.mini-btn:hover {
  background: #f6f8fb;
}

.body {
  flex: 1 1 auto;
  display: flex;
  gap: 8px;
  padding: 8px;
  min-height: 0;
  overflow: hidden;
}

.col {
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 12px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: hidden;
  box-shadow: var(--shadow-sm);
}

.chat {
  flex: 19 1 0;
  min-width: 320px;
  transition: flex-basis 0.2s ease, min-width 0.2s ease, opacity 0.2s ease, border-width 0.2s ease, border-color 0.2s ease;
}

.body.chat-collapsed .chat {
  flex: 0 0 0px;
  min-width: 0;
  opacity: 0;
  border-width: 0;
  pointer-events: none;
}

.chat-collapse {
  border: 0;
  background: transparent;
  color: #9aa4b2;
  cursor: pointer;
  padding: 4px;
  border-radius: 7px;
  display: grid;
  place-items: center;
  margin-left: auto;
  transition: 0.14s;
}

.chat-collapse:hover {
  background: #f4f6fa;
  color: var(--blue);
}

/* 收起后的悬浮输入框：固定在页面左下角，只在收起时渲染；悬停向上展开出标题和放大按钮 */
.chat-mini {
  position: fixed;
  left: 16px;
  bottom: 16px;
  z-index: 60;
  width: 320px;
  background: #fff;
  border: 1px solid var(--line2);
  border-radius: 14px;
  box-shadow: 0 12px 30px -12px rgba(24, 39, 75, 0.35);
  overflow: hidden;
}

.chat-mini:hover {
  transform: translateY(-2px);
  box-shadow: 0 16px 36px -12px rgba(24, 39, 75, 0.45);
}

.chat-mini-head {
  display: none;
  align-items: center;
  justify-content: space-between;
  padding: 10px 12px 4px;
}

.chat-mini:hover .chat-mini-head {
  display: flex;
}

.chat-mini-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 800;
  color: var(--ink);
}

.chat-mini-title .spark {
  color: var(--blue);
}

.mini-expand {
  border: 0;
  background: transparent;
  color: #9aa4b2;
  cursor: pointer;
  padding: 3px;
  border-radius: 6px;
  display: grid;
  place-items: center;
}

.mini-expand:hover {
  background: #f4f6fa;
  color: var(--blue);
}

.chat-mini-input {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 8px 10px 10px;
  background: #f5f7fa;
  border: 1px solid var(--line2);
  border-radius: 999px;
  padding: 8px 8px 8px 12px;
}

.mini-spark {
  color: #9aa4b2;
  flex: 0 0 auto;
}

.chat-mini-input input {
  flex: 1 1 auto;
  min-width: 0;
  border: 0;
  background: transparent;
  outline: none;
  font-size: 12.5px;
  color: var(--ink);
}

.chat-mini-input input::placeholder {
  color: var(--muted);
}

.mini-send {
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 50%;
  background: #e3e8f0;
  color: #7b8697;
  display: grid;
  place-items: center;
  cursor: pointer;
}

.mini-send:hover {
  background: var(--blue);
  color: #fff;
}

/* 收起对话后：左栏消失，详情照常，地图明显变宽 */
.mid {
  flex: 18 1 0;
  min-width: 360px;
  transition: flex-basis 0.2s ease;
}

.map {
  flex: 30 1 0;
  min-width: 360px;
  position: relative;
  padding: 0;
}

.chat-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 13px 15px 10px;
  flex: 0 0 auto;
}

.chat-busy {
  font-size: 11.5px;
  color: var(--amber);
}

.ai-title {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 14px;
  font-weight: 700;
}

.spark {
  color: var(--blue);
}

.chat-scroll {
  flex: 1 1 auto;
  overflow: auto;
  padding: 0 15px 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.msg {
  max-width: 88%;
  font-size: 13px;
  line-height: 1.7;
}

.msg.user {
  align-self: flex-end;
  background: var(--blue);
  color: #fff;
  padding: 9px 13px;
  border-radius: 14px 14px 3px 14px;
  overflow-wrap: anywhere;
}

.msg.ai {
  align-self: flex-start;
  background: #f4f6fa;
  color: #333b47;
  padding: 11px 13px;
  border-radius: 14px 14px 14px 3px;
}

.msg.ai p {
  margin: 0;
  overflow-wrap: anywhere;
}

/* AI 回复的 Markdown 排版 */
.md-body {
  overflow-wrap: anywhere;
}

.md-body :deep(p) {
  margin: 0 0 8px;
}

.md-body :deep(p:last-child) {
  margin-bottom: 0;
}

.md-body :deep(ul),
.md-body :deep(ol) {
  margin: 6px 0;
  padding-left: 18px;
}

.md-body :deep(li) {
  margin: 3px 0;
}

.md-body :deep(h1),
.md-body :deep(h2),
.md-body :deep(h3),
.md-body :deep(h4) {
  margin: 8px 0 4px;
  font-size: 13px;
  font-weight: 700;
}

.md-body :deep(strong) {
  color: var(--ink);
}

.md-body :deep(code) {
  background: rgba(24, 39, 75, 0.07);
  border-radius: 4px;
  padding: 1px 5px;
  font-family: 'SFMono-Regular', ui-monospace, Menlo, Consolas, monospace;
  font-size: 11.5px;
}

.md-body :deep(pre) {
  background: #f0f2f6;
  border-radius: 8px;
  padding: 8px 10px;
  overflow: auto;
}

.md-body :deep(a) {
  color: var(--blue-d);
}

.md-body :deep(blockquote) {
  margin: 6px 0;
  padding: 2px 0 2px 10px;
  border-left: 3px solid var(--blue-line);
  color: var(--ink2);
}

.md-body :deep(hr) {
  border: 0;
  border-top: 1px solid var(--line2);
  margin: 8px 0;
}

.msg-actions {
  display: flex;
  gap: 8px;
  margin-top: 9px;
}

.msg-actions button {
  border: 1px solid var(--line2);
  background: #fff;
  border-radius: 8px;
  font-size: 12px;
  color: var(--blue-d);
  font-weight: 600;
  padding: 5px 11px;
  cursor: pointer;
}

.msg-actions button:hover {
  background: var(--blue-soft);
  border-color: var(--blue-line);
}

.msg-undone {
  margin-top: 8px;
  font-size: 11.5px;
  color: var(--muted);
}

.chat-typing {
  color: var(--ink2);
}

.chat-placeholder {
  border: 1px dashed var(--blue-line);
  background: #fbfdff;
  border-radius: 12px;
  padding: 18px 16px;
  text-align: center;
}

.cp-icon {
  color: #8fb0f2;
}

.cp-title {
  margin: 6px 0 0;
  font-size: 13px;
  font-weight: 700;
}

.cp-hint {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--muted);
  line-height: 1.6;
}

.tips-card {
  border: 1px solid var(--line2);
  border-radius: 12px;
  padding: 12px 14px;
}

.tips-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 700;
}

.tips-text {
  margin: 6px 0 0;
  font-size: 12.5px;
  line-height: 1.7;
  color: #3d4653;
}

.typing {
  display: inline-flex;
  gap: 3px;
  margin-left: 6px;
}

.typing i {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--blue);
  animation: typing 1.2s ease infinite;
}

.typing i:nth-child(2) {
  animation-delay: 0.15s;
}

.typing i:nth-child(3) {
  animation-delay: 0.3s;
}

@keyframes typing {
  0%,
  60%,
  100% {
    opacity: 0.25;
  }
  30% {
    opacity: 1;
  }
}

.chat-input {
  flex: 0 0 auto;
  padding: 8px 12px 12px;
  border-top: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.quick-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.qchip {
  border: 1px solid var(--line2);
  background: #fff;
  border-radius: 9px;
  padding: 6px 11px;
  font-size: 12px;
  color: var(--ink);
  cursor: pointer;
  transition: 0.14s;
}

.qchip:hover {
  border-color: var(--blue-line);
  background: var(--blue-soft);
}

.input-box {
  display: flex;
  align-items: center;
  gap: 8px;
  background: #f5f7fa;
  border: 1px solid var(--line2);
  border-radius: 10px;
  padding: 6px 6px 6px 12px;
}

.input-box input {
  flex: 1 1 auto;
  border: 0;
  background: transparent;
  outline: none;
  font-size: 12.5px;
  color: var(--ink);
  min-width: 0;
}

.input-box input::placeholder {
  color: var(--muted);
}

.input-box input:disabled {
  color: var(--muted);
}

.send-btn {
  width: 32px;
  height: 32px;
  flex: 0 0 auto;
  border-radius: 8px;
  border: 0;
  background: var(--blue);
  color: #fff;
  display: grid;
  place-items: center;
  cursor: pointer;
}

.send-btn:hover:not(:disabled) {
  background: var(--blue-d);
}

.send-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.mid-head {
  display: flex;
  align-items: center;
  gap: 22px;
  padding: 13px 16px 0;
  flex: 0 0 auto;
}

.tm-tab {
  border: 0;
  background: transparent;
  padding: 6px 0 11px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--ink2);
  cursor: pointer;
  position: relative;
}

.tm-tab.active {
  color: var(--ink);
}

.tm-tab.active::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 2px;
  height: 2.5px;
  border-radius: 2px;
  background: var(--blue);
}

.day-tabs {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 16px 10px;
  flex: 0 0 auto;
  overflow-x: auto;
  border-bottom: 1px solid var(--line);
}

.dtab {
  border: 1px solid var(--line2);
  background: #fff;
  border-radius: 999px;
  padding: 6px 14px;
  font-size: 12.5px;
  color: var(--ink2);
  cursor: pointer;
  white-space: nowrap;
  transition: 0.14s;
  flex: 0 0 auto;
}

.dtab:hover {
  border-color: var(--blue-line);
}

.dtab.active {
  background: #20242e;
  border-color: #20242e;
  color: #fff;
  font-weight: 600;
}

.dtab-add {
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  border-radius: 50%;
  border: 0;
  background: var(--blue);
  color: #fff;
  cursor: pointer;
  display: grid;
  place-items: center;
  margin-left: auto;
  box-shadow: 0 5px 12px -5px rgba(43, 110, 242, 0.8);
}

.mid-scroll {
  flex: 1 1 auto;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 14px 18px 24px;
}

.mid-h {
  font-size: 17px;
  font-weight: 800;
  margin: 2px 0 12px;
}

.ov-card {
  border: 1px solid var(--line2);
  border-radius: 12px;
  padding: 12px 14px;
  margin-bottom: 10px;
  position: relative;
  background: #fff;
  cursor: pointer;
  transition: border-color 0.16s, box-shadow 0.16s, background 0.16s;
}

.ov-card::before {
  content: '';
  position: absolute;
  left: 0;
  top: 12px;
  bottom: 12px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--accent, var(--blue));
}

.ov-card:hover {
  border-color: var(--accent, var(--blue));
  box-shadow: 0 4px 14px -8px rgba(24, 39, 75, 0.2);
}

.ov-card:focus-visible {
  outline: 2px solid var(--blue);
  outline-offset: 2px;
}

.ov-card.sel {
  border-color: var(--accent, var(--blue));
  background: color-mix(in srgb, var(--accent, var(--blue)) 5%, #fff);
  box-shadow: 0 6px 18px -10px rgba(24, 39, 75, 0.45);
}

.ov-card.sel::before {
  width: 6px;
}

.ov-card h4 {
  margin: 0 0 6px;
  font-size: 14px;
  font-weight: 700;
  padding-left: 8px;
  padding-right: 40px;
}

.ov-card p {
  margin: 0;
  padding-left: 8px;
  font-size: 12.5px;
  line-height: 1.7;
  color: #5b6472;
}

.ov-hint {
  position: absolute;
  top: 10px;
  right: 12px;
  display: inline-flex;
  align-items: center;
  width: 22px;
  height: 22px;
  justify-content: center;
  border-radius: 7px;
  font-size: 11px;
  font-weight: 600;
  color: var(--accent, var(--blue));
  background: color-mix(in srgb, var(--accent, var(--blue)) 10%, #fff);
  opacity: 0;
  transform: translateY(-2px);
  transition: opacity 0.15s, transform 0.15s;
}

.ov-card:hover .ov-hint,
.ov-card.sel .ov-hint {
  opacity: 1;
  transform: none;
}

.ov-stats {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;
  margin: 12px 0 22px;
}

.stat {
  border: 1px solid var(--line2);
  border-radius: 10px;
  padding: 10px 12px;
  background: #fbfcfe;
}

.stat .k {
  font-size: 11.5px;
  color: var(--muted);
}

.stat .v {
  font-size: 14px;
  font-weight: 700;
  margin-top: 3px;
  white-space: nowrap;
  color: var(--blue-d);
}

.stat .v.muted {
  color: var(--ink2);
  font-weight: 600;
}

.day-block {
  margin-bottom: 24px;
}

.db-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}

.db-date {
  font-size: 11.5px;
  color: var(--muted);
  margin-bottom: 2px;
}

.db-title {
  font-size: 15px;
  font-weight: 700;
}

.db-actions {
  display: flex;
  gap: 6px;
  flex: 0 0 auto;
}

.db-act {
  border: 1px solid var(--line2);
  background: #fff;
  border-radius: 7px;
  font-size: 11.5px;
  color: var(--ink2);
  padding: 4px 9px;
  cursor: pointer;
  white-space: nowrap;
}

.db-act:hover:not(:disabled) {
  border-color: var(--blue-line);
  color: var(--ink);
}

.db-act.danger:hover:not(:disabled) {
  border-color: #f4caca;
  color: var(--red-d);
}

.day-summary {
  font-size: 12.5px;
  color: var(--ink2);
  margin: -6px 0 12px;
}

.day-empty {
  border: 1px dashed #cdd6e3;
  border-radius: 12px;
  background: #fbfcfe;
  padding: 26px 16px;
  text-align: center;
}

.day-empty p {
  margin: 0 0 10px;
  font-size: 12.5px;
  color: var(--muted);
}

.station {
  display: flex;
  gap: 11px;
}

.rail {
  flex: 0 0 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 26px;
}

.rail .num {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  color: #fff;
  font-size: 12px;
  font-weight: 700;
  flex: 0 0 auto;
  background: var(--pin, var(--blue));
  box-shadow: 0 3px 8px -3px rgba(24, 39, 75, 0.35);
}

.rail .vline {
  flex: 1 1 auto;
  width: 2px;
  background: #e4e9f1;
  margin: 3px 0;
  min-height: 14px;
}

.st-body {
  flex: 1 1 auto;
  min-width: 0;
  padding-bottom: 10px;
}

/* 卡片统一高度：图片和信息区都固定 78px，文字超出截断（备注看详情面板） */
.st-card {
  border: 1px solid var(--line2);
  border-radius: 11px;
  padding: 10px;
  background: #fff;
  transition: 0.14s;
  position: relative;
  display: flex;
  gap: 10px;
  align-items: stretch;
  height: 98px;
}

/* 卡片左侧的地点图 */
.st-photo {
  flex: 0 0 92px;
  width: 92px;
  height: 78px;
  border-radius: 8px;
  overflow: hidden;
  background: #f2f5f9;
}

.st-photo img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.st-photo-ph {
  width: 100%;
  height: 100%;
  display: grid;
  place-items: center;
  color: #b6c0cd;
}

.st-info {
  flex: 1 1 auto;
  min-width: 0;
  height: 78px;
  overflow: hidden;
}

/* 卡片第二行：建议玩时长 + 开放时间（超长截断） */
.st-line {
  margin: 4px 0 0;
  font-size: 11.5px;
  color: var(--ink2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.st-sep {
  color: #c3ccd8;
}

.st-cost {
  margin: 2px 0 0;
  font-size: 12px;
  font-weight: 700;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* 站点之间的建议交通（短途步行，否则驾车；点开看两种方式） */
.st-leg {
  margin: 6px 0 6px 12px;
  padding: 2px 0 2px 13px;
  border-left: 2px solid #e4e9f1;
  cursor: pointer;
  user-select: none;
}

.st-leg-main {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11.5px;
  color: var(--ink2);
}

.st-leg-ic {
  color: #9aa4b2;
  display: grid;
  place-items: center;
}

.st-leg-txt {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.st-leg-chevron {
  transition: 0.15s;
  color: #9aa4b2;
}

.st-leg-chevron.on {
  transform: rotate(180deg);
}

.st-leg-more {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 3px;
  padding-left: 20px;
}

.st-leg-row {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: #6b7482;
}

.st-leg .dim {
  color: #b6c0cd;
}

.st-card:hover {
  border-color: var(--blue-line);
  box-shadow: 0 4px 14px -8px rgba(24, 39, 75, 0.2);
}

/* 拖拽排序：源卡半透明，插入位置显示彩色横线 */
.st-card[draggable='true'] {
  cursor: grab;
}

.st-card:active {
  cursor: grabbing;
}

.st-card.drag-src {
  opacity: 0.45;
}

.st-card.drop-above::before,
.st-card.drop-below::after {
  content: '';
  position: absolute;
  left: 8px;
  right: 8px;
  height: 3px;
  border-radius: 2px;
  background: var(--pin, var(--blue));
  z-index: 1;
}

.st-card.drop-above::before {
  top: -7px;
}

.st-card.drop-below::after {
  bottom: -7px;
}

/* 站点详情弹层的滑入滑出 */
.poi-slide-enter-active,
.poi-slide-leave-active {
  transition: 0.22s ease;
}

.poi-slide-enter-from,
.poi-slide-leave-to {
  opacity: 0;
  transform: translateX(24px);
}

.st-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: nowrap;
}

.st-time {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
  flex: none;
}

.st-name {
  font-size: 13.5px;
  font-weight: 700;
  color: var(--ink);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.st-cat {
  font-size: 11px;
  font-weight: 600;
  color: var(--blue-d);
  background: var(--blue-soft);
  border-radius: 5px;
  padding: 1px 6px;
}

.st-more {
  margin-left: auto;
  border: 0;
  background: transparent;
  color: #9aa4b2;
  cursor: pointer;
  padding: 2px 5px;
  border-radius: 5px;
  display: grid;
  place-items: center;
}

.st-more:hover,
.st-more.on {
  background: #f4f6fa;
  color: var(--ink2);
}

.st-desc {
  font-size: 12px;
  color: #6b7482;
  margin: 5px 0 0;
  line-height: 1.6;
}

.st-booking {
  display: flex;
  align-items: center;
  gap: 5px;
  margin: 4px 0 0;
  font-size: 11.5px;
  color: var(--amber);
}

.st-booking-txt {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.st-menu {
  position: absolute;
  right: 10px;
  top: 40px;
  z-index: 20;
  min-width: 128px;
  background: #fff;
  border: 1px solid var(--line2);
  border-radius: 10px;
  box-shadow: 0 12px 30px -12px rgba(24, 39, 75, 0.4);
  padding: 5px;
}

.st-menu button {
  display: block;
  width: 100%;
  text-align: left;
  border: 0;
  background: transparent;
  border-radius: 6px;
  padding: 7px 10px;
  font-size: 12.5px;
  color: var(--ink);
  cursor: pointer;
}

.st-menu button:hover:not(:disabled) {
  background: #f4f6fa;
}

.st-menu button:disabled {
  color: #b3bbc8;
  cursor: not-allowed;
}

.st-menu button.danger {
  color: var(--red-d);
}

.st-menu.move-pop {
  top: 40px;
}

.st-menu .new-day {
  color: var(--blue-d);
  font-weight: 600;
  border-top: 1px solid var(--line-soft);
  border-radius: 0 0 6px 6px;
  margin-top: 2px;
  padding-top: 8px;
}

.add-stop {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: 100%;
  border: 1px dashed #cdd6e3;
  background: #fbfcfe;
  border-radius: 10px;
  color: var(--blue-d);
  font-size: 12.5px;
  font-weight: 600;
  padding: 9px;
  cursor: pointer;
  margin-top: 6px;
}

.add-stop:hover {
  border-color: var(--blue);
  background: var(--blue-soft);
}

.arrive {
  border: 1px solid var(--line2);
  border-radius: 12px;
  padding: 14px 16px;
  margin-top: 6px;
}

.arrive.clickable {
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s;
}

.arrive.clickable:hover {
  border-color: var(--blue-line);
  box-shadow: 0 4px 14px -8px rgba(24, 39, 75, 0.2);
}

.arrive-link {
  font-size: 11.5px;
  font-weight: 600;
  color: var(--blue-d);
}

.arrive-link.on {
  color: var(--green);
}

.depart-card {
  display: flex;
  align-items: center;
  gap: 10px;
  border: 1px solid var(--line2);
  border-radius: 11px;
  background: #fbfcfe;
  padding: 10px 12px;
  margin-bottom: 10px;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}

.depart-card:hover {
  border-color: var(--blue-line);
  background: var(--blue-soft);
}

.depart-card.on {
  border-color: var(--blue);
  background: var(--blue-soft);
}

.depart-ic {
  flex: 0 0 auto;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: #eef1f6;
  color: var(--ink2);
  display: grid;
  place-items: center;
}

.depart-card.on .depart-ic {
  background: #fff;
  color: var(--blue);
}

.depart-body {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12.5px;
  color: var(--ink2);
}

.depart-body b {
  color: var(--ink);
  font-weight: 700;
}

.depart-act {
  flex: 0 0 auto;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--blue-d);
}

.depart-card.on .depart-act {
  color: var(--green);
}

.arrive-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}

.arrive-title {
  font-size: 15px;
  font-weight: 800;
}

.arrive-hint {
  font-size: 11.5px;
  color: var(--muted);
}

.arrive-stats {
  display: flex;
  align-items: center;
  border: 1px solid var(--line2);
  border-radius: 10px;
  overflow: hidden;
  background: #fbfcfe;
}

.as-item {
  flex: 1;
  text-align: center;
  padding: 13px 8px;
}

.as-item + .as-item {
  border-left: 1px solid var(--line2);
}

.as-item .num {
  font-size: 15px;
  font-weight: 800;
  color: var(--ink);
  white-space: nowrap;
}

.as-item .lbl {
  font-size: 11px;
  color: var(--muted);
  margin-top: 2px;
}

.arrive-note {
  font-size: 11.5px;
  color: var(--muted);
  margin-top: 10px;
}

.arrive-empty {
  border: 1px dashed #cdd6e3;
  border-radius: 10px;
  background: #fbfcfe;
  padding: 14px 16px;
}

.arrive-empty p {
  margin: 0 0 10px;
  font-size: 12.5px;
  color: #5b6472;
}

.wb-section {
  margin-bottom: 26px;
}

.wb-h {
  font-size: 16px;
  font-weight: 800;
  margin: 4px 0 12px;
}

.weather-title {
  font-size: 13px;
  font-weight: 700;
  margin-bottom: 10px;
}

.weather-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  gap: 8px;
}

.wx {
  border: 1px solid var(--line2);
  border-radius: 11px;
  padding: 12px 8px;
  text-align: center;
  background: #fff;
}

.wx .wd {
  font-size: 11.5px;
  color: var(--muted);
}

.wx .wdate {
  font-size: 12.5px;
  font-weight: 700;
  margin-top: 1px;
}

.wx .wtxt {
  font-size: 12px;
  color: var(--ink2);
  margin-top: 8px;
}

.wx .wtemp {
  font-size: 12.5px;
  font-weight: 700;
  margin-top: 3px;
  white-space: nowrap;
}

.wx .wtemp small {
  font-weight: 500;
  color: var(--ink2);
}

.wx-note {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12.5px;
  color: var(--muted);
  padding: 10px 0;
}

.mini-spin {
  width: 14px;
  height: 14px;
  flex: 0 0 auto;
  border-radius: 50%;
  border: 2px solid var(--blue-line);
  border-top-color: var(--blue);
  animation: page-spin 0.9s linear infinite;
}

.weather-note {
  font-size: 11.5px;
  color: var(--muted);
  margin-top: 10px;
}

.budget-total {
  font-size: 14px;
  font-weight: 700;
  margin-bottom: 14px;
}

.budget-total b {
  font-size: 20px;
  font-weight: 800;
  color: var(--ink);
  margin-left: 4px;
}

.budget-row {
  margin-bottom: 13px;
}

.budget-line {
  display: flex;
  justify-content: space-between;
  font-size: 12.5px;
  margin-bottom: 6px;
}

.budget-line .bl-k {
  color: var(--ink2);
}

.budget-line .bl-v {
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.bar-track {
  height: 9px;
  border-radius: 6px;
  background: #eef2f8;
  overflow: hidden;
}

.bar-fill {
  height: 100%;
  border-radius: 6px;
}

.map-tabs {
  position: absolute;
  left: 12px;
  top: 12px;
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  max-width: calc(100% - 24px);
  z-index: 5;
}

.mtab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: rgba(255, 255, 255, 0.97);
  border: 1px solid var(--line);
  border-radius: 999px;
  padding: 7px 12px;
  font-size: 12.5px;
  color: var(--ink);
  box-shadow: var(--shadow-sm);
  cursor: pointer;
  white-space: nowrap;
  transition: border-color 0.16s, box-shadow 0.16s, background 0.16s;
}

.mtab:hover {
  border-color: var(--blue-line);
  box-shadow: 0 2px 10px -2px rgba(24, 39, 75, 0.16);
}

.mtab.on {
  background: var(--blue);
  border-color: var(--blue);
  color: #fff;
}

.mtab .mi {
  display: grid;
  place-items: center;
  line-height: 0;
}

.map-attr-legend {
  position: absolute;
  left: 12px;
  bottom: 12px;
  z-index: 5;
  display: flex;
  gap: 12px;
  background: rgba(255, 255, 255, 0.92);
  border-radius: 8px;
  padding: 5px 10px;
  font-size: 11.5px;
  color: var(--ink2);
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.legend-dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  border: 1.5px solid #fff;
  box-shadow: 0 0 0 1px rgba(24, 39, 75, 0.1);
}

/* 弹窗（编辑站点 / 添加站点） */
.modal-mask {
  position: fixed;
  inset: 0;
  z-index: 70;
  background: rgba(17, 22, 32, 0.42);
  display: grid;
  place-items: center;
  padding: 20px;
}

.modal-box {
  width: min(440px, calc(100vw - 28px));
  max-height: 78vh;
  background: #fff;
  border: 1px solid var(--line);
  border-radius: 16px;
  box-shadow: 0 30px 70px -24px rgba(24, 39, 75, 0.5);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  animation: modal-pop 0.18s ease-out;
}

.add-box {
  width: min(480px, calc(100vw - 28px));
}

@keyframes modal-pop {
  from {
    opacity: 0;
    transform: translateY(-8px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

.modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  padding: 17px 20px 14px;
  border-bottom: 1px solid var(--line-soft);
}

.modal-head h2 {
  margin: 0;
  font-size: 17px;
  font-weight: 800;
}

.modal-head p {
  margin: 5px 0 0;
  font-size: 12px;
  color: var(--muted);
}

.head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.modal-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 6px 20px 14px;
}

.frow {
  display: grid;
  grid-template-columns: 110px 1fr;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
}

.frow label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink2);
  line-height: 1.4;
}

.frow textarea.input {
  resize: vertical;
  min-height: 52px;
}

.unit-wrap {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.unit-wrap .input {
  flex: 1 1 auto;
}

.unit {
  flex: 0 0 auto;
  font-size: 12px;
  color: var(--muted);
}

.input {
  width: 100%;
  border: 1px solid var(--line);
  border-radius: 9px;
  padding: 8px 11px;
  font-size: 12.5px;
  color: var(--ink);
  background: #fbfcfe;
  outline: none;
  transition: border-color 0.16s, box-shadow 0.16s;
}

.input:focus {
  border-color: var(--blue);
  box-shadow: 0 0 0 3px rgba(43, 110, 242, 0.1);
  background: #fff;
}

.modal-foot {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding: 13px 20px;
  border-top: 1px solid var(--line-soft);
  background: #fcfdff;
}

.modal-hint {
  margin-right: auto;
  font-size: 11.5px;
  color: var(--muted);
}

.add-search {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 10px 0 12px;
  flex-wrap: wrap;
}

.add-search .input {
  flex: 1 1 200px;
}

.add-tabs {
  display: flex;
  gap: 6px;
  flex: 0 0 auto;
}

.add-tab {
  border: 1px solid var(--line2);
  background: #fff;
  border-radius: 999px;
  padding: 5px 13px;
  font-size: 12px;
  color: var(--ink2);
  cursor: pointer;
  transition: 0.14s;
}

.add-tab:hover {
  border-color: var(--blue-line);
}

.add-tab.on {
  background: var(--blue);
  border-color: var(--blue);
  color: #fff;
  font-weight: 600;
}

.add-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-bottom: 4px;
}

.add-row {
  display: flex;
  align-items: center;
  gap: 10px;
  border-radius: 10px;
  padding: 9px 10px;
}

.add-row.added {
  color: var(--muted);
}

.row-body {
  min-width: 0;
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.row-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.add-row.added .row-name {
  color: var(--muted);
}

.row-sub {
  font-size: 11.5px;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.row-cat {
  flex: 0 0 auto;
  font-size: 11px;
  font-weight: 600;
  color: var(--blue-d);
  background: var(--blue-soft);
  border-radius: 5px;
  padding: 2px 7px;
}

.row-add {
  flex: 0 0 auto;
  border: 1px solid var(--blue);
  background: #fff;
  color: var(--blue-d);
  border-radius: 8px;
  font-size: 12px;
  font-weight: 600;
  padding: 5px 14px;
  cursor: pointer;
}

.row-add:hover:not(:disabled) {
  background: var(--blue-soft);
}

.row-add:disabled {
  border-color: var(--line2);
  color: var(--muted);
  cursor: default;
}

.dest-note {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 4px;
  font-size: 12.5px;
  color: var(--muted);
}

/* 出发地弹层 */
.pop-scrim {
  position: fixed;
  inset: 0;
  z-index: 84;
}

.origin-pop {
  position: fixed;
  z-index: 85;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  width: 320px;
  padding: 14px;
}

.origin-title {
  font-size: 13px;
  font-weight: 700;
  margin-bottom: 10px;
}

.origin-hint {
  margin: 8px 0 0;
  font-size: 11.5px;
  color: var(--muted);
  line-height: 1.6;
}

@media (max-width: 1100px) {
  .chat {
    display: none;
  }
}
</style>
