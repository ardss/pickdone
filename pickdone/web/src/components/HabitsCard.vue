<script setup>
import { computed } from 'vue'

const props = defineProps({
  habits: { type: Array, required: true },
  todayKey: { type: String, required: true },
  t: { type: Object, required: true }
})

const emit = defineEmits(['toggle'])

const checkedCount = computed(() =>
  props.habits.filter(h => Boolean(h?.records?.[props.todayKey])).length
)

function isChecked(habit) {
  return Boolean(habit?.records?.[props.todayKey])
}
</script>

<template>
  <section class="pd-card habits-card" :aria-label="t.habitsTitle">
    <div class="habits-card-head">
      <strong>{{ t.habitsTitle }}</strong>
      <span class="habits-card-meta">{{ checkedCount }} / {{ habits.length }} {{ t.habitsDoneSummary }}</span>
    </div>
    <ul class="habits-list">
      <li
        v-for="habit in habits"
        :key="habit.id"
        class="habit-row"
        :class="{ 'is-checked': isChecked(habit) }"
      >
        <button
          type="button"
          class="habit-toggle"
          :aria-pressed="isChecked(habit)"
          :aria-label="(isChecked(habit) ? t.habitsChecked : t.habitsCheckIn) + ' ' + habit.name"
          @click="emit('toggle', habit)"
        >
          <span
            class="habit-check"
            :style="isChecked(habit) ? { background: habit.color || 'var(--pd-brand)', borderColor: habit.color || 'var(--pd-brand)' } : { borderColor: habit.color || 'var(--pd-brand)' }"
          >{{ isChecked(habit) ? '✓' : '' }}</span>
          <span class="habit-name">{{ habit.name }}</span>
          <span class="habit-status">{{ isChecked(habit) ? t.habitsChecked : t.habitsCheckIn }}</span>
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
