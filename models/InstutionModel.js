const mongoose      = require('mongoose')
const { type } = require('os')

const Schema        = mongoose.Schema

const instutionSchema = new Schema({
    Instution_Id:{
        type: String,
        unique: true
    },
    Instution_Name:{
        type: String
    },
    ChairMan_Name:{
        type: String
    },
    Registration_Id: {
        type: String,
    },
    Affiliation: {
        type: String
    },
    Contact_Number: {
        type: String,
        unique: true
    },
    Secondary_Contact: {
        type: String
    },
    Address: {
        type: String
    },
    instution_Type: {
        type: String
    },
    Director_Name: {
        type: String
    },
    Registar_Name: {
        type: String
    },
    State: {
        type: String,
        required: true
    },
    District: {
        type: String,
        required: true
    },
    Email: {
        type: String,
        required: true,
        unique: true
    },
    Management_Member: {
        type: Array,
        required: true
    },
    Url: {
        type: String,
        required: true,
        unique: true
    },
    
   Status: {
    type: Boolean,
    required: true
},
    Features: {
        teacherAttendance: { type: Boolean, default: false },
        leave: { type: Boolean, default: false },
        transport: { type: Boolean, default: false },
        hostel: { type: Boolean, default: false },
        store: { type: Boolean, default: false },
        assignment: { type: Boolean, default: false },
        onlineExam: { type: Boolean, default: false },
        library: { type: Boolean, default: false },
        whatsappNotice: { type: Boolean, default: false },
        whatsappExamNotice: { type: Boolean, default: false },
        whatsappExamResult: { type: Boolean, default: false },
        whatsappFeeDemand: { type: Boolean, default: false },
        whatsappFeeReceipt: { type: Boolean, default: false },
        whatsappStudentAttendance: { type: Boolean, default: false },
        whatsappTeacherAttendance: { type: Boolean, default: false },
        whatsappSalary: { type: Boolean, default: false },
        whatsappLeave: { type: Boolean, default: false },
    },
    // Allowance per WhatsApp button. Missing key means no limit. Saving a number resets used.
    WhatsAppClickLimits: { type: Schema.Types.Mixed, default: {} },
    WhatsAppClickUsed: { type: Schema.Types.Mixed, default: {} },
    WebAccessBlocked: { type: Boolean, default: false },
    MobileAccessBlocked: { type: Boolean, default: false },
},
{timestamps:true}
)

instutionSchema.index({ Instution_Id: 1, Registration_Id: 1}, { unique: true });

const Student = mongoose.model('Instution',instutionSchema)

module.exports = Student; 