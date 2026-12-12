
const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const  userSchema= new Schema({
  FirstName: {
    type: String,
    required: true
  } ,
  LastName: {
    type: String,
    required: true
  } ,
  Email: {
    type: String,
    required: true,
  },
  Phone:{
    type: String,
    required: true,
  },
  Password:{
    type: String,
    require: true
  },
  UserName:{
    type: String,
    require: true
  },
  InstutionCode:{             // here we can store instution code
    type: String,
    require: true
  },
  UserType: {          // we can define type of user
    type: String,
    required: true
  },
  PermissionSet: {     // here we can assing permission level, we can assing multiple permission set using comma seperated
    type: String,
  },
  MemberId: {         // this field is used for storing employee Id or Student Id
    type: String,
    required: true
  },
  InstutionName: {         // this field is used for storing Instution Name
    type: String,
    required: true
  },
  SchoolGroupCode: {
    type: String,
    default: '',
  },
  Verified: {         // this field is used for storing employee Id or Student Id
    type: Boolean,
    required: true,
    default: false
  },
  Active: {
    type: Boolean,
    default: true
  },
  Department: {
    type: String,
  },
  Designation: {
    type: String,
  },
  JoiningDate: {
    type: Date,
  },
  Address: {
    type: String,
  },
  EmergencyContact: {
    type: String,
  },
  EmergencyPhone: {
    type: String,
  },
  Adhar: {
    type: String,
    required: false,
  },
  Avatar: {
    type: String,
  },
  LastLoginAt: {
    type: Date,
  },
  LastLoginIp: {
    type: String,
  },

},{timestamps: true});

// Email, phone, and username may repeat. Prefer MemberId lookup per school for students.
userSchema.index({ InstutionCode: 1, UserName: 1 })
userSchema.index({ InstutionCode: 1, MemberId: 1 })
userSchema.index({ Email: 1 })
userSchema.index({ Phone: 1 })

const User = mongoose.model('User', userSchema)

User.dropLegacyUniqueIndexes = async function dropLegacyUniqueIndexes() {
  try {
    const collection = mongoose.connection.collection('users')
    const indexes = await collection.indexes()
    for (const index of indexes) {
      const name = index?.name
      if (!name || name === '_id_' || !index.unique) continue
      try {
        await collection.dropIndex(name)
        console.info(`Dropped unique users index: ${name}`)
      } catch (error) {
        if (error?.codeName !== 'IndexNotFound') {
          console.warn(`Could not drop users index ${name}:`, error.message)
        }
      }
    }
  } catch (error) {
    console.warn('Could not inspect users indexes:', error.message)
  }
}

module.exports = User 