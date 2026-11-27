#!/usr/bin/env node
/**
 * Tomato command group (list/record/status/start/stop/attach/backfill) for cli/pickdone.js —
 * extracted unchanged from the switch case (size ratchet: pure move).
 */
const dayjs = require('dayjs')
const fixUtil = require('../src/main/fix-util.js') // P3-8: localDayKey single source

module.exports = async function runTomato ({ opts, lib, emit, emitNext }) {
      const [op, ...rest] = opts._
      /* The App REJECTS a stale command (>60s TTL, crash-replay protection) by writing an expired
       * receipt {status:'expired', error} — which still satisfies waitForTomatoAck's seq match.
       * Treating that truthy ack as success printed "✓ focus started" for a command the App never
       * executed: the exact fake-success the waitForTomatoAck gate exists to prevent. Surface it
       * as a real error, same shape as the null-ack APP_NOT_RUNNING path. */
      function assertLiveAck (ack, what) {
        if (ack && ack.status === 'expired') {
          throw new lib.CliError('tomato ' + what + ' failed: command expired before the App consumed it (' + ((ack && ack.error) || 'stale command') + ')', 'CMD_EXPIRED')
        }
        return ack
      }
      /* maint/d24 P3: a failed `tomato start` (App not running / expired command) used to keep the
       * audit entry writeTomatoCmd had optimistically landed — it carried no outcome and read as
       * executed. Start now writes the audit itself (writeTomatoCmd silent:true) AFTER the receipt,
       * carrying the real outcome; the audit must never block the error path. */
      const auditStart = (taskId, seq, ok, detail) => {
        try {
          if (!lib.audit || typeof lib.audit.record !== 'function') return
          lib.audit.record({
            action: 'tomato.start', targets: taskId ? [{ taskId }] : [], changes: [],
            note: (ok ? 'acknowledged by the App' : 'FAILED (' + detail + ') — no focus started') + ' (seq ' + seq + ')'
          })
        } catch { /* audit failure never affects business writes */ }
      }
      /* ---- tomato list: read-only query of the focus ledger (SQLite tomato_records row table; same source as the statistics page, works without the App) ---- */
      if (op === 'list') {
        let recs = lib.tomatoRecords().sort((a, b) => (b.endTime || 0) - (a.endTime || 0))
        const date = opts.date ? String(opts.date) : null
        if (date && date !== 'today' && date !== 'yesterday') {
          const d = lib.parseDate(date)
          recs = recs.filter(r => r.dateKey === dayjs(d).format('YYYY-MM-DD'))
        } else if (date === 'today') recs = recs.filter(r => r.dateKey === dayjs().format('YYYY-MM-DD'))
        else if (date === 'yesterday') recs = recs.filter(r => r.dateKey === dayjs().subtract(1, 'day').format('YYYY-MM-DD'))
        // W89 F2: bare `--task` (parses to true) used to fall through and silently drop the
        // filter — a filter the user asked for must be a loud USAGE error, not a no-op.
        if (opts.task === true) throw new lib.CliError('--task requires a task id or keyword (tomato list --task <id|kw>)', 'USAGE')
        const taskRef = opts.task != null && opts.task !== true ? opts.task : rest[0]
        if (taskRef) {
          const t = lib.resolveTask(taskRef, lib.liveTasks())
          recs = recs.filter(r => r.focusTaskId === t.taskId || (r.focus || '').includes(t.taskContent))
        }
        // W84-F2 fix 4: distinguish flag ABSENT from explicit 0 — the old `parseInt(...) || 30`
        // turned `tomato list --limit 0` (and --n 0) into 30 rows, splitting from the B12 contract
        // (explicit 0 = zero rows). Absent → default 30; unparsable/negative → default 30 (unchanged
        // tolerance); explicit 0..200 → honored (capped at 200 as before).
        const limitArg = (opts.n != null && opts.n !== true) ? opts.n : ((opts.limit != null && opts.limit !== true) ? opts.limit : null)
        const limitParsed = limitArg == null ? NaN : parseInt(limitArg, 10)
        const limit = (Number.isFinite(limitParsed) && limitParsed >= 0) ? Math.min(200, limitParsed) : 30
        recs = recs.slice(0, limit)
        // The focus text may be a stale task name after re-attachment (same semantics as the UI: consumers resolve by focusTaskId) — resolve the task name live at display time
        const live = lib.liveTasks()
        const nameOf = r => {
          if (r.focusTaskId) { const t = live.find(x => x.taskId === r.focusTaskId); if (t) return t.taskContent }
          return r.focus || ''
        }
        if (opts.json) {
          return emit(recs.map(r => ({ ...r, focus: nameOf(r) })))
        }
        if (!recs.length) return console.log('(no focus records match)')
        for (const r of recs) {
          const start = r.endTime ? dayjs(r.endTime - (r.focusDuration || 0) * 60000).format('MM-DD HH:mm') : '—'
          const end = r.endTime ? dayjs(r.endTime).format('HH:mm') : ''
          console.log(`${r.dateKey}  ${start}~${end}  ${r.focusDuration || 0}min${r.restDuration ? '+' + r.restDuration + 'min rest' : ''}  ${r.succeed === false ? '✗abandoned' : '✓'}${r.manual ? ' (backfilled)' : ''}  ${nameOf(r) || '(free focus)'}`)
        }
        console.log(`-- ${recs.length} record(s)`)
        return
      }
      if (op === 'record') {
        // ---- Fix/delete ledgered focus records (correcting wrong durations / mistaken backfills; direct ledger row writes, works without the App) ----
        const [rop, ref] = rest
        /* W89 F2: `tomato record rm|fix` used to silently IGNORE --dry-run and irreversibly mutate
         * (pickdone.js gates tomato record writes for isolation but dry stayed false here because
         * tomato is not in WRITE_CMDS). Both sub-ops now honor the flag locally: resolve the target
         * read-only via lib.resolveRecord and emit a preview — no ledger write happens. */
        if (opts['dry-run'] && (rop === 'rm' || rop === 'remove' || rop === 'delete' || rop === 'fix')) {
          if (!ref) throw new lib.CliError(rop === 'fix'
            ? 'usage: tomato record fix <tomatoId|prefix> [--minutes N] [--date D --at HH:mm] [--rest N] [--succeed yes|no] [--task <kw|--free>]'
            : 'usage: tomato record rm <tomatoId|prefix>  (tomato list to browse ids)', 'USAGE')
          const target = lib.resolveRecord(ref)
          return emitNext({
            dryRun: true,
            would: rop === 'fix' ? 'fix focus record' : 'remove focus record',
            tomatoId: target.tomatoId,
            current: { dateKey: target.dateKey, focusDuration: target.focusDuration, restDuration: target.restDuration, succeed: target.succeed, focus: target.focus || '(free focus)' }
          }, ['remove --dry-run to actually run'])
        }
        if (rop === 'rm' || rop === 'remove' || rop === 'delete') {
          if (!ref) throw new lib.CliError('usage: tomato record rm <tomatoId|prefix>  (tomato list to browse ids)', 'USAGE')
          const { rec } = lib.recordRemove(ref) // 账本行直删,无需 App 运行
          if (opts.json) return emit({ removed: rec.tomatoId, dateKey: rec.dateKey, minutes: rec.focusDuration })
          return console.log(`✓ record removed: ${rec.dateKey} ${rec.focusDuration}min ${rec.focus || '(free focus)'}`)
        }
        if (rop === 'fix') {
          if (!ref) throw new lib.CliError('usage: tomato record fix <tomatoId|prefix> [--minutes N] [--date D --at HH:mm] [--rest N] [--succeed yes|no] [--task <kw|--free>]', 'USAGE')
          const { rec } = lib.recordFix(ref, {
            minutes: opts.minutes, date: opts.date, at: opts.at, rest: opts.rest,
            succeed: opts.succeed,
            task: opts.task != null && opts.task !== true ? opts.task : undefined,
            free: opts.free === true
          })
          const after = lib.resolveRecord(rec.tomatoId)
          const live = lib.liveTasks()
          const nt = after.focusTaskId ? live.find(x => x.taskId === after.focusTaskId) : null
          const shown = nt ? nt.taskContent : (after.focus || '(free focus)')
          if (opts.json) return emit({ fixed: after.tomatoId, dateKey: after.dateKey, focusDuration: after.focusDuration, restDuration: after.restDuration, succeed: after.succeed, focus: shown })
          return console.log(`✓ record fixed: ${after.dateKey} ${after.focusDuration}min${after.restDuration ? '+' + after.restDuration + 'min rest' : ''} ${after.succeed === false ? '✗abandoned' : '✓'} ${shown}`)
        }
        throw new lib.CliError('unknown sub-operation "' + rop + '" (valid: fix/rm)', 'UNKNOWN_ARG')
      }
      if (op === 'status') {
        const st = lib.readTomatoState()
        if (!st) {
          const unknown = { status: 'unknown', remainSec: null, tomatoTime: null, attach: null, todayTomatoCount: null, note: 'App has not written state yet (not running or too old)' }
          if (opts.json) return emit(unknown)
          return console.log(unknown.note)
        }
        const running0 = st.status === 'startTomatoTime' || st.status === 'startRestTime'
        // In idle the App no longer writes back, so state inevitably ages — only judge stale while running
        const stale = running0 && (!st.at || Date.now() - st.at > 5000)
        const remain = lib.tomatoLiveRemainSec(st)
        const tag = { startTomatoTime: 'focusing', startRestTime: 'resting', default: 'idle' }[st.status] || st.status
        if (opts.json) return emit({ ...st, remainSec: remain, stale, status: tag })
        console.log(`${tag}${stale ? ' (stale)' : ''}` +
          (running0 ? `  ${Math.max(0, Math.round(remain / 60))} min left` : '') +
          // P3 2026-10-08: legacy state blobs (App never wrote these fields) printed a raw "undefined today"
          `  ${st.todayTomatoCount || 0} today` + (st.attach && st.attach.content ? `  attached: ${st.attach.content}` : ''))
        return
      }
      if (op === 'start') {
        let taskId = null
        const taskRef = opts.task
        if (taskRef) {
          const t = lib.resolveTask(taskRef, lib.liveTasks()) // live pool only (recycle bin cannot attach)
          taskId = t.taskId
        }
        // W69-F2 fix 3: strict parse mirroring the backfill sibling (:193-199) — an explicit
        // --minutes of garbage/0/negative used to silently fall back to the App default 25;
        // the absent flag still defers to the App default (minutes: null)
        let minutes = null
        if (opts.minutes !== undefined) {
          if (opts.minutes === true) throw new lib.CliError('tomato start --minutes needs a value (positive integer)', 'USAGE')
          const raw = /^\d+$/.test(String(opts.minutes).trim()) ? parseInt(opts.minutes, 10) : NaN
          if (!Number.isFinite(raw) || raw < 1) throw new lib.CliError('tomato start --minutes must be a positive integer; got ' + JSON.stringify(opts.minutes), 'USAGE')
          minutes = raw
        }
        const seq = lib.writeTomatoCmd({ action: 'start', taskId, minutes }, { silent: true })
        // HELP contract: error out when the App is not running instead of faking success. Wait for the receipt to catch up; timeout = command not consumed
        let ack = null
        try { ack = assertLiveAck(await lib.waitForTomatoAck(seq), 'start') } catch (e) { auditStart(taskId, seq, false, (e && e.code) || 'CMD_EXPIRED'); throw e }
        if (!ack) {
          auditStart(taskId, seq, false, 'App is not running or did not consume the command')
          throw new lib.CliError('tomato start failed: App is not running or did not consume the command (launch with: open)', 'APP_NOT_RUNNING')
        }
        auditStart(taskId, seq, true)
        if (opts.json) return emitNext({ seq, taskId, minutes: minutes > 0 ? minutes : null, acknowledged: true }, ['tomato status --json for countdown', 'tomato stop to stop'])
        console.log('✓ focus started' + (taskId ? ' (attached task ' + taskId + ')' : '') + (minutes > 0 ? ' for ' + minutes + ' min' : ''))
        return
      }
      if (op === 'stop') {
        const seq = lib.writeTomatoCmd({ action: 'stop', reason: opts.reason || '', record: !opts['no-record'] })
        const ack = assertLiveAck(await lib.waitForTomatoAck(seq), 'stop')
        if (!ack) throw new lib.CliError('tomato stop failed: App is not running or did not consume the command', 'APP_NOT_RUNNING')
        if (opts.json) return emitNext({ seq, record: !opts['no-record'], acknowledged: true }, ['tomato status --json to confirm idle', 'stats --json to see focus records'])
        console.log('✓ stopped' + (opts['no-record'] ? ' (no record)' : ' (records by focused minutes)'))
        return
      }
      if (op === 'attach') {
        const ref = rest[0]
        let taskId = null
        if (ref && ref !== '--none' && ref !== 'none') {
          taskId = lib.resolveTask(ref, lib.liveTasks()).taskId
        }
        const seq = lib.writeTomatoCmd({ action: 'attach', taskId })
        // 与 start/stop 同契约等回执:App 未运行时不再谎报成功(2026-09-04 深审 P0,同命令族三种契约曾让 JSON 消费者无统一判断路径)
        const ack = assertLiveAck(await lib.waitForTomatoAck(seq), 'attach')
        if (!ack) throw new lib.CliError('tomato attach failed: App is not running or did not consume the command', 'APP_NOT_RUNNING')
        if (opts.json) return emit({ seq, taskId, acknowledged: true })
        console.log(taskId ? '✓ tomato task attached ' + taskId : '✓ tomato task detached')
        return
      }
      if (op === 'backfill') {
        /* Backfill: user says "I did X during this slot, log it for me" — record a focus block into the ledger at a given date/time
           (manual:true is a real record, increments the actual pomodoro count, reconcilable on the 24h timeline; same semantics as the UI's right-click one-click backfill).
           CLI 直写 tomato_records 行表,App 关闭也可用;App 运行中经 tomato-records-changed 广播即时回灌。 */
        const ref = opts.task || rest[0] || (opts.free ? '--free' : undefined)
        if (!ref) throw new lib.CliError('usage: tomato backfill <taskId|keyword|--free> [--date today|YYYY-MM-DD] [--minutes 25] [--at HH:mm]  (--free = free focus, not attached to a task)', 'USAGE')
        let taskId = null
        let content = ''
        if (ref !== '--free' && ref !== 'free') {
          const t = lib.resolveTask(ref, lib.liveTasks())
          taskId = t.taskId
          content = t.taskContent
        }
        // Local-timezone YYYY-MM-DD (do not use toISOString: UTC shifts the whole block by a day for evening use)
        const localYmd = fixUtil.localDayKey // P3-8: single source localDayKey (src/main/fix-util.js)
        const dateStr = (raw => {
          if (raw === undefined || raw === true || raw === 'today' || raw === '') return localYmd(new Date())
          if (raw === 'tomorrow') { const d = new Date(); d.setDate(d.getDate() + 1); return localYmd(d) }
          if (raw === 'yesterday') { const d = new Date(); d.setDate(d.getDate() - 1); return localYmd(d) }
          const rel = /^\+(\d+)d$/.exec(raw)
          if (rel) { const d = new Date(); d.setDate(d.getDate() + parseInt(rel[1], 10)); return localYmd(d) }
          return raw
        })(opts.date)
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
          throw new lib.CliError('bad --date "' + opts.date + '" (use today/tomorrow/+Nd/YYYY-MM-DD)', 'USAGE')
        }
        // Default anchor = NOW (D17 parity: the App's one-click backfill anchors endTime to now,
        // renderer/js/utils/taskMenu.js startTs = Date.now() - min) — the old hardcoded '20:00'
        // planted the block in the evening regardless of when it actually happened.
        const at = (opts.at && opts.at !== true) ? String(opts.at) : dayjs().format('HH:mm')
        if (opts.at === true) throw new lib.CliError('--at needs a value (HH:mm, 24h)', 'USAGE')
        if (!/^([01]?\d|2[0-3]):[0-5]\d$/.test(at)) throw new lib.CliError('bad --at "' + opts.at + '" (use HH:mm, 24h)', 'USAGE')
        // Strict parse (B10 contract, lib-focus backfillRecord twin): the usage line's "25" is the
        // ABSENT-flag default only — an explicit --minutes of 0/garbage used to silently become 25.
        let minutes = 25
        if (opts.minutes !== undefined) {
          if (opts.minutes === true) throw new lib.CliError('backfill --minutes needs a value (positive integer)', 'USAGE')
          const raw = /^\d+$/.test(String(opts.minutes).trim()) ? parseInt(opts.minutes, 10) : NaN
          if (!Number.isFinite(raw) || raw < 1) throw new lib.CliError('backfill --minutes must be a positive integer; got ' + JSON.stringify(opts.minutes), 'USAGE')
          minutes = raw
        }
        const rec = lib.backfillRecord({ taskId, content, date: dateStr, at, minutes })
        if (opts.json) return emitNext({ tomatoId: rec.tomatoId, dateKey: rec.dateKey, minutes: rec.focusDuration, acknowledged: true }, ['stats --json to see focus minutes', 'list --json to read back'])
        console.log(`✓ backfilled ${rec.focusDuration} min on ${rec.dateKey} ${at}` + (taskId ? ' → ' + (content || taskId) : ' (free focus, no task)'))
        return
      }
      throw new lib.CliError('usage: tomato <status|start|stop|attach|backfill> (start accepts --task/--minutes; backfill accepts --task/--free/--date/--minutes/--at)', 'USAGE')
}
