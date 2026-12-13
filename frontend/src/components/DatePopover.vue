<script setup lang="ts">
// 日期/时间弹层：固定日期（双月日历、选区间）或灵活时间（天数、月份）。
import { nextTick, ref, watch } from 'vue';
import type { Schedule } from '@trip/contract';
import { formatDate, sameDay, toDate } from '@/lib/format';
import { placePopover } from '@/lib/popover';
import AppIcon from './AppIcon.vue';

const props = defineProps<{
  open: boolean;
  /** 定位用的锚点元素。 */
  anchor: HTMLElement | null;
  schedule: Schedule | null;
}>();

const emit = defineEmits<{ apply: [schedule: Schedule]; close: [] }>();

const pop = ref<HTMLElement | null>(null);
const tab = ref<'date' | 'flex'>('date');
const base = ref(new Date());
const selStart = ref<Date | null>(null);
const selEnd = ref<Date | null>(null);
const flexDays = ref<number | null>(null);
const flexMonths = ref<number[]>([]);
const MONTH_ORDER = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    tab.value = 'date';
    const schedule = props.schedule;
    if (schedule?.mode === 'fixed') {
      selStart.value = toDate(schedule.startDate);
      selEnd.value = toDate(schedule.endDate);
      base.value = new Date(selStart.value.getFullYear(), selStart.value.getMonth(), 1);
    } else {
      selStart.value = null;
      selEnd.value = null;
      base.value = new Date();
    }
    flexDays.value = schedule?.mode === 'flexible' ? schedule.days : null;
    flexMonths.value = schedule?.mode === 'flexible' ? [...(schedule.months ?? [])] : [];
    void nextTick(() => {
      if (pop.value && props.anchor) placePopover(pop.value, props.anchor);
    });
  },
);

interface MonthGrid {
  year: number;
  month: number;
  head: string;
  days: Array<{ day: number; date: Date; cls: string; disabled: boolean }>;
}

function buildMonth(year: number, month: number): MonthGrid {
  // month 允许越界（12 表示次年 1 月），交给 Date 构造器归一化
  const first = new Date(year, month, 1);
  const yearShown = first.getFullYear();
  const monthShown = first.getMonth();
  const dim = new Date(yearShown, monthShown + 1, 0).getDate();
  const prevDim = new Date(yearShown, monthShown, 0).getDate();
  const startCol = first.getDay();
  const days: MonthGrid['days'] = [];
  for (let index = startCol - 1; index >= 0; index -= 1) {
    days.push({ day: prevDim - index, date: first, cls: 'out', disabled: true });
  }
  for (let day = 1; day <= dim; day += 1) {
    const date = new Date(yearShown, monthShown, day);
    const classes = ['day-cell'];
    if (date.getDay() === 0 || date.getDay() === 6) classes.push('weekend');
    if ((selStart.value && sameDay(date, selStart.value)) || (selEnd.value && sameDay(date, selEnd.value))) classes.push('sel');
    else if (selStart.value && selEnd.value && date > selStart.value && date < selEnd.value) classes.push('in-range');
    days.push({ day, date, cls: classes.join(' '), disabled: false });
  }
  const trail = (7 - ((startCol + dim) % 7)) % 7;
  for (let index = 1; index <= trail; index += 1) {
    days.push({ day: index, date: first, cls: 'out', disabled: true });
  }
  return { year: yearShown, month: monthShown, head: `${yearShown}年${monthShown + 1}月`, days };
}

function shiftBase(delta: number): void {
  base.value = new Date(base.value.getFullYear(), base.value.getMonth() + delta, 1);
}

function pick(date: Date): void {
  if (!selStart.value || (selStart.value && selEnd.value)) {
    selStart.value = date;
    selEnd.value = null;
  } else if (date >= selStart.value) {
    selEnd.value = date;
  } else {
    selStart.value = date;
  }
}

function toggleDay(value: number): void {
  flexDays.value = flexDays.value === value ? null : value;
}

function stepDays(delta: number): void {
  const next = Math.min(30, Math.max(1, (flexDays.value ?? 0) + delta));
  flexDays.value = next;
}

function toggleMonth(value: number): void {
  const index = flexMonths.value.indexOf(value);
  if (index >= 0) flexMonths.value.splice(index, 1);
  else flexMonths.value.push(value);
}

const short = (date: Date | null) => (date ? `${date.getMonth() + 1}月${date.getDate()}日` : '请选择');

const footText = () => {
  if (tab.value === 'date') return `${short(selStart.value)} - ${short(selEnd.value)}`;
  const parts: string[] = [];
  if (flexDays.value) parts.push(`${flexDays.value}天`);
  if (flexMonths.value.length > 0) parts.push([...flexMonths.value].sort((a, b) => a - b).join('、') + '月');
  return parts.length > 0 ? parts.join(' · ') : '请选择';
};

const canConfirm = () =>
  tab.value === 'date' ? Boolean(selStart.value) : Boolean(flexDays.value || flexMonths.value.length > 0);

function confirm(): void {
  if (!canConfirm()) return;
  if (tab.value === 'date' && selStart.value) {
    const end = selEnd.value ?? selStart.value;
    emit('apply', { mode: 'fixed', startDate: formatDate(selStart.value), endDate: formatDate(end) });
  } else if (flexDays.value || flexMonths.value.length > 0) {
    emit('apply', {
      mode: 'flexible',
      days: flexDays.value ?? 1,
      ...(flexMonths.value.length > 0 ? { months: [...flexMonths.value].sort((a, b) => a - b) } : {}),
    });
  }
  emit('close');
}
</script>

<template>
  <Teleport to="body">
    <div v-if="props.open" class="date-scrim" @click="emit('close')"></div>
    <div v-if="props.open" ref="pop" class="popover date-pop" role="dialog" aria-label="选择日期或灵活时间" @keydown.esc="emit('close')">
      <div class="tabs-wrap">
        <div class="tabs">
          <button class="tab" :class="{ active: tab === 'date' }" type="button" @click="tab = 'date'">日期</button>
          <button class="tab" :class="{ active: tab === 'flex' }" type="button" @click="tab = 'flex'">灵活时间</button>
        </div>
      </div>

      <div v-if="tab === 'date'" class="date-view">
        <div class="calnav">
          <button class="navbtn" type="button" aria-label="上一月" @click="shiftBase(-1)"><AppIcon name="back" :size="15" /></button>
          <div class="cal-months">
            <div v-for="grid in [buildMonth(base.getFullYear(), base.getMonth()), buildMonth(base.getFullYear(), base.getMonth() + 1)]" :key="grid.head" class="month">
              <div class="mhead">{{ grid.head }}</div>
              <div class="weekdays">
                <span v-for="name in WEEK" :key="name" class="wk">{{ name }}</span>
              </div>
              <div class="days">
                <button
                  v-for="(cell, index) in grid.days"
                  :key="index"
                  class="day-cell"
                  :class="cell.cls"
                  type="button"
                  :disabled="cell.disabled"
                  @click="pick(cell.date)"
                >
                  {{ cell.day }}
                </button>
              </div>
            </div>
          </div>
          <button class="navbtn" type="button" aria-label="下一月" @click="shiftBase(1)"><AppIcon name="chevron" :size="15" /></button>
        </div>
      </div>

      <div v-else class="flex-view">
        <div class="flexsec">
          <div class="h">
            天数
            <span class="counter">
              <button class="minus" type="button" aria-label="减少天数" :disabled="!flexDays" @click="stepDays(-1)"><AppIcon name="minus" :size="13" /></button>
              <input class="cval" type="text" :value="flexDays ? `${flexDays}天` : '任意天数'" readonly aria-label="天数" />
              <button class="plus" type="button" aria-label="增加天数" @click="stepDays(1)"><AppIcon name="plus" :size="13" /></button>
            </span>
          </div>
          <div class="chips">
            <button v-for="value in 7" :key="value" class="chip" :class="{ sel: flexDays === value }" type="button" @click="toggleDay(value)">{{ value }}天</button>
          </div>
        </div>
        <div class="flexsec">
          <div class="h">月份</div>
          <div class="chips">
            <button v-for="value in MONTH_ORDER" :key="value" class="chip" :class="{ sel: flexMonths.includes(value) }" type="button" @click="toggleMonth(value)">{{ value }}月</button>
          </div>
        </div>
      </div>

      <div class="pop-foot">
        <span class="sel-text">{{ footText() }}</span>
        <button class="btn-confirm" type="button" :disabled="!canConfirm()" @click="confirm()">确定</button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.date-scrim {
  position: fixed;
  inset: 0;
  z-index: 44;
}

.date-pop {
  z-index: 50;
  width: 604px;
  max-width: calc(100vw - 24px);
  padding: 14px 18px 16px;
}

.tabs-wrap {
  display: flex;
  justify-content: center;
}

.date-view {
  margin-top: 10px;
}

.calnav {
  display: flex;
  align-items: center;
  gap: 6px;
}

.navbtn {
  width: 30px;
  height: 30px;
  flex: 0 0 auto;
  border: 0;
  background: transparent;
  border-radius: 8px;
  cursor: pointer;
  color: var(--ink2);
  display: grid;
  place-items: center;
}

.navbtn:hover {
  background: #f2f5f9;
}

.cal-months {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 26px;
  flex: 1 1 auto;
  min-width: 0;
}

.mhead {
  text-align: center;
  font-size: 13.5px;
  font-weight: 700;
  margin-bottom: 8px;
}

.weekdays {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  text-align: center;
  font-size: 11.5px;
  color: var(--muted);
  margin-bottom: 3px;
}

.weekdays .wk:first-child,
.weekdays .wk:last-child {
  color: var(--blue);
}

.days {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 2px;
}

.day-cell {
  aspect-ratio: 1 / 1;
  display: grid;
  place-items: center;
  border-radius: 8px;
  font-size: 13px;
  color: var(--ink);
  border: 0;
  background: transparent;
  cursor: pointer;
  transition: background 0.12s;
}

.day-cell.weekend {
  color: var(--blue);
}

.day-cell.out {
  color: #c7ced9;
  cursor: default;
}

.day-cell:hover:not(.out):not(.sel) {
  background: #eef3ff;
}

.day-cell.sel {
  background: var(--blue);
  color: #fff;
  font-weight: 600;
}

.day-cell.in-range {
  background: #e6efff;
  border-radius: 0;
}

.flex-view {
  margin-top: 14px;
}

.flexsec {
  margin-top: 6px;
}

.flexsec + .flexsec {
  margin-top: 18px;
}

.flexsec .h {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--ink);
}

.counter {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.counter button {
  width: 26px;
  height: 26px;
  border-radius: 50%;
  border: 0;
  display: grid;
  place-items: center;
  cursor: pointer;
}

.counter .minus {
  background: #eef3ff;
  color: var(--blue);
}

.counter .minus:disabled {
  background: #f0f2f6;
  color: #b3bbc8;
}

.counter .plus {
  background: var(--blue);
  color: #fff;
  box-shadow: 0 4px 10px -4px rgba(43, 110, 242, 0.7);
}

.cval {
  width: 92px;
  text-align: center;
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 5px 8px;
  font-size: 12.5px;
  color: var(--muted);
  background: #fff;
}

.chips {
  margin-top: 10px;
}

.sel-text {
  font-size: 13px;
  color: var(--ink2);
}
</style>
