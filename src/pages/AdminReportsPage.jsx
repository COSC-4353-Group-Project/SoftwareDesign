import { useState } from 'react'
import { Download, FileText } from 'lucide-react'
import './AdminReportsPage.css'

// Reports page (staff only, it's inside AdminLayout). Vincent built the reports on the
// Admin Dashboard; Justin (11-30) moved them to their own page next to the Queues tab.
// How it works: pick dates -> Create Report (GET /api/adminDash/report) -> the numbers show
// below -> Export CSV (made right here in the browser) or Export PDF (made by the server).

// Turns minutes into text: 0 to "Now", 45 to "45 min", 135 to "2 hr 15 min".
// Same helper as QueueStatusPage and AdminDashboard.
function formatMinutes(min) {
    if (min <= 0) return 'Now'
    if (min < 60) return `${Math.round(min)} min`
    const h = Math.floor(min / 60)
    const m = Math.round(min % 60)
    return m ? `${h} hr ${m} min` : `${h} hr`
}

// "$12.00" for money columns on the page
function formatMoney(amount) {
    return `$${Number(amount ?? 0).toFixed(2)}`
}

// one CSV cell. Text gets wrapped in quotes (and quotes inside it doubled),
// so names with commas like "Dine-in · Party of 1–2" don't split into two columns.
function csvCell(value) {
    if (value === null || value === undefined) return ''
    if (typeof value === 'number') return String(value)
    return `"${String(value).replaceAll('"', '""')}"`
}

// today as YYYY-MM-DD in the admin's own time zone (what <input type="date"> uses)
function getLocalTodayDateString() {
    const now = new Date()
    const year = now.getFullYear()
    const month = String(now.getMonth() + 1).padStart(2, '0')
    const day = String(now.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
}

// returns an error message, or '' when the dates are fine
function validateReportDateRange(startDate, endDate, todayStr) {
    if (!startDate && !endDate) {
        return 'Please select at least one date (start date or end date) before creating a report.'
    }
    if (endDate && endDate > todayStr) {
        return 'End date cannot be after the current date. Please select a different end date.'
    }
    if (startDate && startDate > todayStr) {
        return 'Start date cannot be after the current date. Please select a different start date.'
    }
    if (startDate && endDate && startDate > endDate) {
        return 'Start date cannot be after end date (and end date cannot be before start date). Please choose different dates.'
    }
    return ''
}

// the ?startDate=...&endDate=... part of the URL, only with the dates that were picked
function dateQuery(startDate, endDate) {
    const params = new URLSearchParams()
    if (startDate) params.set('startDate', startDate)
    if (endDate) params.set('endDate', endDate)
    const query = params.toString()
    return query ? `?${query}` : ''
}

// makes the browser download a file: point a hidden link at it and click it
function downloadFile(blob, fileName) {
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = fileName
    link.click()
    URL.revokeObjectURL(url)
}

export default function AdminReportsPage() {
    const [startDate, setStartDate] = useState('')
    const [endDate, setEndDate] = useState('')
    const [report, setReport] = useState(null)
    const [reportLoading, setReportLoading] = useState(false)
    const [reportError, setReportError] = useState('')
    const todayStr = getLocalTodayDateString()

    async function handleCreateReport(e) {
        e.preventDefault()

        const validationMessage = validateReportDateRange(startDate, endDate, todayStr)
        if (validationMessage) {
            setReportError(validationMessage)
            return
        }

        setReportLoading(true)
        setReportError('')

        try {
            const res = await fetch(`/api/adminDash/report${dateQuery(startDate, endDate)}`, {
                headers: {
                    Authorization: `Bearer ${localStorage.getItem('token')}`,
                },
            })
            const data = await res.json()

            if (!res.ok) {
                setReportError(data.error || 'Could not generate report.')
                return
            }

            setReport(data)
        } catch {
            setReportError('Could not reach the server.')
        } finally {
            setReportLoading(false)
        }
    }

    // the CSV has every part of the report: the summary, the per-service table,
    // then one row per customer visit (their history). Each part gets a title line
    // and a blank line after it, so it reads fine in Excel.
    function handleExportCsv() {
        if (!report) return

        const range = `${report.filters.startDate || 'Beginning'} to ${report.filters.endDate || 'Present'}`
        const lines = [
            csvCell('BribeSmart Queue & Revenue Report'),
            [csvCell('Date range'), csvCell(range)].join(','),
            '',
            csvCell('Summary'),
            ['Total Parties', 'Served', 'Cancelled', 'Waiting', 'Avg Wait (min)', 'Skip Revenue ($)'].map(csvCell).join(','),
            [
                report.summary.totalParties,
                report.summary.servedCount,
                report.summary.cancelledCount,
                report.summary.waitingCount,
                report.summary.avgWaitMinutes,
                Number(report.summary.totalBribeRevenue ?? 0).toFixed(2),
            ].map(csvCell).join(','),
            '',
            csvCell('Services'),
            ['Service', 'Total Parties', 'Served', 'Cancelled', 'Avg Wait (min)', 'Skip Revenue ($)'].map(csvCell).join(','),
            ...report.byService.map((row) => [
                row.serviceName,
                row.totalParties,
                row.servedCount,
                row.cancelledCount,
                row.avgWaitMinutes,
                Number(row.bribeRevenue ?? 0).toFixed(2),
            ].map(csvCell).join(',')),
            '',
            csvCell('Customer Visit History'),
            ['Customer', 'Date', 'Service', 'Party Size', 'Status', 'Wait (min)', 'Paid to Skip ($)'].map(csvCell).join(','),
            ...report.customers.flatMap((customer) =>
                customer.history.map((visit) => [
                    customer.name,
                    visit.date,
                    visit.serviceName,
                    visit.partySize,
                    visit.status,
                    visit.waitMinutes,
                    visit.paid.toFixed(2),
                ].map(csvCell).join(','))
            ),
        ]

        // the invisible \uFEFF character at the start tells Excel the file is UTF-8, so "·" and "–" show up right
        const blob = new Blob(['\uFEFF' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' })
        downloadFile(blob, `bribesmart-report-${todayStr}.csv`)
    }

    async function handleExportPdf() {
        if (!report) return

        try {
            const res = await fetch(`/api/adminDash/report/pdf${dateQuery(startDate, endDate)}`, {
                headers: {
                    Authorization: `Bearer ${localStorage.getItem('token')}`,
                },
            })

            if (!res.ok) {
                setReportError('Could not download PDF report.')
                return
            }

            downloadFile(await res.blob(), `bribesmart-report-${todayStr}.pdf`)
        } catch {
            setReportError('Could not reach the server to download PDF.')
        }
    }

    return (
        <div className="admin-reports-page">
            <div className="admin-reports-header">
                <p className="admin-reports-brand">BribeSmart</p>
                <h1>Reports</h1>
                <p className="admin-reports-subtitle">
                    Queue activity, wait times, skip revenue and customer visit history.
                    Pick a start date, an end date, or both. An empty start means from the
                    beginning, an empty end means up to today.
                </p>
            </div>

            <section className="admin-report-card">
                <form className="admin-report-controls" onSubmit={handleCreateReport}>
                    <label className="admin-report-field">
                        <span>Start date</span>
                        <input
                            type="date"
                            max={todayStr}
                            value={startDate}
                            onChange={(e) => {
                                setStartDate(e.target.value)
                                if (reportError) setReportError('')
                            }}
                        />
                    </label>

                    <label className="admin-report-field">
                        <span>End date</span>
                        <input
                            type="date"
                            max={todayStr}
                            value={endDate}
                            onChange={(e) => {
                                setEndDate(e.target.value)
                                if (reportError) setReportError('')
                            }}
                        />
                    </label>

                    <div className="admin-report-actions">
                        <button
                            type="submit"
                            className="admin-report-button primary"
                            disabled={reportLoading}
                        >
                            <FileText size={14} /> {reportLoading ? 'Generating...' : 'Create Report'}
                        </button>

                        {report && (
                            <>
                                <button
                                    type="button"
                                    className="admin-report-button outline"
                                    onClick={handleExportCsv}
                                >
                                    <Download size={14} /> Export CSV
                                </button>

                                <button
                                    type="button"
                                    className="admin-report-button outline"
                                    onClick={handleExportPdf}
                                >
                                    <Download size={14} /> Export PDF
                                </button>
                            </>
                        )}
                    </div>
                </form>

                {reportError && <p className="admin-report-error">{reportError}</p>}

                {report && (
                    <div className="admin-report-results">
                        <div className="admin-report-summary-grid">
                            <div className="admin-report-metric">
                                <span>Total Parties</span>
                                <strong>{report.summary.totalParties}</strong>
                            </div>
                            <div className="admin-report-metric">
                                <span>Served</span>
                                <strong>{report.summary.servedCount}</strong>
                            </div>
                            <div className="admin-report-metric">
                                <span>Cancelled</span>
                                <strong>{report.summary.cancelledCount}</strong>
                            </div>
                            <div className="admin-report-metric">
                                <span>Avg Wait</span>
                                <strong>
                                    {report.summary.avgWaitMinutes != null
                                        ? formatMinutes(report.summary.avgWaitMinutes)
                                        : 'N/A'}
                                </strong>
                            </div>
                            <div className="admin-report-metric">
                                <span>Skip Revenue</span>
                                <strong>{formatMoney(report.summary.totalBribeRevenue)}</strong>
                            </div>
                        </div>

                        <h3 className="admin-report-subtitle">Services</h3>
                        <div className="admin-report-table-wrap">
                            <table className="admin-report-table">
                                <thead>
                                    <tr>
                                        <th>Service</th>
                                        <th>Parties</th>
                                        <th>Served</th>
                                        <th>Cancelled</th>
                                        <th>Avg Wait</th>
                                        <th>Skip Revenue</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {report.byService.map((row) => (
                                        <tr key={row.serviceId}>
                                            <td>{row.serviceName}</td>
                                            <td>{row.totalParties}</td>
                                            <td>{row.servedCount}</td>
                                            <td>{row.cancelledCount}</td>
                                            <td>
                                                {row.avgWaitMinutes != null
                                                    ? formatMinutes(row.avgWaitMinutes)
                                                    : '—'}
                                            </td>
                                            <td>{formatMoney(row.bribeRevenue)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>

                        {/* customers + their visit history. <details> is plain HTML:
                            click the summary line to open or close it, no state needed. */}
                        <h3 className="admin-report-subtitle">Customers</h3>
                        {report.customers.length === 0 ? (
                            <p className="admin-report-empty">No customer visits in this date range.</p>
                        ) : (
                            report.customers.map((customer) => (
                                <details className="admin-report-customer" key={customer.userId}>
                                    <summary>
                                        <strong>{customer.name}</strong>
                                        <span>
                                            {customer.visits} visit{customer.visits === 1 ? '' : 's'} ·{' '}
                                            {customer.servedCount} served · {customer.cancelledCount} cancelled ·{' '}
                                            {formatMoney(customer.totalPaid)} paid to skip
                                        </span>
                                    </summary>
                                    <div className="admin-report-table-wrap">
                                        <table className="admin-report-table">
                                            <thead>
                                                <tr>
                                                    <th>Date</th>
                                                    <th>Service</th>
                                                    <th>Party</th>
                                                    <th>Status</th>
                                                    <th>Wait</th>
                                                    <th>Paid</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {customer.history.map((visit) => (
                                                    <tr key={visit.entryId}>
                                                        <td>{visit.date}</td>
                                                        <td>{visit.serviceName}</td>
                                                        <td>{visit.partySize}</td>
                                                        <td>{visit.status}</td>
                                                        <td>
                                                            {visit.waitMinutes != null
                                                                ? formatMinutes(visit.waitMinutes)
                                                                : '—'}
                                                        </td>
                                                        <td>{formatMoney(visit.paid)}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    </div>
                                </details>
                            ))
                        )}
                    </div>
                )}
            </section>
        </div>
    )
}
