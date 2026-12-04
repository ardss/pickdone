<template>

  <!-- Modal visibility is driven by the parent's v-if; this transition is not actually animated -->
  <!-- [F3-UX] the fb-* form controls below are styled in the style block at the bottom of this file -->

  <transition name="modal-pop">
    <div class="modal-container" @click.self="close">
      <div class="modal-tablecloth" @click.self="close">
        <div class="modal modal--feedback" role="dialog" aria-modal="true" :aria-label="$t('feedback.title')" @keydown.esc="close">
          <!-- D14-A16: the X must announce "close", not the dialog title (TaskAccountModal pattern) -->
          <div class="modal__header"><span>{{ $t('feedback.title') }}</span><div class="modal__close close-x" role="button" tabindex="0" :aria-label="$t('feedback.close')" @click="close" @keydown.enter.prevent="close"></div></div>
          <div class="modal__body">
            <!-- D14-A11: real radiogroup semantics — role=radio + aria-checked + Arrow key roving
                 (a radiogroup of plain buttons announced nothing about selection state) -->
            <div class="fb-type-row" role="radiogroup" :aria-label="$t('feedback.typeLabel')" @keydown="onTypeKeydown">
              <button v-for="t in types" :key="t.key" type="button" class="fb-type-btn"
                      role="radio" :aria-checked="type===t.key ? 'true' : 'false'" :tabindex="type===t.key ? 0 : -1"
                      :class="{on: type===t.key}" @click="type=t.key">{{ t.label }}</button>
            </div>

            <textarea v-model="desc" class="fb-desc" rows="4" maxlength="500"
                      :placeholder="$t('feedback.descPh')" :aria-label="$t('feedback.descLabel')"></textarea>
            <div class="fb-desc-count">{{ desc.length }}/500</div>

            <input v-model="contact" class="fb-contact" maxlength="60"
                   :placeholder="$t('feedback.contactPh')" :aria-label="$t('feedback.contactLabel')"/>

            <!-- [pd 2026-12-03] the checkbox is ENABLED and honoured: ticking it appends the
                 safe-by-construction diagnostic block (app version / OS / locale / experimental
                 flags + feature switches / the logger's retained last-30 renderer error strings,
                 scrubbed of paths/usernames/tokens by feedbackIssueUrl.js). No log FILE is ever read. -->
            <label class="fb-attach" :title="$t('feedback.attachLog')">
              <input type="checkbox" v-model="attachLog"/>
              <span>{{ $t('feedback.attachLog') }}</span>
            </label>
            <!-- [pd 2026-12-03] there is no backend: submit opens a PRE-FILLED GitHub issue page
                 (github.com/ardss/pickdone) for the user to review and send. Say so up front. -->
            <div class="fb-note">{{ $t('feedback.githubNote') }}</div>
          </div>
          <div class="modal__footer">
            <button class="mini" @click="close">{{ $t('feedback.cancel') }}</button>
            <button class="mini primary" :disabled="submitting || !desc.trim()" @click="submit">{{ $t('feedback.submit') }}</button>
          </div>
        </div>
      </div>
    </div>
  </transition>
</template>

<script lang="ts">
/**
 * User feedback modal — type / description / contact / optional safe diagnostics.
 * [pd 2026-12-03] The dead local-only staging path (a localStorage queue no backend ever
 * consumed) is REPLACED by a pre-filled GitHub issue flow: submit() builds the issue title/body
 * via components/feedbackIssueUrl.js (pure, scrubbing, unit-pinned) and opens it with the
 * existing window.todoAPI.openExternal(). Safety contract:
 *  - only what the user typed + the optional diagnostic block leaves the app; the builder never
 *    reads tasks, DB paths, usernames, device ids or tokens, and scrubs path/token-like runs;
 *  - "attach diagnostics" is honoured (the logger keeps the last <=30 renderer error strings in
 *    memory); the draft survives a failed open (localStorage['feedbackDraft']) so text is lost
 *    only when the user discards it.
 */
import { appVersion } from '../utils/core.js'
import dialogA11y from '../utils/dialogA11y.js'
import { buildFeedbackIssueUrl } from './feedbackIssueUrl.js'
import { recentErrors } from '../utils/logger.js'

const DRAFT_KEY = 'feedbackDraft'

/** Experimental settings keys surfaced in the diagnostic block (identifiers, not copy).
 *  [pd20 promotion 2026-12-04] the graduated modules (deps view, projects, work episodes) are
 *  reported as FEATURE switches, not experiments — only developerMode / today-x / habit stay in
 *  the experimental group (two lists, two i18n captions in the diagnostics block). */
const EXPERIMENT_FLAG_KEYS = ['developerMode', 'showTodayXModule', 'showHabitModule']
const FEATURE_FLAG_KEYS = ['showDepsModule', 'showProjectsModule', 'workEpisode']

export default {
  name: 'FeedbackModal',
  mixins: [dialogA11y],
  data () {
    return {
      type: 'bug',
      desc: '',
      contact: '',
      // [pd 2026-12-03] attach diagnostics is a real, honoured option now — default OFF so the
      // user opt-in is explicit (the old build shipped a disabled-but-checked lie).
      attachLog: false,
      submitting: false
    }
  },
  computed: {
    types () {
      return [
        { key: 'bug', label: this.$t('feedback.typeBug') },
        { key: 'feature', label: this.$t('feedback.typeFeature') },
        { key: 'experience', label: this.$t('feedback.typeExperience') },
        { key: 'other', label: this.$t('feedback.typeOther') }
      ]
    }
  },
  watch: {
    // Draft persistence: text must survive a failed open (and an accidental close).
    type () { this.saveDraft() },
    desc () { this.saveDraft() },
    contact () { this.saveDraft() }
  },
  mounted () {
    // Restore the local draft (if any) so a previously typed text is not lost.
    try {
      const parsed = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null')
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.type === 'string' && parsed.type) this.type = parsed.type
        if (typeof parsed.desc === 'string') this.desc = parsed.desc.slice(0, 500)
        if (typeof parsed.contact === 'string') this.contact = parsed.contact.slice(0, 60)
      }
    } catch (e) { /* corrupt draft -> start fresh */ }
  },
  methods: {
    close () { this.$store.commit('ui/closeFeedback') },
    saveDraft () {
      try { localStorage.setItem(DRAFT_KEY, JSON.stringify({ type: this.type, desc: this.desc, contact: this.contact })) } catch (e) { /* storage blocked */ }
    },
    clearDraft () {
      try { localStorage.removeItem(DRAFT_KEY) } catch (e) { /* storage blocked */ }
    },
    // D14-A11: Arrow Left/Right/Up/Down roving across the type radios (radio-group contract)
    // [W57 F1] the roving tabindex moves with the selection (:tabindex="type===t.key ? 0 : -1"),
    // so changing only the selection left DOM focus on the OLD button (tabindex=-1): screen
    // readers kept announcing the previous radio and the next Tab resumed from the wrong spot.
    // Focus now moves to the newly selected button in the same handler (roleButtonKey
    // roleRadioActivate caliber: focus+select move together; focusing a tabindex=-1 element is
    // valid and does not need the DOM patch to land first).
    onTypeKeydown (e) {
      const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']
      if (!keys.includes(e.key)) return
      e.preventDefault()
      const i = this.types.findIndex(t => t.key === this.type)
      const delta = (e.key === 'ArrowLeft' || e.key === 'ArrowUp') ? -1 : 1
      const ni = (i + delta + this.types.length) % this.types.length
      this.type = this.types[ni].key
      const group = e.currentTarget // @keydown is bound on the role=radiogroup container itself
      const radios = group && typeof group.querySelectorAll === 'function' ? group.querySelectorAll('[role="radio"]') : []
      const el = radios && radios[ni]
      if (el && typeof el.focus === 'function') el.focus()
    },
    /** Safe-by-construction diagnostic summary (see feedbackIssueUrl.js for the scrubbing). */
    diagnosticPayload () {
      const s = this.$store.state.settings || {}
      return {
        appVersion: appVersion(),
        platform: navigator.platform || '',
        locale: this.$i18n && this.$i18n.locale ? this.$i18n.locale : '',
        flags: EXPERIMENT_FLAG_KEYS.filter(k => s[k] === true),
        featureFlags: FEATURE_FLAG_KEYS.filter(k => s[k] === true),
        recentErrors: recentErrors(),
        labels: {
          contact: this.$t('feedback.contactLabel'),
          diagnostics: this.$t('feedback.diagTitle'),
          version: this.$t('feedback.diagVersion'),
          platform: this.$t('feedback.diagPlatform'),
          locale: this.$t('feedback.diagLocale'),
          flags: this.$t('feedback.diagFlags'),
          flagsNone: this.$t('feedback.diagFlagsNone'),
          featureFlags: this.$t('feedback.diagFeatureFlags'),
          featureFlagsNone: this.$t('feedback.diagFeatureFlagsNone'),
          errors: this.$t('feedback.diagErrors'),
          errorsNone: this.$t('feedback.diagErrorsNone')
        }
      }
    },
    async submit () {
      if (!this.desc.trim()) { this.$message.warning(this.$t('feedback.needDesc')); return }
      this.submitting = true
      try {
        const url = buildFeedbackIssueUrl({
          typeLabel: this.types.find(t => t.key === this.type)?.label || '',
          desc: this.desc,
          contact: this.contact,
          attachLog: this.attachLog,
          ...this.diagnosticPayload()
        })
        if (!window.todoAPI || typeof window.todoAPI.openExternal !== 'function') throw new Error('no openExternal bridge')
        // D10 IPC contract: the channel either resolves true, resolves {ok:false,error} (shell
        // refused) or rejects (locked / unsafe scheme) — all three mean "not opened".
        const opened = await window.todoAPI.openExternal(url)
        if (opened && typeof opened === 'object' && opened.ok === false) throw new Error(opened.error || 'open rejected')
        // Success: the issue page opened — clear the draft (the user has the text on GitHub now).
        this.clearDraft()
        this.$message.success(this.$t('feedback.openedGitHub'))
        this.desc = ''
        this.contact = ''
        this.attachLog = false
        this.close()
      } catch (e) {
        // Failure: the draft stays (watchers keep persisting it) — the user's text is NOT lost.
        this.$message.error(this.$t('feedback.submitFailed'))
      } finally {
        this.submitting = false
      }
    }
  },

}
</script>

<style>
/* [F3-UX] FeedbackModal had zero styling for its fb-* form controls (naked/unreadable modal).
   Visual language follows the app modal family (.mini / .modal__body controls): token-driven
   so both light and dark themes resolve via the shared --* variables. */
.modal--feedback {
  width: 460px; max-width: min(460px, 92vw); max-height: 88%;
}
.modal-pop-enter-active, .modal-pop-leave-active {
  transition: opacity var(--dur-mid, .18s) ease;
}
.modal-pop-enter-from, .modal-pop-leave-to { opacity: 0; }
.fb-type-row { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
.fb-type-btn {
  border: 1px solid var(--line-strong); background: var(--panel, #fff); color: var(--text-2);
  border-radius: var(--radius-md); padding: 4px 12px; font-size: var(--fs-sm); cursor: pointer;
}
.fb-type-btn:hover { border-color: var(--brand); color: var(--brand); }
.fb-type-btn.on {
  border-color: var(--brand); color: var(--brand); background: var(--brand-light);
}
.fb-desc, .fb-contact {
  display: block; width: 100%; box-sizing: border-box;
  border: 1px solid var(--line-strong); background: var(--panel, #fff); color: var(--text-1);
  border-radius: var(--radius-md); padding: 8px 10px; font-size: var(--fs-sm); font-family: inherit;
}
.fb-desc { resize: vertical; min-height: 72px; }
.fb-desc:focus, .fb-contact:focus { border-color: var(--brand); outline: none; }
.fb-desc-count { text-align: right; margin: 4px 0 10px; font-size: var(--fs-xs); color: var(--text-3); }
.fb-contact { margin-bottom: 12px; }
.fb-attach { display: flex; align-items: center; gap: 6px; font-size: var(--fs-sm); color: var(--text-2); cursor: pointer; }
.fb-attach input { accent-color: var(--brand); }
.fb-note { margin-top: 10px; font-size: var(--fs-xs); color: var(--text-3); }
</style>
