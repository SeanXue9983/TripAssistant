<script setup lang="ts">
// 站点详情弹层：点时间线卡片或地图标记时从右侧滑出，展示开放时间、照片、地址和介绍。
import { computed, ref, watch } from 'vue';
import type { Place, Stop } from '@trip/contract';
import { api, messageOf } from '@/lib/api';
import AppIcon from './AppIcon.vue';

const props = defineProps<{
  stop: Stop;
  /** 高德地点详情（按 poiId 懒加载，可能还没回来）。 */
  place?: Place;
  placeLoading: boolean;
  /** 生成介绍时提示模型用的城市。 */
  city?: string;
}>();

const emit = defineEmits<{ close: [] }>();

const kindLabel = computed(() => ({ sight: '景点', meal: '美食', lodging: '酒店', shopping: '购物', transport: '交通' })[props.stop.kind]);

const rating = computed(() => props.place?.rating ?? props.stop.rating);
const cost = computed(() => props.stop.cost ?? props.place?.cost);
const address = computed(() => props.stop.address ?? props.place?.address);
const photos = computed(() => (props.place?.photoUrls ?? []).slice(0, 3));
const openTimes = computed(() => {
  const lines: string[] = [];
  if (props.place?.openTimeToday) lines.push(`今日 ${props.place.openTimeToday}`);
  if (props.place?.openTimeWeek && props.place.openTimeWeek !== props.place?.openTimeToday) lines.push(props.place.openTimeWeek);
  return lines;
});

// 介绍只给景点出（模型按地名写一段）；换一个站点就重新取
const intro = ref('');
const introState = ref<'idle' | 'loading' | 'ok' | 'error'>(props.stop.kind === 'sight' ? 'loading' : 'idle');
const introError = ref('');

async function loadIntro(): Promise<void> {
  if (props.stop.kind !== 'sight') return;
  if (!props.stop.poiId) {
    introState.value = 'idle';
    return;
  }
  introState.value = 'loading';
  introError.value = '';
  try {
    intro.value = await api.poiIntro(props.stop.poiId, props.stop.name, props.city);
    introState.value = 'ok';
  } catch (reason) {
    introState.value = 'error';
    introError.value = messageOf(reason);
  }
}

watch(
  () => props.stop.id,
  () => {
    intro.value = '';
    void loadIntro();
  },
  { immediate: true },
);

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') emit('close');
}
watch(
  () => props.stop.id,
  (_, __, onCleanup) => {
    window.addEventListener('keydown', onKeydown);
    onCleanup(() => window.removeEventListener('keydown', onKeydown));
  },
  { immediate: true },
);

const amapLink = computed(() => (props.stop.poiId ? `https://www.amap.com/detail/${props.stop.poiId}` : undefined));
</script>

<template>
  <aside class="poi-panel" role="dialog" :aria-label="`${stop.name} 详情`">
    <header class="pp-head">
      <div class="pp-title-wrap">
        <h2 class="pp-title">{{ stop.name }}</h2>
        <span class="pp-kind">{{ kindLabel }}</span>
      </div>
      <button class="pp-close" type="button" aria-label="关闭" @click="emit('close')">
        <AppIcon name="close" :size="16" />
      </button>
    </header>

    <div class="pp-body">
      <div v-if="rating || cost !== undefined" class="pp-chips">
        <span v-if="rating" class="pp-chip on"><AppIcon name="star" :size="13" />{{ rating.toFixed(1) }}</span>
        <span v-if="cost !== undefined" class="pp-chip">{{ cost === 0 ? '免费' : `¥${cost === Math.floor(cost) ? cost : cost.toFixed(1)}${stop.kind === 'lodging' ? ' 起' : ''}` }}</span>
        <span v-if="place?.tag" class="pp-chip">{{ place.tag }}</span>
      </div>

      <div v-if="photos.length > 0" class="pp-photos">
        <img v-for="photo in photos" :key="photo" :src="photo" :alt="stop.name" loading="lazy" referrerpolicy="no-referrer" />
      </div>

      <div class="pp-meta">
        <div v-if="openTimes.length > 0" class="pp-row">
          <span class="pp-ic"><AppIcon name="clock" :size="14" /></span>
          <span class="pp-txt">
            <span v-for="line in openTimes" :key="line" class="pp-line">{{ line }}</span>
          </span>
        </div>
        <div v-else-if="placeLoading" class="pp-row dim"><span class="pp-ic"><AppIcon name="clock" :size="14" /></span><span class="pp-txt">正在读开放时间…</span></div>
        <div v-if="stop.minutes !== undefined" class="pp-row">
          <span class="pp-ic"><AppIcon name="walk" :size="14" /></span>
          <span class="pp-txt">建议停留 {{ stop.minutes >= 60 && stop.minutes % 60 === 0 ? `${stop.minutes / 60} 小时` : `${stop.minutes} 分钟` }}</span>
        </div>
        <div v-if="address" class="pp-row">
          <span class="pp-ic"><AppIcon name="pin" :size="14" /></span>
          <span class="pp-txt">{{ address }}</span>
        </div>
        <div v-if="place?.tel" class="pp-row">
          <span class="pp-ic"><AppIcon name="info" :size="14" /></span>
          <span class="pp-txt">{{ place.tel }}</span>
        </div>
      </div>

      <section v-if="stop.kind === 'sight'" class="pp-intro">
        <h3 class="pp-h">景点介绍 <span class="pp-ai"><AppIcon name="spark" :size="12" />AI 生成</span></h3>
        <p v-if="introState === 'loading'" class="pp-intro-text dim">正在生成介绍…</p>
        <template v-else-if="introState === 'ok'">
          <p class="pp-intro-text">{{ intro }}</p>
        </template>
        <div v-else-if="introState === 'error'" class="pp-intro-text dim">
          {{ introError }}
          <button class="pp-retry" type="button" @click="loadIntro()">重试</button>
        </div>
      </section>

      <section v-if="stop.note || stop.bookingNote" class="pp-notes">
        <p v-if="stop.note" class="pp-note">{{ stop.note }}</p>
        <p v-if="stop.bookingNote" class="pp-booking"><AppIcon name="alert" :size="13" />{{ stop.bookingNote }}</p>
      </section>
    </div>

    <footer v-if="amapLink" class="pp-foot">
      <a class="pp-link" :href="amapLink" target="_blank" rel="noopener noreferrer">在高德地图查看<AppIcon name="chevron" :size="13" /></a>
    </footer>
  </aside>
</template>

<style scoped>
.poi-panel {
  position: fixed;
  top: 64px;
  right: 16px;
  bottom: 16px;
  width: min(380px, calc(100vw - 32px));
  background: #fff;
  border: 1px solid var(--line2);
  border-radius: 14px;
  box-shadow: 0 18px 48px -18px rgba(24, 39, 75, 0.35);
  display: flex;
  flex-direction: column;
  z-index: 70;
  overflow: hidden;
}

.pp-head {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 14px 16px 10px;
  border-bottom: 1px solid var(--line2);
}

.pp-title-wrap {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.pp-title {
  margin: 0;
  font-size: 16px;
  font-weight: 800;
  color: var(--ink);
}

.pp-kind {
  font-size: 11px;
  font-weight: 600;
  color: var(--blue-d);
  background: var(--blue-soft);
  border-radius: 5px;
  padding: 1px 6px;
}

.pp-close {
  border: 0;
  background: transparent;
  color: #9aa4b2;
  cursor: pointer;
  padding: 4px;
  border-radius: 6px;
  display: grid;
  place-items: center;
}

.pp-close:hover {
  background: #f4f6fa;
  color: var(--ink2);
}

.pp-body {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 12px 16px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.pp-chips {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.pp-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--ink2);
  background: #f4f6fa;
  border-radius: 6px;
  padding: 3px 8px;
}

.pp-chip.on {
  color: #b45309;
  background: #fef3c7;
}

.pp-photos {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
}

.pp-photos img {
  width: 100%;
  aspect-ratio: 4 / 3;
  object-fit: cover;
  border-radius: 8px;
  background: #eef1f6;
}

.pp-meta {
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.pp-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 12.5px;
  color: var(--ink2);
  line-height: 1.55;
}

.pp-row .pp-ic {
  color: #9aa4b2;
  margin-top: 2px;
}

.pp-txt {
  min-width: 0;
}

.pp-line {
  display: block;
}

.pp-h {
  margin: 0 0 6px;
  font-size: 12.5px;
  font-weight: 800;
  color: var(--ink);
  display: flex;
  align-items: center;
  gap: 6px;
}

.pp-ai {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
  font-weight: 600;
  color: var(--blue-d);
  background: var(--blue-soft);
  border-radius: 5px;
  padding: 1px 6px;
}

.pp-intro-text {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.7;
  color: #4a5568;
}

.pp-retry {
  border: 0;
  background: none;
  color: var(--blue-d);
  font-weight: 700;
  cursor: pointer;
  padding: 0;
  font-size: 12.5px;
}

.pp-notes {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.pp-note {
  margin: 0;
  font-size: 12px;
  color: #6b7482;
  line-height: 1.6;
}

.pp-booking {
  display: flex;
  align-items: center;
  gap: 5px;
  margin: 0;
  font-size: 12px;
  color: var(--amber);
}

.dim {
  color: #9aa4b2;
}

.pp-foot {
  padding: 10px 16px;
  border-top: 1px solid var(--line2);
}

.pp-link {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-size: 12.5px;
  font-weight: 700;
  color: var(--blue-d);
  text-decoration: none;
}

.pp-link:hover {
  text-decoration: underline;
}
</style>
