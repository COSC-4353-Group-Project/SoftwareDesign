import { db } from '../data/db.js'

// BUG FIX (Justin, 11-30): the queries used to LEFT JOIN queue_skips straight onto queue_entries.
// A party that bought 2 skips then showed up as 2 rows, so it got counted twice as served
// (and its wait counted twice in the average). Now the skips get added up per party FIRST,
// in this subquery, so every party is exactly one row with one "paid" total.
const SKIP_TOTALS = `
  LEFT JOIN (
    SELECT queue_entry_id, SUM(price) AS paid
    FROM queue_skips
    GROUP BY queue_entry_id
  ) AS skip_totals ON skip_totals.queue_entry_id = queue_entries.id
`

// how long a served party waited, in minutes. NULL when they weren't served
// (or were served before served_at existed), and AVG() skips NULLs.
const WAIT_MINUTES = `
  CASE
    WHEN queue_entries.status = 'served' AND queue_entries.served_at IS NOT NULL
    THEN (julianday(queue_entries.served_at) - julianday(queue_entries.joined_at)) * 1440
  END
`

export function generateAdminReport({ startDate, endDate } = {}) {
  const conditions = []
  const params = []

  if (startDate) {
    conditions.push("date(queue_entries.joined_at, 'localtime') >= date(?)")
    params.push(startDate)
  }
  if (endDate) {
    conditions.push("date(queue_entries.joined_at, 'localtime') <= date(?)")
    params.push(endDate)
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
  const serviceJoinDateClause =
    conditions.length > 0 ? `AND ${conditions.join(' AND ')}` : ''

  // Queue usage statistics: totals across every service
  const summary = db
    .prepare(
      `
      SELECT
        COUNT(queue_entries.id) AS totalParties,
        COALESCE(SUM(CASE WHEN queue_entries.status = 'served' THEN 1 ELSE 0 END), 0) AS servedCount,
        COALESCE(SUM(CASE WHEN queue_entries.status = 'cancelled' THEN 1 ELSE 0 END), 0) AS cancelledCount,
        COALESCE(SUM(CASE WHEN queue_entries.status = 'waiting' THEN 1 ELSE 0 END), 0) AS waitingCount,
        ROUND(AVG(${WAIT_MINUTES}), 1) AS avgWaitMinutes,
        COALESCE(SUM(skip_totals.paid), 0) AS totalBribeRevenue
      FROM queue_entries
      ${SKIP_TOTALS}
      ${whereClause}
    `,
    )
    .get(...params)

  // Service details and queue activity: the same numbers, one row per service
  const byService = db
    .prepare(
      `
      SELECT
        services.id AS serviceId,
        services.name AS serviceName,
        COUNT(queue_entries.id) AS totalParties,
        COALESCE(SUM(CASE WHEN queue_entries.status = 'served' THEN 1 ELSE 0 END), 0) AS servedCount,
        COALESCE(SUM(CASE WHEN queue_entries.status = 'cancelled' THEN 1 ELSE 0 END), 0) AS cancelledCount,
        ROUND(AVG(${WAIT_MINUTES}), 1) AS avgWaitMinutes,
        COALESCE(SUM(skip_totals.paid), 0) AS bribeRevenue
      FROM services
      LEFT JOIN queue_entries
        ON queue_entries.service_id = services.id
        ${serviceJoinDateClause}
      ${SKIP_TOTALS}
      GROUP BY services.id
      ORDER BY services.id ASC
    `,
    )
    .all(...params)

  return {
    generatedAt: new Date().toISOString(),
    filters: { startDate: startDate || null, endDate: endDate || null },
    summary,
    byService,
    customers: listCustomerHistory(whereClause, params),
  }
}

// JUSTIN (11-30): the assignment's first report item, "list of users/customers and their
// queue participation history". One row per visit (queue entry) in the date range, then
// grouped by customer in JavaScript so each customer has their totals plus a list of visits.
// Only customers who joined a line in the range show up, so admins with no visits don't.
function listCustomerHistory(whereClause, params) {
  const visits = db
    .prepare(
      `
      SELECT
        queue_entries.id AS entryId,
        queue_entries.user_id AS userId,
        user_profiles.full_name AS name,
        date(queue_entries.joined_at, 'localtime') AS date,
        services.name AS serviceName,
        queue_entries.party_size AS partySize,
        queue_entries.status AS status,
        ROUND(${WAIT_MINUTES}, 1) AS waitMinutes,
        COALESCE(skip_totals.paid, 0) AS paid
      FROM queue_entries
      JOIN user_profiles ON user_profiles.user_id = queue_entries.user_id
      JOIN services ON services.id = queue_entries.service_id
      ${SKIP_TOTALS}
      ${whereClause}
      ORDER BY user_profiles.full_name COLLATE NOCASE ASC, queue_entries.joined_at ASC
    `,
    )
    .all(...params)

  const customers = []
  // userId -> that customer's object in the list above, so each visit finds its customer
  const byUserId = {}

  visits.forEach((visit) => {
    if (!byUserId[visit.userId]) {
      byUserId[visit.userId] = {
        userId: visit.userId,
        name: visit.name,
        visits: 0,
        servedCount: 0,
        cancelledCount: 0,
        totalPaid: 0,
        history: [],
      }
      customers.push(byUserId[visit.userId])
    }

    const customer = byUserId[visit.userId]
    customer.visits += 1
    if (visit.status === 'served') customer.servedCount += 1
    if (visit.status === 'cancelled') customer.cancelledCount += 1
    customer.totalPaid += visit.paid
    customer.history.push({
      entryId: visit.entryId,
      date: visit.date,
      serviceName: visit.serviceName,
      partySize: visit.partySize,
      status: visit.status,
      waitMinutes: visit.waitMinutes,
      paid: visit.paid,
    })
  })

  return customers
}
