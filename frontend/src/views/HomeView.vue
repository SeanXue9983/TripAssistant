<script setup lang="ts">
// 首页：左边规划表单和“我的线路”，右边地图。按 docs/ui/index.html 的设计稿实现。
import { computed, onMounted, reactive, ref } from 'vue';
import { useRouter } from 'vue-router';
import type { AMapMap, AMapMarker, AMapNamespace } from '@/lib/amap-types';
import type { Destination, Preferences, Place, PlanRequest, Schedule, TripContent, TripSummary, Day } from '@trip/contract';
import { api, messageOf, type PlaceCategoryId } from '@/lib/api';
import { appConfig, loadAppConfig, openSettings } from '@/lib/app-config';
import { addDays, formatDate, longDate, scheduleDays, scheduleLabel, toDate, yuan } from '@/lib/format';
import { loadUserProfile, userProfile } from '@/lib/profile';
import { savePlanningTask } from '@/lib/planning';
import { showToast } from '@/lib/toast';
import { tripToContent } from '@/lib/trip';
import AppIcon from '@/components/AppIcon.vue';
import ConfirmDialog from '@/components/ConfirmDialog.vue';
import DatePopover from '@/components/DatePopover.vue';
import DestinationField from '@/components/DestinationField.vue';
import MapView from '@/components/MapView.vue';
import PrefPopover from '@/components/PrefPopover.vue';
import ProfileModal from '@/components/ProfileModal.vue';

const router = useRouter();

// ---------- 规划表单 ----------
const origin = ref<Destination | null>(null);
const destination = ref<Destination | null>(null);
const schedule = ref<Schedule | null>(null);
const preferences = ref<Preferences | null>(null);

const dateField = ref<HTMLButtonElement | null>(null);
const prefToggle = ref<HTMLButtonElement | null>(null);
const originChip = ref<HTMLButtonElement | null>(null);
const datePopOpen = ref(false);
const prefPopOpen = ref(false);
const originPopOpen = ref(false);

const scheduleText = computed(() => (schedule.value ? scheduleLabel(schedule.value) : '请选择'));
const scheduleFilled = computed(() => Boolean(schedule.value));
const prefSummary = computed(() => {
  const prefs = preferences.value;
  if (!prefs) return '';
  const parts: string[] = [...(prefs.companions ?? []), ...(prefs.styles ?? [])];
  if (prefs.pace) parts.push({ tight: '紧凑', moderate: '适中', relaxed: '宽松' }[prefs.pace]);
  if (prefs.lodging) parts.push({ comfort: '舒适型', upscale: '高档型', luxury: '豪华型' }[prefs.lodging]);
  if (prefs.timing) parts.push(prefs.timing === 'early' ? '偏早出' : '偏晚归');
  return parts.join(' · ');
});

/** 旅行偏好弹层的默认值：表单里没填就用个人信息里的默认偏好。 */
const popoverPreferences = computed<Preferences | null>(() => preferences.value ?? userProfile.preferences ?? null);

function onPickOrigin(picked: Destination): void {
  origin.value = picked;
  originPopOpen.value = false;
}

function onPickDestination(picked: Destination): void {
  destination.value = picked;
  void view.value?.flyTo([picked.center.lng, picked.center.lat], 12);
}

// ---------- 线路列表 ----------
interface TripsState {
  status: 'loading' | 'ready' | 'error';
  list: TripSummary[];
  error: string;
}
const trips = reactive<TripsState>({ status: 'loading', list: [], error: '' });
const menuFor = ref<string | null>(null);
const deleting = ref<TripSummary | null>(null);
const renaming = ref<TripSummary | null>(null);

async function loadTrips(): Promise<void> {
  trips.status = 'loading';
  trips.error = '';
  try {
    trips.list = (await api.trips()).trips;
    trips.status = 'ready';
  } catch (reason) {
    trips.status = 'error';
    trips.error = messageOf(reason);
  }
}

async function confirmDelete(): Promise<void> {
  const target = deleting.value;
  if (!target) return;
  deleting.value = null;
  try {
    await api.deleteTrip(target.id);
    showToast('线路已删除');
    await loadTrips();
  } catch (reason) {
    showToast(messageOf(reason));
  }
}

async function confirmRename(title: string): Promise<void> {
  const target = renaming.value;
  if (!target || !title) {
    renaming.value = null;
    return;
  }
  renaming.value = null;
  try {
    const trip = await api.trip(target.id);
    await api.saveTrip(trip.id, { ...tripToContent(trip), title }, trip.updatedAt);
    showToast('线路已改名');
    await loadTrips();
  } catch (reason) {
    showToast(messageOf(reason));
  }
}

function openTrip(id: string): void {
  void router.push(`/trips/${id}`);
}

// ---------- 创建线路 ----------
function requireForm(): { destination: Destination; schedule: Schedule } | null {
  if (!destination.value) {
    showToast('先选择目的地，再创建线路');
    return null;
  }
  if (!schedule.value) {
    showToast('先选择出行日期或天数');
    return null;
  }
  return { destination: destination.value, schedule: schedule.value };
}

async function createManually(): Promise<void> {
  const form = requireForm();
  if (!form) return;
  const days = scheduleDays(form.schedule);
  const dayList: Day[] = Array.from({ length: days }, (_, index) => {
    const date =
      form.schedule.mode === 'fixed' ? formatDate(addDays(toDate(form.schedule.startDate), index)) : undefined;
    return date ? { date, stops: [] } : { stops: [] };
  });
  const content: TripContent = {
    title: `${form.destination.name}${days}日`,
    destination: {
      name: form.destination.name,
      poiId: form.destination.poiId,
      location: form.destination.center,
      adcode: form.destination.adcode,
    },
    origin: origin.value
      ? {
          name: origin.value.name,
          poiId: origin.value.poiId,
          location: origin.value.center,
          adcode: origin.value.adcode,
        }
      : undefined,
    schedule: form.schedule,
    days: dayList,
    status: 'draft',
    source: 'manual',
    preferences: preferences.value ?? {},
  };
  try {
    const trip = await api.createTrip(content);
    await router.push(`/trips/${trip.id}`);
  } catch (reason) {
    showToast(messageOf(reason));
  }
}

function startPlanning(): void {
  void startPlanningAsync();
}

async function startPlanningAsync(): Promise<void> {
  if (!destination.value) {
    showToast('先选择目的地，再让 AI 规划');
    return;
  }
  if (!schedule.value) {
    showToast('先选择出行日期或天数');
    return;
  }
  await loadAppConfig();
  await loadUserProfile();
  if (appConfig.health && !appConfig.health.llm.configured) {
    openSettings();
    showToast('先在设置里配置模型，再让 AI 规划');
    return;
  }
  const planRequest: PlanRequest = {
    destination: destination.value.name,
    origin: origin.value?.name,
    schedule: schedule.value,
    preferences: preferences.value ?? userProfile.preferences ?? {},
  };
  try {
    const snapshot = await api.plan.start(planRequest);
    savePlanningTask(snapshot.taskId, planRequest);
    await router.push(`/plan/${snapshot.taskId}`);
  } catch (reason) {
    showToast(messageOf(reason));
  }
}

// ---------- 地图 ----------
const view = ref<InstanceType<typeof MapView> | null>(null);
const CATEGORIES: Array<{ id: PlaceCategoryId; label: string }> = [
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
const activeCategory = ref<PlaceCategoryId | null>(null);
const loadingPlaces = ref(false);
const pickedPlace = ref<Place | null>(null);
let markers: AMapMarker[] = [];
let amap: AMapNamespace | null = null;
let map: AMapMap | null = null;

const profileOpen = ref(false);

async function onMapReady(mapInstance: AMapMap, ns: AMapNamespace): Promise<void> {
  map = mapInstance;
  amap = ns;
  // 默认显示当前位置；定位失败就落到常住地，都没有就保持全国视野
  await loadUserProfile();
  try {
    await view.value?.locate(13);
  } catch {
    const home = userProfile.homePlace;
    if (home) {
      view.value?.flyTo([home.location.lng, home.location.lat], 13);
      showToast(`定位没成功，已显示常住地「${home.name}」`);
    }
  }
}

function clearMarkers(): void {
  if (map && markers.length > 0) map.remove(markers);
  markers = [];
}

async function pickCategory(category: PlaceCategoryId | null): Promise<void> {
  if (!map || !amap) return;
  pickedPlace.value = null;
  if (category === null) {
    activeCategory.value = null;
    clearMarkers();
    return;
  }
  if (activeCategory.value === category) {
    activeCategory.value = null;
    clearMarkers();
    return;
  }
  activeCategory.value = category;
  clearMarkers();
  loadingPlaces.value = true;
  try {
    // 选了目的地就以它为中心，否则以当前地图视野的中心
    const anchor = destination.value
      ? destination.value.center
      : (() => {
          const center = map.getCenter();
          return { lng: center.getLng(), lat: center.getLat() };
        })();
    const page = await api.searchPlaces({
      category,
      center: anchor,
      radiusMeters: 6000,
      pageSize: 15,
    });
    const color = CATEGORY_COLORS[category] ?? CATEGORY_COLORS.other;
    for (const place of page.places) {
      const marker = new amap.Marker({
        position: [place.location.lng, place.location.lat],
        anchor: 'center',
        content: `<div class="poi-marker"><span class="dot" style="background:${color}"></span><span class="name">${place.name}</span></div>`,
        zIndex: 30,
      });
      marker.on('click', () => {
        pickedPlace.value = place;
      });
      map.add(marker);
      markers.push(marker);
    }
    if (markers.length > 0) view.value?.fit(markers, 14);
    else showToast('附近没有找到这类地点，挪一挪地图再试');
  } catch (reason) {
    showToast(messageOf(reason));
  } finally {
    loadingPlaces.value = false;
  }
}

function pickFavorite(): void {
  showToast('收藏功能在后续版本提供');
}

async function locate(): Promise<void> {
  try {
    await view.value?.locate();
  } catch (reason) {
    showToast(messageOf(reason));
  }
}

const priceLabel = (place: Place) => (place.cost !== undefined ? `人均 ¥${place.cost}` : '免费');

onMounted(() => {
  void loadUserProfile();
  void loadTrips();
});
</script>

<template>
  <div class="app">
    <aside class="sidebar">
      <div class="brand">
        <span class="logo" aria-hidden="true"><AppIcon name="spark" :size="18" /></span>
        <h1><span class="ai">AI</span>行程助手</h1>
        <button class="icon-btn" type="button" title="个人信息" aria-label="个人信息" @click="profileOpen = true">
          <AppIcon name="user" :size="17" />
        </button>
        <button class="icon-btn" type="button" title="设置" aria-label="设置" @click="openSettings()">
          <AppIcon name="gear" :size="17" />
        </button>
      </div>

      <section class="plan-card">
        <button v-if="origin" class="dep-chip" type="button" ref="originChip" @click="originPopOpen = !originPopOpen">
          <span class="lbl">出发地</span><span>{{ origin.name }}</span>
          <span
            class="x"
            role="button"
            :aria-label="`移除出发地${origin.name}`"
            @click.stop="origin = null; originPopOpen = false"
          >×</span>
        </button>
        <button v-else ref="originChip" class="dep-link" type="button" @click="originPopOpen = !originPopOpen">
          <AppIcon name="plus" :size="13" /> 设置出发地
        </button>

        <div class="field-row">
          <DestinationField class="dest-slot" :destination="destination" @select="onPickDestination" />
          <button ref="dateField" class="field" type="button" aria-haspopup="dialog" :aria-expanded="datePopOpen" @click="datePopOpen = !datePopOpen">
            <span class="ic"><AppIcon name="calendar" :size="18" /></span>
            <span class="txt">
              <span class="lbl">日期/时间</span>
              <span class="ph" :class="{ filled: scheduleFilled }">{{ scheduleText }}</span>
            </span>
          </button>
        </div>

        <div class="pref-row">
          <button ref="prefToggle" class="pref-toggle" type="button" aria-haspopup="dialog" :aria-expanded="prefPopOpen" @click="prefPopOpen = !prefPopOpen">
            <span class="heart"><AppIcon name="heart" :size="16" /></span>
            <span>旅行偏好</span>
            <span class="chev"><AppIcon name="chevron" :size="13" /></span>
          </button>
          <span v-if="prefSummary" class="pref-summary">{{ prefSummary }}</span>
          <div class="plan-actions">
            <button class="btn-outline" type="button" @click="createManually()">手动创建线路</button>
            <button class="btn-ai" type="button" @click="startPlanning()">
              <AppIcon name="spark" :size="15" />AI规划旅程
            </button>
          </div>
        </div>
      </section>

      <section class="routes">
        <h2>我的线路</h2>

        <div v-if="trips.status === 'loading'" class="routes-loading">
          <div v-for="index in 2" :key="index" class="route-card">
            <div class="skeleton cover-holder"></div>
            <div class="body">
              <div class="skeleton sk-line"></div>
              <div class="skeleton sk-line short"></div>
            </div>
          </div>
        </div>

        <div v-else-if="trips.status === 'error'" class="banner bad">
          <span class="b-ic"><AppIcon name="alert" :size="16" /></span>
          <div>
            <b>线路读取失败</b>
            <p>{{ trips.error }}</p>
          </div>
          <div class="b-act"><button class="btn" type="button" @click="loadTrips()">重试</button></div>
        </div>

        <div v-else-if="trips.list.length === 0" class="routes-empty">
          <AppIcon name="route" :size="34" class="empty-icon" />
          <p class="empty-title">还没有线路</p>
          <p class="empty-hint">填好目的地和时间，手动创建，或者让 AI 规划第一条线路</p>
          <div class="empty-actions">
            <button class="btn-outline" type="button" @click="createManually()">手动创建线路</button>
            <button class="btn-ai" type="button" @click="startPlanning()"><AppIcon name="spark" :size="14" />AI规划旅程</button>
          </div>
        </div>

        <div v-else class="routes-grid">
          <article v-for="trip in trips.list" :key="trip.id" class="route-card" tabindex="0" @click="openTrip(trip.id)" @keydown.enter="openTrip(trip.id)">
            <div class="cover">
              <img v-if="trip.coverUrl" :src="trip.coverUrl" alt="" loading="lazy" />
              <div v-else class="cover-holder cover-fallback"><AppIcon name="pin" :size="26" /></div>
              <button class="card-more" type="button" aria-label="更多操作" @click.stop="menuFor = menuFor === trip.id ? null : trip.id">
                <AppIcon name="more" :size="15" />
              </button>
              <div v-if="menuFor === trip.id" class="card-menu" @click.stop>
                <button type="button" @click="openTrip(trip.id); menuFor = null">打开线路</button>
                <button type="button" @click="renaming = trip; menuFor = null">编辑名称</button>
                <button type="button" class="danger" @click="deleting = trip; menuFor = null">删除</button>
              </div>
            </div>
            <div class="body">
              <h3>{{ trip.title }}</h3>
              <p class="meta">{{ trip.dayCount }}天 · {{ trip.stopCount }}个地点 · {{ yuan(trip.budgetTotal) }}</p>
              <p class="date">{{ longDate(trip.updatedAt) }} 自动保存</p>
            </div>
          </article>
        </div>
      </section>
    </aside>

    <main class="map-wrap">
      <MapView ref="view" @ready="onMapReady">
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
          <button class="mtab" type="button" @click="pickFavorite()">
            <span class="mi"><AppIcon name="favorite" :size="15" /></span>收藏
          </button>
        </div>

        <div class="ctrl ctrl-1">
          <button type="button" title="图层" aria-label="图层" @click="view?.toggleStyle()"><AppIcon name="layers" :size="19" /></button>
          <div class="sep"></div>
          <button type="button" title="定位" aria-label="定位" @click="locate()"><AppIcon name="locate" :size="19" /></button>
        </div>
        <div class="ctrl ctrl-2">
          <button type="button" title="放大" aria-label="放大" @click="view?.zoomBy(1)"><AppIcon name="zoomIn" :size="18" /></button>
          <div class="sep"></div>
          <button type="button" title="缩小" aria-label="缩小" @click="view?.zoomBy(-1)"><AppIcon name="zoomOut" :size="18" /></button>
        </div>

        <div v-if="pickedPlace" class="place-card">
          <button class="pc-close" type="button" aria-label="关闭" @click="pickedPlace = null"><AppIcon name="close" :size="14" /></button>
          <div class="pc-body">
            <div class="pc-title">
              {{ pickedPlace.name }}
              <span v-if="pickedPlace.rating" class="pc-rating">★ {{ pickedPlace.rating.toFixed(1) }}</span>
            </div>
            <div class="pc-sub">
              <span>{{ priceLabel(pickedPlace) }}</span>
              <span v-if="pickedPlace.typeName">{{ pickedPlace.tag ?? pickedPlace.typeName.split(';').pop() }}</span>
              <span v-if="pickedPlace.openTimeToday">{{ pickedPlace.openTimeToday }}</span>
            </div>
            <div v-if="pickedPlace.address" class="pc-addr">{{ pickedPlace.address }}</div>
          </div>
          <div class="pc-actions">
            <button class="ghost" type="button" @click="pickFavorite()">收藏</button>
          </div>
        </div>
      </MapView>
    </main>
  </div>

  <DatePopover :open="datePopOpen" :anchor="dateField" :schedule="schedule" @apply="schedule = $event; datePopOpen = false" @close="datePopOpen = false" />
  <PrefPopover :open="prefPopOpen" :anchor="prefToggle" :preferences="popoverPreferences" @apply="preferences = $event; prefPopOpen = false" @close="prefPopOpen = false" />

  <Teleport to="body">
    <div v-if="originPopOpen" class="origin-scrim" @click="originPopOpen = false"></div>
    <div v-if="originPopOpen" ref="originChip" class="popover origin-pop" role="dialog" aria-label="设置出发地">
      <div class="origin-title">设置出发地</div>
      <DestinationField variant="inline" :destination="origin" placeholder="城市或地标" @select="onPickOrigin" />
      <p class="origin-hint">用于计算“如何到达”的自驾路线，可以随时改。</p>
    </div>
  </Teleport>

  <ConfirmDialog
    :open="Boolean(deleting)"
    title="删除这条线路？"
    body="删除后无法恢复。"
    confirm-text="删除"
    @confirm="confirmDelete()"
    @cancel="deleting = null"
  />
  <ConfirmDialog
    :open="Boolean(renaming)"
    title="编辑线路名称"
    :input-label="renaming?.title"
    :input-value="renaming?.title"
    confirm-text="保存"
    :danger="false"
    @confirm="confirmRename($event)"
    @cancel="renaming = null"
  />
  <ProfileModal :open="profileOpen" @close="profileOpen = false" />
</template>

<style scoped>
.app {
  display: flex;
  gap: 14px;
  height: 100vh;
  padding: 14px;
}

.sidebar {
  flex: 0 0 auto;
  width: 44%;
  min-width: 400px;
  max-width: 560px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow: auto;
  padding: 2px 2px 8px;
}

.brand {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 8px 8px 16px;
}

.brand .logo {
  width: 30px;
  height: 30px;
  border-radius: 9px;
  background: linear-gradient(135deg, #4b8dfd, #7a64f8);
  display: grid;
  place-items: center;
  color: #fff;
  box-shadow: 0 6px 14px -6px rgba(80, 100, 240, 0.7);
}

.brand h1 {
  font-size: 19px;
  font-weight: 800;
  letter-spacing: 0.3px;
  margin: 0;
}

.brand h1 .ai {
  color: var(--blue);
}

/* 个人信息按钮推到右侧，齿轮紧随其后（与设计稿一致） */
.brand .icon-btn:first-of-type {
  margin-left: auto;
}

.brand .icon-btn + .icon-btn {
  margin-left: 0;
}

.plan-card {
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 16px;
  box-shadow: var(--shadow-sm);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.dep-chip {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  align-self: flex-start;
  background: var(--blue-soft);
  color: var(--blue-d);
  border: 1px solid var(--blue-line);
  border-radius: 999px;
  padding: 6px 8px 6px 12px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.dep-chip .lbl {
  color: #8593ad;
  font-weight: 500;
  font-size: 12.5px;
}

.dep-chip .x {
  width: 18px;
  height: 18px;
  border: 0;
  border-radius: 50%;
  background: rgba(43, 110, 242, 0.1);
  color: var(--blue-d);
  cursor: pointer;
  display: grid;
  place-items: center;
  font-size: 13px;
  line-height: 1;
}

.dep-chip .x:hover {
  background: rgba(43, 110, 242, 0.2);
}

.dep-link {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  align-self: flex-start;
  border: 1px dashed var(--blue-line);
  background: #fbfcff;
  color: var(--blue-d);
  border-radius: 999px;
  padding: 6px 12px;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}

.dep-link:hover {
  background: var(--blue-soft);
}

.field-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.field {
  display: flex;
  align-items: center;
  gap: 10px;
  text-align: left;
  border: 1px solid var(--line);
  background: #fff;
  border-radius: 11px;
  padding: 9px 12px;
  cursor: pointer;
  transition: border-color 0.18s, box-shadow 0.18s;
}

.field:hover {
  border-color: var(--blue-line);
  box-shadow: 0 0 0 3px rgba(43, 110, 242, 0.06);
}

.field .ic {
  color: #8b96a8;
  flex: 0 0 auto;
  display: grid;
  place-items: center;
}

.field .txt {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.field .lbl {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--ink);
}

.field .ph {
  font-size: 12px;
  color: var(--muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

.field .ph.filled {
  color: var(--blue-d);
  font-weight: 600;
}

.pref-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 2px;
  flex-wrap: wrap;
}

.pref-toggle {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  background: none;
  border: 0;
  cursor: pointer;
  color: var(--ink);
  font-size: 13.5px;
  font-weight: 600;
  padding: 5px 4px;
  border-radius: 8px;
}

.pref-toggle:hover {
  background: #f5f7fb;
}

.pref-toggle .heart {
  color: #e5636b;
  display: grid;
  place-items: center;
}

.pref-toggle .chev {
  transition: transform 0.2s;
  color: var(--muted);
  display: grid;
  place-items: center;
}

.pref-toggle[aria-expanded='true'] .chev {
  transform: rotate(180deg);
}

.pref-summary {
  font-size: 12px;
  color: var(--blue-d);
  background: var(--blue-soft);
  border-radius: 999px;
  padding: 3px 10px;
  max-width: 160px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.plan-actions {
  display: flex;
  gap: 8px;
  margin-left: auto;
}

/* 线路列表 */
.routes {
  margin-top: 20px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.routes h2 {
  font-size: 15px;
  font-weight: 700;
  margin: 0 0 2px 6px;
}

.routes-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, 242px);
  gap: 12px;
}

.route-card {
  width: 242px;
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 14px;
  overflow: hidden;
  box-shadow: var(--shadow-sm);
  cursor: pointer;
  transition: transform 0.18s, box-shadow 0.18s;
}

.route-card:hover {
  transform: translateY(-2px);
  box-shadow: var(--shadow);
}

.cover {
  position: relative;
}

.route-card img {
  display: block;
  width: 100%;
  aspect-ratio: 16 / 9;
  object-fit: cover;
  background: #dfe7f0;
}

.cover-holder {
  width: 100%;
  aspect-ratio: 16 / 9;
}

.cover-fallback {
  display: grid;
  place-items: center;
  background: linear-gradient(135deg, #e8f0fe, #f2edfe);
  color: #8fa8d8;
}

.card-more {
  position: absolute;
  right: 8px;
  top: 8px;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.92);
  color: var(--ink2);
  display: grid;
  place-items: center;
  cursor: pointer;
  opacity: 0;
  transition: opacity 0.15s;
  box-shadow: var(--shadow-sm);
}

.route-card:hover .card-more,
.card-more:focus-visible {
  opacity: 1;
}

.card-menu {
  position: absolute;
  right: 8px;
  top: 38px;
  z-index: 5;
  min-width: 120px;
  background: #fff;
  border: 1px solid var(--line2);
  border-radius: 10px;
  box-shadow: 0 12px 30px -12px rgba(24, 39, 75, 0.4);
  padding: 5px;
}

.card-menu button {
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

.card-menu button:hover {
  background: #f4f6fa;
}

.card-menu button.danger {
  color: var(--red-d);
}

.route-card .body {
  padding: 11px 12px 13px;
}

.route-card h3 {
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.35;
  margin: 0 0 6px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.route-card .meta {
  font-size: 12px;
  color: var(--ink2);
  margin: 0 0 4px;
}

.route-card .date {
  font-size: 11.5px;
  color: var(--muted);
  margin: 0;
}

.routes-loading {
  display: grid;
  grid-template-columns: repeat(auto-fill, 242px);
  gap: 12px;
}

.sk-line {
  height: 13px;
  margin-bottom: 8px;
}

.sk-line.short {
  width: 60%;
  margin-bottom: 0;
}

.routes-empty {
  border: 1px dashed #cdd6e3;
  border-radius: 14px;
  background: #fbfcfe;
  padding: 26px 20px;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  text-align: center;
}

.empty-icon {
  color: #9db4dd;
}

.empty-title {
  margin: 4px 0 0;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--ink);
}

.empty-hint {
  margin: 0;
  font-size: 12px;
  color: var(--muted);
  max-width: 300px;
  line-height: 1.6;
}

.empty-actions {
  display: flex;
  gap: 8px;
  margin-top: 10px;
}

/* 地图浮层 */
.map-wrap {
  flex: 1 1 auto;
  position: relative;
  min-width: 0;
  border-radius: var(--radius);
  overflow: hidden;
  border: 1px solid var(--line);
  box-shadow: var(--shadow-sm);
  background: #f2f7fc;
}

.map-tabs {
  position: absolute;
  left: 14px;
  top: 14px;
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  max-width: calc(100% - 28px);
  z-index: 3;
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

.ctrl {
  position: absolute;
  right: 16px;
  background: rgba(255, 255, 255, 0.97);
  border: 1px solid var(--line);
  border-radius: 12px;
  box-shadow: var(--shadow-sm);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  z-index: 3;
}

.ctrl-1 {
  bottom: 98px;
}

.ctrl-2 {
  bottom: 26px;
}

.ctrl button {
  width: 38px;
  height: 38px;
  display: grid;
  place-items: center;
  background: transparent;
  border: 0;
  cursor: pointer;
  color: #54606f;
  transition: background 0.15s;
}

.ctrl button:hover {
  background: #f2f5f9;
}

.ctrl .sep {
  height: 1px;
  background: var(--line-soft);
}

.place-card {
  position: absolute;
  left: 14px;
  bottom: 40px;
  width: 262px;
  background: #fff;
  border: 1px solid var(--line2);
  border-radius: 12px;
  box-shadow: 0 14px 34px -12px rgba(24, 39, 75, 0.35);
  z-index: 6;
  padding: 12px 12px 10px;
}

.pc-close {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 22px;
  height: 22px;
  border: 0;
  background: transparent;
  color: #aab3c0;
  cursor: pointer;
  display: grid;
  place-items: center;
  border-radius: 6px;
}

.pc-close:hover {
  background: #f4f6fa;
  color: var(--ink2);
}

.pc-title {
  font-size: 14px;
  font-weight: 800;
  display: flex;
  align-items: center;
  gap: 6px;
  padding-right: 22px;
}

.pc-rating {
  font-size: 11.5px;
  font-weight: 700;
  color: #f5a623;
}

.pc-sub {
  font-size: 11.5px;
  color: var(--ink2);
  margin-top: 3px;
}

.pc-sub span + span::before {
  content: '·';
  margin: 0 5px;
  color: #c3ccd8;
}

.pc-addr {
  font-size: 11.5px;
  color: var(--muted);
  margin-top: 4px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.pc-actions {
  display: flex;
  gap: 8px;
  padding-top: 9px;
}

.pc-actions button {
  flex: 0 0 auto;
  border: 1px solid var(--blue);
  background: #fff;
  color: var(--blue-d);
  border-radius: 8px;
  font-size: 12px;
  font-weight: 600;
  padding: 6px 14px;
  cursor: pointer;
}

.pc-actions button:hover {
  background: var(--blue-soft);
}

/* 出发地弹层 */
.origin-scrim {
  position: fixed;
  inset: 0;
  z-index: 54;
}

.origin-pop {
  z-index: 55;
  width: 300px;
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

@media (max-width: 900px) {
  .app {
    flex-direction: column;
    height: auto;
    min-height: 100vh;
  }

  .sidebar {
    width: auto;
    max-width: none;
    min-width: 0;
    overflow: visible;
  }

  .map-wrap {
    min-height: 440px;
  }

  .field-row {
    grid-template-columns: 1fr;
  }
}
</style>
