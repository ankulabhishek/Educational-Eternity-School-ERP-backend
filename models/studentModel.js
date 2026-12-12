const mongoose      = require('mongoose')
const { type } = require('os')

const Schema        = mongoose.Schema

const studentSchema = new Schema({
    Class:{
        type: String
    },
    Class_Code:{
        type: String
    },
    Section: {
        type: String
    },
    SectionCode: {
        type: String
    },
    InstutionCode: {
        type: String,
        required: true
    },
    Email: {
        type: String,
        required: true
    },
    Father_Name: {
        type: String
    },
    Mother_Name: {
        type: String
    },
    Contact_Number: {
        type: String
    },
    Secondary_Contact: {
        type: String
    },
    Address: {
        type: String
    },
    Performace_Update: {
        type: String
    },
    Exctracaricular_Activity: {
        type: Number
    },
    Attended_Classes: {   // 
        type: Number
    },
    Total_Classes: {
        type: Number
    },
    Password: {
        type: String
    },
    Registration_Number: {
        type: String,
        required: true,
        index: true,
    },
    State: {
        type: String,
        required: true
    },
    District: {
        type: String,
        required: true
    },
    Last_Name: {
        type: String,
        required: true
    },
    First_Name: {
        type: String,
        required: true
    },
    Adhar: {
        type: String,
        required: true,
        index: true,
    },
    APAAR_Id: {
        type: String,
        default: '',
        trim: true,
    },
    DOB: {
        type: String,
        required: true
    },
    Gender: {
        type: String,
        default: '',
        trim: true,
    },
    Category: {
        type: String,
        enum: ['SC', 'ST', 'OBC', 'General', ''],
        default: '',
    },
    Religion: {
        type: String,
        default: '',
        trim: true,
    },
     OutstandingAmount: {
        type: String,
        required: true
    },
    /** When true, Super Admin set Total due and automatic fee maths must not replace it. */
    OutstandingAmountManual: {
        type: Boolean,
        default: false,
    },
    /** Previous pending that is not already on a generated monthly bill. */
    OpeningBalance: {
        type: String,
    },
    /** When true, transport fee is billed for this student. */
    UsesTransport: {
        type: Boolean,
        default: false,
    },
    /** Route fee used instead of the class transport fee when this student is assigned. */
    TransportMonthlyFee: {
        type: String,
        default: '0',
    },
    /** Unused advance fee credit (partial month remainder) */
    AdvanceFeeCredit: {
        type: String,
        default: '0',
    },
    // Optional student photo stored in S3
    PhotoUrl: {
        type: String,
    },
    PhotoKey: {
        type: String,
    },
    PhotoMimeType: {
        type: String,
    },

    // Optional ID documents stored in S3
    // Aadhar front and back
    AdharFrontDocUrl: {
        type: String,
    },
    AdharFrontDocKey: {
        type: String,
    },
    AdharFrontDocMimeType: {
        type: String,
    },
    AdharBackDocUrl: {
        type: String,
    },
    AdharBackDocKey: {
        type: String,
    },
    AdharBackDocMimeType: {
        type: String,
    },

    PanDocUrl: {
        type: String,
    },
    PanDocKey: {
        type: String,
    },
    PanDocMimeType: {
        type: String,
    },

    OtherDocs: [
        {
            Name: { type: String },
            Url: { type: String },
            Key: { type: String },
            MimeType: { type: String },
            UploadedAt: { type: Date, default: Date.now }
        }
    ],
    
   Status: {
    type: Boolean,
    required: true
   }
},
{ timestamps: true }
);

studentSchema.index({ InstutionCode: 1, Registration_Number: 1 })
studentSchema.index({ InstutionCode: 1, Adhar: 1 })
studentSchema.index({ InstutionCode: 1, Email: 1 })

const Student = mongoose.model('Student', studentSchema)

Student.dropLegacyUniqueIndexes = async function dropLegacyUniqueIndexes() {
  try {
    const collection = mongoose.connection.collection('students')
    const indexes = await collection.indexes()
    for (const index of indexes) {
      const name = index?.name
      if (!name || name === '_id_' || !index.unique) continue
      try {
        await collection.dropIndex(name)
        console.info(`Dropped unique students index: ${name}`)
      } catch (error) {
        if (error?.codeName !== 'IndexNotFound') {
          console.warn(`Could not drop students index ${name}:`, error.message)
        }
      }
    }
  } catch (error) {
    console.warn('Could not inspect students indexes:', error.message)
  }
}

module.exports = Student 