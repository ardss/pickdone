<script setup>
import { computed } from 'vue'
import { PdStatusChip } from '../../../shared/ui/index.js'

const props = defineProps({
  habits: { type: Array, required: true },
  todayKey: { type: String, required: true },
  copy: { type: Object, required: true }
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
  <section class="habits-section" :aria-label="copy.habitsTitle">
    <div class="zone-heading">
      <h2>{{ copy.habitsTitle }}</h2>
      <PdStatusChip>{{ checkedCount }} / {{ habits.length }}</PdStatusChip>
    </div>
    <div class="habits-grid">
      <button
        v-for="habit in habits"
        :key="habit.id"
        type="button"
        class="habit-chip"
        :class="{ 'is-checked': isChecked(habit) }"
        :aria-pressed="isChecked(habit)"
        :aria-label="(isChecked(habit) ? copy.habitsChecked : copy.habitsCheckIn) + ' ' + habit.name"
        @click="emit('toggle', habit)"
      >
        <span
          class="habit-dot"
          :style="isChecked(habit) ? { background: habit.color || 'var(--pd-brand)', borderColor: habit.color || 'var(--pd-brand)' } : { borderColor: habit.color || 'var(--pd-brand)' }"
        >{{ isChecked(habit) ? '✓' : '' }}</span>
        <span class="habit-label">{{ habit.name }}</span>
        <span class="habit-badge">{{ isChecked(habit) ? copy.habitsChecked : copy.habitsCheckIn }}</span>
      </button>
    </div>
  </section>
</template>

<style scoped>
.habits-section {
  margin: 12px 0 6px;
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
