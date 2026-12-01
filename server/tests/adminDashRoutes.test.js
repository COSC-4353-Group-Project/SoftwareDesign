import request from 'supertest'
import { beforeEach, describe, expect, test } from 'vitest'
import app from '../app.js'
import { resetDatabase } from '../data/db.js'
import { loginUser } from '../logic/authLogic.js'
import { joinQueue, serveQueueEntry } from '../logic/queueLogic.js'

// JUSTIN (11-30): route tests for /api/adminDash: the 4 stat cards and the reports (JSON + PDF).

let adminToken, userToken

beforeEach(() => {
  resetDatabase()
  adminToken = loginUser('Admin', '9035550100').token
  userToken = loginUser('Justin Hendrix', '7135550123').token
})

function auth(token) {
  return { Authorization: `Bearer ${token}` }
}

// supertest doesn't keep binary bodies (like a PDF) unless it's told to collect the bytes
function collectBytes(res, done) {
  const chunks = []
  res.on('data', (chunk) => chunks.push(chunk))
  res.on('end', () => done(null, Buffer.concat(chunks)))
}

function getPdf(query = '') {
  return request(app)
    .get(`/api/adminDash/report/pdf${query}`)
    .set(auth(adminToken))
    .buffer(true)
    .parse(collectBytes)
}

describe('GET /api/adminDash (stat cards)', () => {
  test('is staff only', async () => {
    expect((await request(app).get('/api/adminDash')).status).toBe(401)
    expect((await request(app).get('/api/adminDash').set(auth(userToken))).status).toBe(403)
  })

  test('Seated Today counts parties served today, not the old seed visits', async () => {
    const entry = joinQueue(2, 1, 2, 'Dine-in')
    serveQueueEntry(entry.id)

    const res = await request(app).get('/api/adminDash').set(auth(adminToken))
    const seated = res.body.find((item) => item.name === 'Seated Today')

    expect(res.status).toBe(200)
    expect(seated.statistic).toBe(1)
  })

  test('gets one card by id, and rejects bad or missing ids', async () => {
    const one = await request(app).get('/api/adminDash/1').set(auth(adminToken))
    expect(one.status).toBe(200)
    expect(one.body.name).toBe('Parties Waiting')

    expect((await request(app).get('/api/adminDash/abc').set(auth(adminToken))).status).toBe(400)
    expect((await request(app).get('/api/adminDash/99').set(auth(adminToken))).status).toBe(404)
  })
})

describe('GET /api/adminDash/report', () => {
  test('is staff only', async () => {
    expect((await request(app).get('/api/adminDash/report')).status).toBe(401)
    expect((await request(app).get('/api/adminDash/report').set(auth(userToken))).status).toBe(403)
  })

  test('sends the totals, services and customers', async () => {
    const res = await request(app)
      .get('/api/adminDash/report?startDate=2026-09-01&endDate=2026-09-30')
      .set(auth(adminToken))

    expect(res.status).toBe(200)
    expect(res.body.summary.totalParties).toBe(3)
    expect(res.body.byService).toHaveLength(4)
    expect(res.body.customers[0]).toMatchObject({ name: 'Justin Hendrix', visits: 3 })
  })

  test('rejects dates that are not YYYY-MM-DD, or a start after the end', async () => {
    const bad = await request(app).get('/api/adminDash/report?startDate=yesterday').set(auth(adminToken))
    expect(bad.status).toBe(400)
    expect(bad.body.error).toMatch(/startDate/)

    expect((await request(app).get('/api/adminDash/report?endDate=11-30-2026').set(auth(adminToken))).status).toBe(400)
    expect(
      (await request(app).get('/api/adminDash/report?startDate=2026-11-30&endDate=2026-11-01').set(auth(adminToken))).status,
    ).toBe(400)
  })
})

describe('GET /api/adminDash/report/pdf', () => {
  test('downloads a PDF file', async () => {
    const res = await getPdf('?startDate=2026-09-01&endDate=2026-09-30')

    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toBe('application/pdf')
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="bribesmart-report-.*\.pdf"/)
    // every PDF file starts with these bytes
    expect(res.body.subarray(0, 5).toString()).toBe('%PDF-')
  })

  test('still makes a PDF when nobody visited in the range', async () => {
    const res = await getPdf('?startDate=2025-01-01&endDate=2025-01-31')

    expect(res.status).toBe(200)
    expect(res.body.subarray(0, 5).toString()).toBe('%PDF-')
  })

  test('is staff only and checks the dates too', async () => {
    expect((await request(app).get('/api/adminDash/report/pdf').set(auth(userToken))).status).toBe(403)
    expect((await request(app).get('/api/adminDash/report/pdf?endDate=soon').set(auth(adminToken))).status).toBe(400)
  })
})
