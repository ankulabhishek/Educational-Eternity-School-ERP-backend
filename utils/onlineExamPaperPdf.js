const PDFDocument = require('pdfkit')

const marksLabel = (marks) => `${Number(marks) || 0} mark${Number(marks) === 1 ? '' : 's'}`

const ensureSpace = (doc, y, needed = 72) => {
  const bottom = doc.page.height - 48
  if (y + needed < bottom) return y
  doc.addPage()
  return 56
}

const renderOnlineExamPaperPdf = ({
  schoolName = 'School',
  exam = {},
  questions = [],
  totalMarks = 0,
  answerKey = false,
}) => new Promise((resolve, reject) => {
  const doc = new PDFDocument({ size: 'A4', margin: 42 })
  const chunks = []
  doc.on('data', (chunk) => chunks.push(chunk))
  doc.on('end', () => resolve(Buffer.concat(chunks)))
  doc.on('error', reject)

  const pageWidth = doc.page.width
  const left = 48
  const width = pageWidth - left * 2
  let y = 48

  doc.lineWidth(1.5).strokeColor('#1e3a5f').rect(28, 24, pageWidth - 56, doc.page.height - 48).stroke()

  doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(16)
  doc.text(String(schoolName || 'School'), left, y, { width, align: 'center' })
  y = doc.y + 8
  doc.fillColor('#2563eb').fontSize(13)
  doc.text(answerKey ? 'ANSWER KEY' : 'QUESTION PAPER', left, y, { width, align: 'center' })
  y = doc.y + 10

  doc.fillColor('#475569').font('Helvetica').fontSize(10)
  const meta = [
    exam.Title || 'Exam',
    [exam.Class, exam.Section].filter(Boolean).join(' · '),
    exam.Subject || '',
    `Time: ${exam.DurationMinutes || 0} min`,
    `Questions: ${(questions || []).length}`,
    `Total marks: ${totalMarks}`,
  ].filter(Boolean)
  doc.text(meta.join('  |  '), left, y, { width, align: 'center' })
  y = doc.y + 8

  if (!answerKey && exam.Instructions) {
    doc.fillColor('#334155').fontSize(9.5)
    doc.text(String(exam.Instructions), left, y, { width })
    y = doc.y + 8
  }

  doc.strokeColor('#cbd5e1').moveTo(left, y).lineTo(pageWidth - left, y).stroke()
  y += 14

  ;(Array.isArray(questions) ? questions : []).forEach((question, index) => {
    y = ensureSpace(doc, y, 80)
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(11)
    const heading = `Q${index + 1}. ${question.QuestionText || ''}`
    doc.text(heading, left, y, { width: width - 70 })
    const afterHeading = doc.y
    doc.font('Helvetica').fillColor('#64748b').fontSize(9)
    doc.text(`[${marksLabel(question.Marks)}]`, left, y, { width, align: 'right' })
    y = Math.max(afterHeading, doc.y) + 4

    if (String(question.Type || '').toLowerCase() === 'mcq') {
      ;(Array.isArray(question.Options) ? question.Options : []).forEach((option) => {
        y = ensureSpace(doc, y, 22)
        const chosen =
          answerKey &&
          String(question.CorrectOption || '').toUpperCase() === String(option.Key || '').toUpperCase()
        doc.font(chosen ? 'Helvetica-Bold' : 'Helvetica')
        doc.fillColor(chosen ? '#166534' : '#334155').fontSize(10)
        doc.text(`${option.Key}. ${option.Text || ''}`, left + 12, y, { width: width - 12 })
        y = doc.y + 2
      })
      y += 8
      return
    }

    if (answerKey) {
      doc.font('Helvetica-Oblique').fillColor('#64748b').fontSize(9.5)
      doc.text('Long answer — mark manually.', left + 12, y)
      y = doc.y + 12
      return
    }

    doc.strokeColor('#e2e8f0')
    for (let line = 0; line < 6; line += 1) {
      y = ensureSpace(doc, y, 18)
      doc.moveTo(left + 8, y).lineTo(pageWidth - left, y).stroke()
      y += 16
    }
    y += 8
  })

  const pages = doc.bufferedPageRange()
  for (let i = 0; i < pages.count; i += 1) {
    doc.switchToPage(pages.start + i)
    doc.font('Helvetica').fontSize(8).fillColor('#64748b')
    doc.text(
      answerKey
        ? 'Staff answer key. Do not distribute with the question paper.'
        : 'Write your name and roll number on the answer sheet.',
      left,
      doc.page.height - 32,
      { width: width - 40 }
    )
    doc.text(`${i + 1} / ${pages.count}`, pageWidth - left - 40, doc.page.height - 32, {
      width: 40,
      align: 'right',
    })
  }

  doc.end()
})

module.exports = {
  renderOnlineExamPaperPdf,
}
