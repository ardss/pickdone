<script setup>
import { computed } from 'vue'
import { PdStatusChip } from '../../../shared/ui/index.js'

const props = defineProps({
  habits: { type: Array, required: true },
  todayKey: { type: String, required: true },
  copy: { type: Object, required: true }
})

const emit = defineEmits(['toggle'])

/** Frequency due check matching the desktop renderer (store/habits.js isDueOn):
 *  daily | weekdays (Monday-based indexes, 0=Mon) | interval (every N days from createdAt). */
function isDueOn (habit, dateKey) {
  const f = (habit && habit.frequency) || { type: 'daily' }
  if (!f.type || f.type === 'daily') return true
  const d = new Date(dateKey + 'T12:00:00')
  const mon0 = (d.getDay() + 6) % 7
  if (f.type === 'weekdays') return (f.weekdays || []).includes(mon0)
  if (f.type === 'interval') {
    const created = new Date(habit.createdAt || Date.now())
    created.setHours(12, 0, 0, 0)
    const diff = Math.round((d.getTime() - created.getTime()) / 86400000)
    return diff >= 0 && diff % (f.intervalN || 1) === 0
  }
  return true
}

const dueHabits = computed(() => props.habits.filter(h => isDueOn(h, props.todayKey)))

// The "x / y checked in" summary counts DUE habits only — an off-day habit must not
// inflate either side of the counter.
const checkedCount = computed(() =>
  dueHabits.value.filter(h => Boolean(h?.records?.[props.todayKey])).length
)

function isChecked (habit) {
  return Boolean(habit?.records?.[props.todayKey])
}
function isDue (habit) {
  return isDueOn(habit, props.todayKey)
}

function habitColor (habit) {
  return habit.color || 'var(--pd-brand)'
}

/** Contrasting check-icon color: dark glyph on light habit colors, white on dark ones
 *  (a white check on a pale yellow dot used to be invisible). */
function checkIconColor (color) {
  const m = /^#([0-9a-f]{6})$/i.exec(String(color || ''))
  if (!m) return '#fff'
  const n = parseInt(m[1], 16)
  const r = (n >> 16) & 255
  const g = (n >> 8) & 255
  const b = n & 255
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b
  return luminance > 186 ? '#1a1d21' : '#fff'
}

// One style object per state: borderColor always follows the habit color; a checked chip
// additionally fills with the color (no duplicate borderColor branch).
function chipStyle (habit) {
  const color = habitColor(habit)
  const style = { borderColor: color }
  if (isChecked(habit)) {
    style.background = color
    style.color = checkIconColor(color)
  }
  return style
}
</script>

<template>
  <section class="habits-section" :aria-label="copy.habitsTitle">
    <div class="zone-heading">
      <h2>{{ copy.habitsTitle }}</h2>
      <PdStatusChip v-if="habits.length">{{ checkedCount }} / {{ dueHabits.length }}</PdStatusChip>
    </div>
    <p v-if="!habits.length" class="habits-empty">{{ copy.habitsEmpty }}</p>
    <div v-else class="habits-grid">
      <button
        v-for="habit in habits"
        :key="habit.id"
        type="button"
        class="habit-chip"
        :class="{ 'is-checked': isChecked(habit), 'is-not-due': !isDue(habit) }"
        :aria-pressed="isChecked(habit)"
        :aria-label="((isChecked(habit) ? copy.habitsChecked : (isDue(habit) ? copy.habitsCheckIn : copy.habitsNotDue)) + ' ' + habit.name)"
        @click="emit('toggle', habit)"
      >
        <span
          class="habit-dot"
          :style="chipStyle(habit)"
        >{{ isChecked(habit) ? '✓' : '' }}</span>
        <span class="habit-label">{{ habit.name }}</span>
        <span class="habit-badge">{{ isChecked(habit) ? copy.habitsChecked : (isDue(habit) ? copy.habitsCheckIn : copy.habitsNotDue) }}</span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.habits-section {
  margin: 12px 0 6px;
}
.habits-empty {
  margin: 0;
  font-size: 13px;
  color: var(--pd-ink-2);
}
.habits-grid {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.habit-chip {
  width: 100%;
  min-height: 46px;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-radius: 12px;
  border: 1px solid var(--pd-border, var(--pd-line));
  background: var(--pd-surface, transparent);
  color: var(--pd-ink);
  text-align: left;
}
.habit-chip.is-checked {
  background: var(--pd-brand-soft, rgba(15, 157, 143, 0.1));
  border-color: var(--pd-brand);
}
.habit-chip.is-not-due {
  opacity: 0.55;
}
.habit-dot {
  width: 22px;
  height: 22px;
  border-radius: 50%;
  border: 2px solid var(--pd-brand);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  font-weight: 700;
  color: #fff;
  flex-shrink: 0;
}
.habit-label {
  flex: 1;
  font-size: 15px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.habit-badge {
  font-size: 12px;
  color: var(--pd-ink-2);
  flex-shrink: 0;
}
.habit-chip.is-checked .habit-badge {
  color: var(--pd-brand);
  font-weight: 600;
}
</style>
