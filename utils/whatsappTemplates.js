const nameOf = (key, fallback) => String(process.env[key] || fallback).trim() || fallback

const WHATSAPP_TEMPLATES = {
  school_notice: {
    env: 'WHATSAPP_TEMPLATE_SCHOOL_NOTICE',
    name: nameOf('WHATSAPP_TEMPLATE_SCHOOL_NOTICE', 'general_school_notification'),
    header: '{{1}}',
    body: 'Greetings from *{{1}}*. {{2}}\n\nFor any queries, please visit or contact the administration office.',
    fields: ['Header: subject', 'School name', 'Announcement message'],
  },
  leave_approval: {
    env: 'WHATSAPP_TEMPLATE_LEAVE',
    name: nameOf('WHATSAPP_TEMPLATE_LEAVE', 'teacher_leave_response'),
    body: 'Dear {{1}}, greetings from *{{2}}*. Your leave request from {{3}} to {{4}} has been *{{5}}* by {{6}}. Please check your staff portal for detailed status updates.',
    fields: ['Teacher name', 'School name', 'From date', 'To date', 'Approved or Rejected', 'Decided by'],
  },
  student_attendance: {
    env: 'WHATSAPP_TEMPLATE_STUDENT_ATTENDANCE',
    name: nameOf('WHATSAPP_TEMPLATE_STUDENT_ATTENDANCE', 'student_monthly_attendance'),
    body: 'Dear Parent, greetings from {{1}}. Here is the attendance summary for student {{2}} for the month of {{3}}: Total Working Days: {{4}}, Days Present: {{5}}, Days Absent: {{6}}. Overall Attendance: {{7}}%.',
    fields: ['School name', 'Student name', 'Month', 'Working days', 'Present', 'Absent', 'Attendance percent'],
  },
  salary_payment: {
    env: 'WHATSAPP_TEMPLATE_SALARY_PAYMENT',
    name: nameOf('WHATSAPP_TEMPLATE_SALARY_PAYMENT', 'teacher_salary_credit'),
    body: 'Dear {{1}}, greetings from {{2}}. Your net salary of ₹{{3}} for the month of {{4}} has been successfully credited. You can view and download your digital payslip directly from the staff portal.',
    fields: ['Teacher name', 'School name', 'Amount', 'Month'],
  },
  teacher_attendance: {
    env: 'WHATSAPP_TEMPLATE_TEACHER_ATTENDANCE',
    name: nameOf('WHATSAPP_TEMPLATE_TEACHER_ATTENDANCE', 'teacher_monthly_attendance'),
    body: 'Dear {{1}}, greetings from {{2}}. Your attendance summary for {{3}} is as follows: Total Working Days: {{4}}, Present: {{5}}, Absent: {{6}}, and Leaves Taken: {{7}}. Please check the staff ERP portal for full details.',
    fields: ['Teacher name', 'School name', 'Month', 'Working days', 'Present', 'Absent', 'Leave'],
  },
  exam_announcement: {
    env: 'WHATSAPP_TEMPLATE_EXAM',
    name: nameOf('WHATSAPP_TEMPLATE_EXAM', 'exam_notification'),
    body: 'Dear Parent, greetings from *{{1}}*. Please note that the {{2}} examinations for student {{3}} (Class: {{4}}) are scheduled to commence on {{5}}. Please ensure all outstanding fees are cleared prior to the exam dates.',
    fields: ['School name', 'Exam name', 'Student name', 'Class', 'Start date'],
  },
  exam_result: {
    env: 'WHATSAPP_TEMPLATE_EXAM_RESULT',
    name: nameOf('WHATSAPP_TEMPLATE_EXAM_RESULT', 'exam_result_published'),
    body: 'Dear Parent, greetings from *{{1}}.* The academic results for student {{2}} (Class: {{3}}) for the {{4}} have been declared. You can view the complete mark sheet by logging into the school student login portal.',
    fields: ['School name', 'Student name', 'Class', 'Exam name'],
  },
  fee_demand: {
    env: 'WHATSAPP_TEMPLATE_FEE_DEMAND',
    name: nameOf('WHATSAPP_TEMPLATE_FEE_DEMAND', 'fee_demand_slip'),
    body: 'Dear Parent, greetings from *{{1}}*. This is a formal fee demand for student {{2}} (Class: {{3}}).Reg No: {{4}}, Current Month Fee: *₹{{5}}*, Previous Outstanding: *₹{{6}}*, making the Total Due Amount: *₹{{7}}*. Please clear the dues by {{8}} to avoid late payment charges.',
    fields: ['School name', 'Student name', 'Class', 'Registration number', 'Current month fee', 'Previous outstanding', 'Total due', 'Due date'],
  },
  fee_payment: {
    env: 'WHATSAPP_TEMPLATE_FEE_PAYMENT',
    name: nameOf('WHATSAPP_TEMPLATE_FEE_PAYMENT', 'fee_paid_receipt'),
    body: 'Dear Parent, greetings from *{{1}}*. We have successfully received your payment of ₹{{2}} on {{3}} via {{4}} mode for student {{5}} - Reg. Number : {{6}}. Remaining Outstanding Amount: ₹{{7}}. Thank you for your payment!',
    fields: ['School name', 'Amount', 'Payment date', 'Payment mode', 'Student name', 'Registration number', 'Outstanding'],
  },
}

const templateList = () =>
  Object.entries(WHATSAPP_TEMPLATES).map(([key, item]) => ({
    key,
    name: item.name,
    header: item.header || '',
    body: item.body,
    fields: item.fields,
  }))

module.exports = { WHATSAPP_TEMPLATES, templateList }
