<template>

  <div class="view-page tagall-page">
    <div class="page__header">
      <div class="title">
        <div class="title__prepend">
          <div class="title__text">{{ $t('statsC.TagAll.title') }}</div>
        </div>
      </div>
    </div>
    <empty-state v-if="!tags.length"><template #text>{{ $t('statsC.TagAll.emptyHint') }}</template></empty-state>
    <div v-else class="tagall-grid">
      <span v-for="t in tags" :key="t.name" class="ep-tag-chip tagall-chip" role="link" tabindex="0"
            @click="goTag(t.name)" @keydown="onTagKey(t.name, $event)">
        #{{ t.name }} <em class="tagall-count">{{ t.count }}</em>
      </span>
    </div>
  </div>
</template>

<script lang="ts">
/**
 * All tags overview —— entry page for the sidebar's "all tags" item
 * Tags are virtually derived from #xxx in task text; this page aggregates all tags + occurrence counts; clicking opens that tag's TagView
 */
import { countTags } from '../utils/search.js'
import { roleButtonActivate } from '../utils/roleButtonKey.js'
import EmptyState from '../components/EmptyState.vue'

export default {
  name: 'TagAllView',
  components: { EmptyState },
  computed: {
    tags () {
      // [W62] consume the memoized single-source countTags (the same core the todo/tagCounts
      // getter wraps) instead of re-implementing the aggregation here: TAG_RE extraction, the
      // count-0 backfill of user-created tags and the count-desc sort come from one place now.
      return countTags(this.$store.getters['todo/activeList'], this.$store.state.ui.userTags)
    }
  },
  methods: {
    goTag (name) { this.$router.push({ name: 'todo-list-tag', params: { id: name } }).catch(() => {}) },
    /* [A9] chip keyboard activation routes through the shared roleButtonActivate helper, like the sibling role-bearing chips */
    onTagKey (name, e) { roleButtonActivate(() => this.goTag(name)).call(this, e) }
  },

}
</script>
<style>/* ---- 所有标签总览页（侧边栏「所有标签」入口，2026-08-28） ---- */
.tagall-grid { display: flex; flex-wrap: wrap; gap: var(--space-2); padding-top: 6px; }
.tagall-chip { cursor: pointer; font-size: var(--fs-md); padding: var(--space-1) 12px; border-radius: 15px; }
.tagall-chip:hover { color: var(--brand); }
.tagall-count { font-style: normal; color: var(--text-3); font-size: var(--fs-xs); }
</style>
