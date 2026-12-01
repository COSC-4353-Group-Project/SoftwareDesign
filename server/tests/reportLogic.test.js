import { beforeEach, describe, expect, test } from 'vitest'
import { resetDatabase } from '../data/db.js'
import { registerUser } from '../logic/authLogic.js'
import { joinQueue, purchaseQueueAdvance, serveQueueEntry } from '../logic/queueLogic.js'
import { generateAdminReport } from '../logic/reportLogic.js'

// JUSTIN (11-30): tests for the admin report (reportLogic.js).
// Seed data (db.js): Justin Hendrix has 3 old visits in September 2026:
//   #1 Dine-in 1-2, served, waited 42 min, no skips
//   #2 Patio, served, waited 11 min, paid $20 to skip to the front
//   #3 Bar Seating, cancelled

beforeEach(() => {
  resetDatabase()
})

function addGuest(name, phone) {
  return registerUser({ name, phone, smsOptIn: false }).user
}

describe('report totals and services', () => {
  test('adds up the seed visits', () => {
    const report = generateAdminReport()

    expect(report.summary).toEqual({
      totalParties: 3,
      servedCount: 2,
      cancelledCount: 1,
      waitingCount: 0,
      avgWaitMinutes: 26.5, // (42 + 11) / 2
      totalBribeRevenue: 20,
    })
    expect(report.filters).toEqual({ startDate: null, endDate: null })
  })

  test('has a row for every service, even ones nobody used', () => {
    const report = generateAdminReport()

    expect(report.byService).toHaveLength(4)
    expect(report.byService[0]).toMatchObject({
      serviceId: 1,
      totalParties: 1,
      servedCount: 1,
      avgWaitMinutes: 42,
      bribeRevenue: 0,
    })
    expect(report.byService[1]).toMatchObject({
      serviceId: 2,
      totalParties: 0,
      servedCount: 0,
      avgWaitMinutes: null,
    })
    expect(report.byService[3]).toMatchObject({ serviceId: 4, bribeRevenue: 20 })
  })

  // the bug this fixes: a party with 2 skips used to be counted as 2 served parties
  test('counts a party that bought 2 skips only once', () => {
    const a = addGuest('Anaya', '7135550999')
    const t = addGuest('Thu', '7135550888')
    const v = addGuest('Vincent', '7135550777')
    const first = joinQueue(a.id, 1, 2, 'Dine-in')
    joinQueue(t.id, 1, 2, 'Dine-in')
    const third = joinQueue(v.id, 1, 2, 'Dine-in')

    purchaseQueueAdvance(third.id, 'spots', 1) // $6
    purchaseQueueAdvance(third.id, 'front') // $46 (surge +15% after the first skip)
    serveQueueEntry(third.id)
    serveQueueEntry(first.id)

    const dineIn = generateAdminReport().byService[0]

    // seed visit #1 + Anaya + Vincent = 3 served, Thu still waiting
    expect(dineIn.totalParties).toBe(4)
    expect(dineIn.servedCount).toBe(3)
    expect(dineIn.bribeRevenue).toBe(52)
    expect(generateAdminReport().summary).toMatchObject({
      totalParties: 6,
      servedCount: 4,
      waitingCount: 1,
      totalBribeRevenue: 72,
    })
  })
})

describe('report date range', () => {
  test('only counts parties who joined inside the range', () => {
    // seed visits #1 (Sept 17) and #2 (Sept 19), not #3 (Sept 27)
    const report = generateAdminReport({ startDate: '2026-09-01', endDate: '2026-09-20' })

    expect(report.summary.totalParties).toBe(2)
    expect(report.summary.cancelledCount).toBe(0)
    expect(report.filters).toEqual({ startDate: '2026-09-01', endDate: '2026-09-20' })
  })

  test('a range with no visits gives zeros and no average', () => {
    const report = generateAdminReport({ startDate: '2025-01-01', endDate: '2025-01-31' })

    expect(report.summary).toMatchObject({
      totalParties: 0,
      servedCount: 0,
      avgWaitMinutes: null,
      totalBribeRevenue: 0,
    })
    expect(report.byService.every((row) => row.totalParties === 0)).toBe(true)
    expect(report.customers).toEqual([])
  })

  test('just a start date means from then until now', () => {
    const guest = addGuest('Anaya', '7135550999')
    joinQueue(guest.id, 1, 2, 'Dine-in') // joined today

    const report = generateAdminReport({ startDate: '2026-10-01' })

    expect(report.summary.totalParties).toBe(1) // only today's, the seed visits are from September
    expect(report.filters).toEqual({ startDate: '2026-10-01', endDate: null })
  })
})

describe('customers and their visit history', () => {
  test('lists each customer with totals and every visit in order', () => {
    const [justin] = generateAdminReport().customers

    expect(justin).toMatchObject({
      userId: 2,
      name: 'Justin Hendrix',
      visits: 3,
      servedCount: 2,
      cancelledCount: 1,
      totalPaid: 20,
    })
    expect(justin.history.map((visit) => visit.entryId)).toEqual([1, 2, 3])
    expect(justin.history[0]).toMatchObject({ status: 'served', waitMinutes: 42, paid: 0, partySize: 2 })
    expect(justin.history[1]).toMatchObject({ status: 'served', waitMinutes: 11, paid: 20 })
    // cancelled visits have no wait
    expect(justin.history[2]).toMatchObject({ status: 'cancelled', waitMinutes: null, paid: 0 })
  })

  test('sorts customers by name and leaves out people with no visits', () => {
    const zoe = addGuest('Zoe', '7135550999')
    addGuest('Nobody', '7135550888') // registered but never joined a line
    joinQueue(zoe.id, 3, 1, 'Bar Seating')

    const names = generateAdminReport().customers.map((customer) => customer.name)

    // Admin and Nobody have no visits, so they're not in the list
    expect(names).toEqual(['Justin Hendrix', 'Zoe'])
  })

  test('a waiting visit shows up with no wait yet', () => {
    const zoe = addGuest('Zoe', '7135550999')
    joinQueue(zoe.id, 3, 1, 'Bar Seating')

    const zoeRow = generateAdminReport().customers.find((customer) => customer.name === 'Zoe')

    expect(zoeRow.history).toEqual([
      expect.objectContaining({ serviceName: 'Bar Seating', status: 'waiting', waitMinutes: null, paid: 0 }),
    ])
  })
})
