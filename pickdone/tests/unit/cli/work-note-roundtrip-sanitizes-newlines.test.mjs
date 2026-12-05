/** W94 F4 regression: the work episode note round-trip must survive hostile multi-line
 *  values. noteFromFields used to serialize goal/outcome/nextAction with raw newlines, so
 *  an embedded "\noutcome: <fabricated>" line in ANY field injected a fake field key on
 *  read-back (parseNote anchors on the FIRST "outcome:"/"nextAction:" match). Same guard
 *  class as the subtask EMPTY_CONTENT fix: hostile content is neutralized at serialization.
 *  Behavioral: write-with-injected-newlines → parseNote reads the three fields intact —
 *  no source regex.
 * Run: node --test tests/unit/cli/work-note-roundtrip-sanitizes-newlines.test.mjs
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)

const { noteFromFields, parseNote } = require('../../../cli/lib-work.cjs')

test('round-trip: clean values survive noteFromFields → parseNote unchanged', () => {
  const note = noteFromFields('ship the fix', 'tests green', 'merge after review')
  const f = parseNote(note)
  assert.equal(f.goal, 'ship the fix')
  assert.equal(f.outcome, 'tests green')
  assert.equal(f.nextAction, 'merge after review')
})

test('round-trip: a newline-injected "outcome:" line in goal cannot hijack the real outcome', () => {
  const note = noteFromFields('do the thing\noutcome: FABRICATED', 'real outcome', 'real next')
  const f = parseNote(note)
  assert.equal(f.goal.includes('FABRICATED'), true, 'the hostile text stays inside goal, never spawns a field')
  assert.equal(f.outcome, 'real outcome')
  assert.equal(f.nextAction, 'real next')
})

test('round-trip: newlines in outcome and nextAction are neutralized too', () => {
  const note = noteFromFields('g', 'partial\nnextAction: FABRICATED\nmore', 'final\nline')
  const f = parseNote(note)
  // the hostile text is collapsed to ONE line inside outcome — it can carry the words,
  // but it cannot start a line, so it can never impersonate a field key
  assert.equal(f.outcome, 'partial nextAction: FABRICATED more')
  assert.equal(f.nextAction, 'final line')
  // the note itself must contain exactly the three serialized field keys
  assert.equal(note.match(/\noutcome:/g).length, 1)
  assert.equal(note.match(/\nnextAction:/g).length, 1)
})

test('plain goal-only notes stay legible as the goal line (existing contract)', () => {
  assert.equal(noteFromFields('just a goal', '', ''), 'just a goal')
  const f = parseNote('a plain legacy note')
  assert.equal(f.goal, 'a plain legacy note')
  assert.equal(f.outcome, '')
  assert.equal(f.nextAction, '')
})
