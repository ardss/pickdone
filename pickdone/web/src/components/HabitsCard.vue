<script setup>
import { computed } from 'vue'

const props = defineProps({
  habits: { type: Array, required: true },
  todayKey: { type: String, required: true },
  t: { type: Object, required: true }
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
  <section class="pd-card habits-card" :aria-label="t.habitsTitle">
    <div class="habits-card-head">
      <strong>{{ t.habitsTitle }}</strong>
      <span v-if="habits.length" class="habits-card-meta">{{ checkedCount }} / {{ dueHabits.length }} {{ t.habitsDoneSummary }}</span>
    </div>
    <p v-if="!habits.length" class="habits-empty tip-line">{{ t.habitsEmpty }}</p>
    <ul v-else class="habits-list">
      <li
        v-for="habit in habits"
        :key="habit.id"
        class="habit-row"
        :class="{ 'is-checked': isChecked(habit), 'is-not-due': !isDue(habit) }"
      >
        <button
          type="button"
          class="habit-toggle"
          :aria-pressed="isChecked(habit)"
          :aria-label="((isChecked(habit) ? t.habitsChecked : (isDue(habit) ? t.habitsCheckIn : t.habitsNotDue)) + ' ' + habit.name)"
          @click="emit('toggle', habit)"
        >
          <span
            class="habit-check"
            :style="chipStyle(habit)"
          >{{ isChecked(habit) ? '✓' : '' }}</span>
          <span class="habit-name">{{ habit.name }}</span>
          <span class="habit-status">{{ isChecked(habit) ? t.habitsChecked : (isDue(habit) ? t.habitsCheckIn : t.habitsNotDue) }}</span>
        </button>
      </li>
    </ul>
  </section>
</template>

<style scoped>
.habits-card {
  margin: 16px 0 20px;
  padding: 14px 16px;
}
.habits-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 10px;
}
.habits-card-head strong {
  font-size: 14px;
  font-weight: 600;
  color: var(--pd-ink);
}
.habits-card-meta {
  font-size: 12px;
  color: var(--pd-ink-2);
}
.habits-empty {
  margin: 0;
  font-size: 12.5px;
  color: var(--pd-ink-2);
}
.habits-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 8px;
}
.habit-row {
  margin: 0;
}
.habit-row.is-not-due .habit-toggle {
  opacity: 0.55;
}
.habit-toggle {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border-radius: 10px;
  border: 1px solid var(--pd-line, var(--pd-border));
  background: var(--pd-surface, transparent);
  color: var(--pd-ink);
  text-align: left;
  transition: border-color 0.15s ease, background 0.15s ease;
}
.habit-toggle:hover {
  border-color: var(--pd-brand);
}
.habit-row.is-checked .habit-toggle {
  background: var(--pd-brand-soft, rgba(15, 157, 143, 0.08));
}
.habit-check {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 2px solid var(--pd-brand);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 700;
  color: #fff;
  flex-shrink: 0;
}
.habit-name {
  flex: 1;
  font-size: 13.5px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.habit-status {
  font-size: 11.5px;
  color: var(--pd-ink-2);
  flex-shrink: 0;
}
.habit-row.is-checked .habit-status {
  color: var(--pd-brand);
  font-weight: 600;
}
</style>
