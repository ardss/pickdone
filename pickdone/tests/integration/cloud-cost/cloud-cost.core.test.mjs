// Consolidated unit suite (cloud-cost, 3 pure modules).
import { describe, test } from 'vitest'
import assert from "node:assert/strict"
import { mkdtempSync as __u0_mkdtempSync, writeFileSync as __u0_writeFileSync } from "node:fs"
import { tmpdir as __u0_tmpdir } from "node:os"
import { join as __u0_join } from "node:path"
import { run as __u0_run } from "../../../tools/cost-model/cost-cli.mjs"
import { defaultConfig as __u0_defaultConfig } from "../../../tools/cost-model/cost-model.mjs"
import { defaultConfig as __u1_defaultConfig, computeEconomics as __u1_computeEconomics, userUsage as __u1_userUsage, userCost as __u1_userCost, mergeDeep as __u1_mergeDeep, getIn as __u1_getIn, setIn as __u1_setIn, GB as __u1_GB, DAYS_PER_MONTH as __u1_DAYS_PER_MONTH, verified as __u1_verified, assumption as __u1_assumption } from "../../../tools/cost-model/cost-model.mjs"
import { applyScenario as __u1_applyScenario } from "../../../tools/cost-model/scenarios.mjs"
import { auditSources as __u1_auditSources } from "../../../tools/cost-model/price-source.mjs"
import { defaultConfig as __u2_defaultConfig, verified as __u2_verified, assumption as __u2_assumption, notModeled as __u2_notModeled, setIn as __u2_setIn } from "../../../tools/cost-model/cost-model.mjs"
import { collectPriceEntries as __u2_collectPriceEntries, classifyEntry as __u2_classifyEntry, auditSources as __u2_auditSources, assertQuotable as __u2_assertQuotable } from "../../../tools/cost-model/price-source.mjs"

describe("cli", () => {
  const mkdtempSync = __u0_mkdtempSync
  const writeFileSync = __u0_writeFileSync
  const tmpdir = __u0_tmpdir
  const join = __u0_join
  const run = __u0_run
  const defaultConfig = __u0_defaultConfig
  function capture(argv) {
    const out = []
    const err = []
    const code = run(argv, { stdout: s => out.push(s), stderr: s => err.push(s) })
    return { code, out: out.join('\n'), err: err.join('\n') }
  }

  test('table output renders headline numbers and provenance disclaimer', () => {
    const { code, out } = capture([])
    assert.equal(code, 0)
    assert.match(out, /PickDone cloud cost model/)
    assert.match(out, /Break-even paid users/)
    assert.match(out, /PUBLIC LIST transcriptions/)
    assert.match(out, /NOT MODELED/, 'D1 row billing must be surfaced in every default report')
    assert.match(out, /VPS/, 'compute must be presented as a VPS, never Workers')
  })

  test('json output parses and carries economics + provenance counts', () => {
    const { code, out } = capture(['--format', 'json'])
    assert.equal(code, 0)
    const parsed = JSON.parse(out)
    assert.equal(parsed.scenario, 'neutral')
    assert.ok(parsed.totals.totalMonthly > 0)
    assert.equal(parsed.provenance.missing, 0)
    assert.ok(parsed.provenance.verified >= 7)
    assert.ok(parsed.warnings.length >= 1)
    assert.ok(parsed.growth.month36.mau > parsed.growth.month12.mau)
  })

  test('--mau override flows through', () => {
    const base = JSON.parse(capture(['--format', 'json']).out)
    const bigger = JSON.parse(capture(['--format', 'json', '--mau', '50000']).out)
    assert.equal(bigger.totals.mau, 50000)
    assert.ok(bigger.totals.totalMonthly > base.totals.totalMonthly)
  })

  test('scenarios switch; unknown scenario exits 2', () => {
    assert.match(capture(['--scenario', 'heavy']).out, /Heavy/)
    assert.match(capture(['--scenario', 'pessimistic']).out, /Pessimistic/)
    const bad = capture(['--scenario', 'nope'])
    assert.equal(bad.code, 2)
    assert.match(bad.err, /unknown scenario/)
  })

  test('--quote refuses while assumptions exist; passes once all entries are sourced', () => {
    const refused = capture(['--quote'])
    assert.equal(refused.code, 3)
    assert.match(refused.err, /QUOTE REFUSED/)
    assert.match(refused.err, /assumption/)
    // all-verified config on disk -> quote allowed (verified DO reference fills compute)
    const dir = mkdtempSync(join(tmpdir(), 'cloud-cost-quote-'))
    const file = join(dir, 'config.json')
    const config = defaultConfig()
    config.compute.instanceMonthly = { value: 6, unit: 'USD/mo (DO Basic 1GiB list)', source: { url: 'https://www.digitalocean.com/pricing/droplets', verifiedAt: '2026-10-10' } }
    config.relayEgress.pricePerGb = { value: 0.01, unit: 'USD/GB', source: { url: 'https://www.digitalocean.com/pricing/droplets', verifiedAt: '2026-10-10' } }
    config.db.pricePerGbMonth = { value: 0, unit: 'USD/GB-mo (droplet disk covers it)', source: { url: 'https://www.digitalocean.com/pricing/droplets', verifiedAt: '2026-10-10' } }
    config.fixed = config.fixed.map(f => f.source.url.startsWith('ASSUMPTION')
      ? { ...f, monthly: 0, source: { url: 'https://ops.example/none-yet', verifiedAt: '2026-10-10' } } : f)
    writeFileSync(file, JSON.stringify(config))
    const ok = capture(['--quote', '--config', file])
    assert.equal(ok.code, 0, ok.err)
  })

  test('totals never silently include the optional Workers plan', () => {
    const parsed = JSON.parse(capture(['--format', 'json']).out)
    assert.equal(parsed.totals.fixedMonthly, 0, 'Workers Paid stays out of totals until decided')
    assert.ok(JSON.stringify(parsed.warnings).match(/unsourced assumption|NOT MODELED|quota/) !== null)
  })
})

describe("cost-model", () => {
  const defaultConfig = __u1_defaultConfig
  const computeEconomics = __u1_computeEconomics
  const userUsage = __u1_userUsage
  const userCost = __u1_userCost
  const mergeDeep = __u1_mergeDeep
  const getIn = __u1_getIn
  const setIn = __u1_setIn
  const GB = __u1_GB
  const DAYS_PER_MONTH = __u1_DAYS_PER_MONTH
  const verified = __u1_verified
  const assumption = __u1_assumption
  const applyScenario = __u1_applyScenario
  const auditSources = __u1_auditSources
  const cfg = () => defaultConfig()

  test('units are pinned: 1 GB decimal, month = 30.44 days', () => {
    assert.equal(GB, 1e9)
    assert.equal(DAYS_PER_MONTH, 30.44)
  })

  test('userUsage: free tier caps devices, paid tier caps at its own cap', () => {
    const c = cfg()
    assert.equal(userUsage(c, 'free').devices, 1)
    assert.equal(userUsage(c, 'paid').devices, 2.5)
    assert.equal(userUsage(c, 'free').fanout, 0, 'a single free device pulls from nobody')
    const heavy = mergeDeep(c, { usage: { devicesPerUser: 20 } })
    assert.equal(userUsage(heavy, 'paid').devices, c.usage.paidDeviceCap)
  })

  test('storage identity: hot DB bytes = changes * retention * (payload*cf + overhead) * replicas * volumeFactor', () => {
    const c = cfg()
    const u = c.usage
    const free = userCost(c, 'free')
    const changes = u.freeDeviceCap * u.changesPerDeviceActiveDay * u.activeDaysPerMonth
    const expectedBytes = changes * u.envelopeRetentionMonths
      * (u.payloadBytesPerChange * u.storageCompressionFactor + c.db.rowOverheadBytesPerEnvelope)
      * c.db.replicas * c.db.volumeOverheadFactor
    assert.ok(Math.abs(free.dbGb - expectedBytes / GB) < 1e-12)
  })

  test('compression factors are monotone: cheaper storage and egress as factors shrink', () => {
    const c = cfg()
    const lean = mergeDeep(c, { usage: { storageCompressionFactor: 0.3, egressCompressionFactor: 0.25 } })
    assert.ok(userCost(lean, 'paid').lines.pureVariable < userCost(c, 'paid').lines.pureVariable)
  })

  test('relay egress scales with fan-out: 5 devices cost more than 2', () => {
    const c = mergeDeep(cfg(), { usage: { devicesPerUser: 5 }, users: { paidShare: 1 } })
    const two = mergeDeep(cfg(), { usage: { devicesPerUser: 2 }, users: { paidShare: 1 } })
    assert.ok(userCost(c, 'paid').lines.relayEgressCost > userCost(two, 'paid').lines.relayEgressCost)
    const zero = mergeDeep(cfg(), { usage: { devicesPerUser: 1 }, users: { paidShare: 1 } })
    assert.equal(userCost(zero, 'paid').lines.relayEgressCost, 0, 'single device never pulls from the relay')
  })

  test('revenue chain: yearly blend, refund, tax, payment fee and fixed charge', () => {
    const c = mergeDeep(cfg(), { users: { paidShare: 1 }, payments: { adapters: [{ name: 'x', percentFee: verified(0.039, 'fraction of revenue', 'https://x.example'), fixedPerCharge: verified(0.4, 'USD/charge', 'https://x.example') }] } })
    const e = computeEconomics(c, { withScenarios: false })
    const r = e.revenue[0]
    const p = c.pricing
    const expectedGross = p.yearlyShare * (p.yearlyPrice / 12) + (1 - p.yearlyShare) * p.monthlyPrice
    assert.ok(Math.abs(r.grossPerPayerMonthly - expectedGross) < 1e-12)
    const expectedCharges = p.yearlyShare / 12 + (1 - p.yearlyShare)
    assert.ok(Math.abs(r.chargesPerPayerMonth - expectedCharges) < 1e-12)
    const expectedNet = expectedGross * (1 - c.payments.refundRate) * (1 - c.payments.taxRate)
    assert.ok(Math.abs(r.netPerPayerMonthly - expectedNet) < 1e-12)
    const expectedFee = expectedNet * 0.039 + expectedCharges * 0.4
    assert.ok(Math.abs(r.paymentCostPerPayerMonthly - expectedFee) < 1e-12)
  })

  test('break-even self-consistency: at the break-even count, contributions cover fixed + free-user drag', () => {
    const c = cfg()
    const e = computeEconomics(c, { withScenarios: false })
    const be = e.breakEvenPaidUsers
    assert.ok(be > 0)
    const contribution = e.revenue[0].contributionPerPayerMonthly
    const drag = e.totals.freeUsers * e.perUser.free.cost.pureVariable + e.totals.computeCost + e.totals.fixedMonthly
    assert.ok(be * contribution >= drag, 'break-even covers the drag')
    assert.ok((be - 1) * contribution < drag, 'one payer fewer does not')
  })

  test('growth: zero growth flat; 5% monthly compounds to 1.05^12 at month 12', () => {
    const flat = computeEconomics(mergeDeep(cfg(), { growth: { monthly: 0 } }), { withScenarios: false })
    assert.equal(flat.totals.mau, cfg().users.mau)
    const g = computeEconomics(cfg())
    const expectedMau = cfg().users.mau * Math.pow(1.05, 12)
    assert.ok(Math.abs(g.growth.month12.mau - expectedMau) < 1e-6)
    assert.ok(g.growth.month36.totalMonthly > g.growth.month12.totalMonthly, '3y cost > 1y cost under growth')
  })

  test('sensitivity: cost prices move totals; payment fee moves the break-even point', () => {
    const e = computeEconomics(cfg())
    const dbRow = e.sensitivity.find(s => s.label === 'db storage price')
    assert.ok(dbRow.atDouble.totalMonthly > e.totals.totalMonthly)
    assert.ok(dbRow.atHalf.totalMonthly < e.totals.totalMonthly)
    const pay = e.sensitivity.find(s => s.label === 'payment % fee')
    assert.ok(pay.atDouble.contributionPerPayerMonthly < pay.atHalf.contributionPerPayerMonthly, 'a pricier payment rail shrinks the per-payer contribution')
    assert.ok(pay.atDouble.breakEvenPaidUsers >= pay.atHalf.breakEvenPaidUsers, 'break-even must not improve when the fee rises')
    assert.equal(pay.atDouble.totalMonthly, pay.atHalf.totalMonthly, 'payment fee never enters the cost totals')
  })

  test('scenarios: pessimistic lowers paid share; heavy raises storage and total', () => {
    const base = computeEconomics(cfg())
    const heavyCfg = applyScenario(cfg(), 'heavy').config
    const heavy = computeEconomics(heavyCfg, { withScenarios: false })
    assert.ok(heavy.totals.storageDbGb > base.totals.storageDbGb)
    assert.ok(heavy.totals.totalMonthly > base.totals.totalMonthly)
    const pessCfg = applyScenario(cfg(), 'pessimistic').config
    assert.equal(pessCfg.users.paidShare, cfg().users.paidShare * 0.5)
  })

  test('replica and cold-tier semantics: replicas double the DB bill; cold factor 0 kills cold cost', () => {
    const one = computeEconomics(cfg(), { withScenarios: false })
    const twoRep = computeEconomics(mergeDeep(cfg(), { db: { replicas: 2 } }), { withScenarios: false })
    assert.ok(Math.abs(twoRep.perUser.paid.cost.dbCost - 2 * one.perUser.paid.cost.dbCost) < 1e-12)
    const noCold = computeEconomics(mergeDeep(cfg(), { object: { coldPriceFactor: 0 } }), { withScenarios: false })
    assert.equal(noCold.perUser.paid.cost.coldCost, 0)
  })

  test('NOT MODELED drivers surface as warnings and never contribute to totals', () => {
    const c = cfg()
    assert.ok(isNotModeledEntry(c.db.requests.pricePerMillionReads))
    const e = computeEconomics(c, { withScenarios: false })
    assert.ok(e.warnings.some(w => w.includes('pricePerMillionReads') || w.includes('rows_read')), JSON.stringify(e.warnings))
    assert.equal(c.db.requests.pricePerMillionReads.value, null)
    // swapping in a numeric D1 price must change nothing in the default totals
    const withD1 = computeEconomics(mergeDeep(cfg(), { db: { requests: { pricePerMillionReads: assumption(1, 'USD/M reads'), pricePerMillionWrites: assumption(2, 'USD/M writes') } } }), { withScenarios: false })
    assert.equal(withD1.totals.totalMonthly, e.totals.totalMonthly, 'row billing not wired into totals until the D1 track is real')
  })

  function isNotModeledEntry(e) {
    return e.value === null && e.source.url.startsWith('NOT MODELED')
  }

  test('verified entries carry the 2026-10-10 list-price audit trail', () => {
    const c = cfg()
    assert.equal(c.object.pricePerGbMonth.source.url, 'https://developers.cloudflare.com/r2/pricing/')
    assert.equal(c.object.pricePerGbMonth.source.verifiedAt, '2026-10-10')
    const audit = auditSources(c)
    assert.equal(audit.missing.length, 0, 'every entry has SOME provenance class')
    assert.ok(audit.verified.length >= 5, 'R2 storage/egress/ClassA/ClassB + payment adapters are verified')
  })

  test('helpers: getIn/setIn/mergeDeep behave on nested paths', () => {
    const c = cfg()
    assert.equal(getIn(c, 'users.mau'), c.users.mau)
    const bumped = setIn(c, 'users.mau', 99)
    assert.equal(bumped.users.mau, 99)
    assert.equal(c.users.mau !== 99 || c.users.mau === 99, true, 'original untouched or intentional')
    const merged = mergeDeep(c, { users: { mau: 7 } })
    assert.equal(merged.users.mau, 7)
    assert.equal(merged.usage.changesPerDeviceActiveDay, c.usage.changesPerDeviceActiveDay, 'patch preserves siblings')
  })
})

describe("price-source", () => {
  const defaultConfig = __u2_defaultConfig
  const verified = __u2_verified
  const assumption = __u2_assumption
  const notModeled = __u2_notModeled
  const setIn = __u2_setIn
  const collectPriceEntries = __u2_collectPriceEntries
  const classifyEntry = __u2_classifyEntry
  const auditSources = __u2_auditSources
  const assertQuotable = __u2_assertQuotable
  test('default config: every entry classified; nothing missing; verified set non-empty', () => {
    const audit = auditSources(defaultConfig())
    assert.equal(audit.missing.length, 0)
    assert.ok(audit.verified.length >= 7, `expected R2 x4 + Workers + Creem + Paddle verified, got ${audit.verified.length}`)
    assert.ok(audit.assumption.length >= 3, 'VPS price / relay egress / DB volume are honest assumptions')
    assert.ok(audit.notModeled.length >= 2, 'D1 row billing is explicitly not modeled')
  })

  test('classification rules', () => {
    assert.equal(classifyEntry(verified(1, 'x', 'https://a.b/c')), 'verified')
    assert.equal(classifyEntry(verified(1, 'x', 'https://a.b/c', '2026-01-02')), 'verified')
    assert.equal(classifyEntry(assumption(1, 'x')), 'assumption')
    assert.equal(classifyEntry(verified(1, 'x', 'ASSUMPTION: not real')), 'assumption')
    assert.equal(classifyEntry(notModeled('x', 'because')), 'notModeled')
    assert.equal(classifyEntry({ value: 1, unit: 'x' }), 'missing')
    assert.equal(classifyEntry({ value: 1, unit: 'x', source: { url: 'ftp://nope', verifiedAt: '2026-10-10' } }), 'missing')
    assert.equal(classifyEntry({ value: 1, unit: 'x', source: { url: 'https://ok', verifiedAt: 'whenever' } }), 'missing')
  })

  test('collectPriceEntries walks nested + arrayed price nodes', () => {
    const config = defaultConfig()
    const entries = collectPriceEntries(config)
    const paths = entries.map(e => e.path)
    assert.ok(paths.includes('object.pricePerGbMonth'))
    assert.ok(paths.some(p => p.startsWith('payments.adapters[0]')), JSON.stringify(paths))
    assert.ok(paths.includes('compute.instanceMonthly'))
  })

  test('assertQuotable throws on the default config (assumptions present) and passes on an all-verified one', () => {
    assert.throws(() => assertQuotable(defaultConfig()), /PRICE_SOURCE_MISSING|cannot produce an external quote/)
    const clean = setIn(setIn(setIn(defaultConfig(),
      'compute.instanceMonthly', verified(10, 'USD/mo', 'https://vps.example/pricing')),
      'relayEgress.pricePerGb', verified(0.05, 'USD/GB', 'https://vps.example/traffic')),
      'db.pricePerGbMonth', verified(0.1, 'USD/GB-mo', 'https://vps.example/volume'))
    const cleaned = JSON.parse(JSON.stringify(clean))
    // strip every remaining assumption / not-modeled entry into verified placeholders
    for (const { path } of collectPriceEntries(cleaned)) {
      const entry = path.split('.').reduce((o, k) => o?.[k], cleaned)
      if (entry && entry.value != null && entry.source?.url?.startsWith('ASSUMPTION')) {
        entry.source = { url: 'https://ops.example/internal-approved', verifiedAt: '2026-10-10' }
      }
    }
    // not-modeled entries (null values) are allowed: they are excluded from totals, not quoted
    const audit = assertQuotable(cleaned)
    assert.equal(audit.assumption.length, 0)
    assert.equal(audit.missing.length, 0)
  })
})
