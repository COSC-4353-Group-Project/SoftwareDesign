import { Router } from 'express'
import PDFDocument from 'pdfkit'        //Have to run `npm install pdfkit` to generate a PDF for reports
import { listadminDashItem, getAdminItemById } from '../logic/adminDashLogic.js'
import { generateAdminReport } from '../logic/reportLogic.js'
import { requireAdmin } from '../middleware/auth.js'

// BUG FIX (Justin, 11-06): these had no login check, so anyone could see today's skip revenue.
// requireAdmin makes them staff-only (401 if not logged in, 403 for regular users), like the admin queue routes.
// Also removed POST /: it called createAdminItem, which no longer exists, so it crashed with a 500.
// The stats are worked out by admin_dash_view now, so there's nothing to create or update.

const router = Router()

// GET /api/adminDash
router.get('/', requireAdmin, (req, res) => {
    res.json(listadminDashItem())
})

// JUSTIN (11-30): dates have to look like 2026-11-30 (what <input type="date"> sends).
// Anything else made SQLite's date() return NULL, which quietly matched no rows,
// so the report came back empty instead of saying what was wrong.
const DATE_FORMAT = /^\d{4}-\d{2}-\d{2}$/

// returns an error message for bad dates, or '' when they're fine (both are optional)
function checkReportDates(startDate, endDate) {
    if (startDate !== undefined && !DATE_FORMAT.test(startDate)) {
        return 'startDate must look like YYYY-MM-DD.'
    }
    if (endDate !== undefined && !DATE_FORMAT.test(endDate)) {
        return 'endDate must look like YYYY-MM-DD.'
    }
    if (startDate && endDate && startDate > endDate) {
        return 'startDate cannot be after endDate.'
    }
    return ''
}

// GET /api/adminDash/report?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
router.get('/report', requireAdmin, (req, res) => {
    const { startDate, endDate } = req.query
    const dateError = checkReportDates(startDate, endDate)
    if (dateError) {
        return res.status(400).json({ error: dateError })
    }
    res.json(generateAdminReport({ startDate, endDate }))
})

// GET /api/adminDash/report/pdf?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
router.get('/report/pdf', requireAdmin, (req, res) => {
    const { startDate, endDate } = req.query
    const dateError = checkReportDates(startDate, endDate)
    if (dateError) {
        return res.status(400).json({ error: dateError })
    }
    const report = generateAdminReport({ startDate, endDate })
    const dateStr = new Date().toISOString().slice(0, 10)

    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('Content-Disposition', `attachment; filename="bribesmart-report-${dateStr}.pdf"`)

    const doc = new PDFDocument({ margin: 40 })
    doc.pipe(res)

    const rangeLabel =
        report.filters.startDate || report.filters.endDate
            ? `${report.filters.startDate || 'Beginning'} to ${report.filters.endDate || 'Present'}`
            : 'All Dates'

    doc.fontSize(18).text('BribeSmart — Queue & Revenue Report')
    doc.moveDown(0.3)
    doc.fontSize(10).fillColor('#555555').text(`Date Range: ${rangeLabel}`)
    doc.moveDown(1)

    // Summary block
    doc.fillColor('#000000').fontSize(12).text('Summary', { underline: true })
    doc.moveDown(0.4)
    doc.fontSize(10).text(
        `Total Parties: ${report.summary.totalParties}   |   ` +
        `Served: ${report.summary.servedCount}   |   ` +
        `Cancelled: ${report.summary.cancelledCount}   |   ` +
        `Avg Wait: ${report.summary.avgWaitMinutes != null ? `${report.summary.avgWaitMinutes} min` : 'N/A'}   |   ` +
        `Skip Revenue: $${Number(report.summary.totalBribeRevenue ?? 0).toFixed(2)}`
    )
    doc.moveDown(1.2)

    // Service breakdown
    doc.fontSize(12).text('Service Breakdown', { underline: true })
    doc.moveDown(0.5)

    report.byService.forEach((row) => {
        const waitText = row.avgWaitMinutes != null ? `${row.avgWaitMinutes} min` : 'N/A'
        const revText = `$${Number(row.bribeRevenue ?? 0).toFixed(2)}`
        doc.fontSize(10).text(
            `${row.serviceName} — Parties: ${row.totalParties}, Served: ${row.servedCount}, Cancelled: ${row.cancelledCount}, Avg Wait: ${waitText}, Skip Revenue: ${revText}`
        )
        doc.moveDown(0.3)
    })

    // JUSTIN (11-30): customers and their visit history (the required "users + participation history").
    // pdfkit starts a new page on its own when the text runs past the bottom.
    doc.moveDown(1)
    doc.fontSize(12).text('Customers & Visit History', { underline: true })
    doc.moveDown(0.5)

    if (report.customers.length === 0) {
        doc.fontSize(10).text('No customer visits in this date range.')
    }

    report.customers.forEach((customer) => {
        doc.fontSize(10).fillColor('#000000').text(
            `${customer.name} — Visits: ${customer.visits}, Served: ${customer.servedCount}, ` +
            `Cancelled: ${customer.cancelledCount}, Paid to skip: $${customer.totalPaid.toFixed(2)}`
        )
        // one grey indented line per visit
        customer.history.forEach((visit) => {
            const waitText = visit.waitMinutes != null ? `waited ${visit.waitMinutes} min` : 'no wait recorded'
            doc.fontSize(9).fillColor('#555555').text(
                `${visit.date} · ${visit.serviceName} · party of ${visit.partySize} · ${visit.status} · ${waitText} · paid $${visit.paid.toFixed(2)}`,
                { indent: 16 }
            )
        })
        doc.moveDown(0.4)
    })

    doc.end()
})

// GET /api/adminDash/:id
router.get('/:id', requireAdmin, (req, res) => {
    const id = Number(req.params.id)
    if(!Number.isInteger(id)) {
        return res.status(400).json({ error: 'Admin Item id must be a whole number.'})
    }

    const item = getAdminItemById(id)
    if(!item) {
        return res.status(404).json({ error: 'Item not found.'})
    }

    res.json(item)
})

export default router
