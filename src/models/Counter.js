const mongoose = require('mongoose');

const counterSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 100 },
  code: { type: String, required: true, trim: true, uppercase: true, unique: true, maxlength: 20 },
  services: {
    type: [{ type: String, trim: true, maxlength: 100 }],
    default: [],
    set: (values) => {
      if (values === null || values === undefined) return [];
      if (!Array.isArray(values)) throw new mongoose.Error.CastError('Array', values, 'services');
      if (values.some((value) => typeof value !== 'string')) {
        throw new mongoose.Error.CastError('String[]', values, 'services');
      }
      return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
    },
  },
  capacity: { type: Number, min: 1, default: 1 },
  avgServiceMinutes: { type: Number, min: 1, default: 10 },
  operatingHours: {
    start: { type: String, default: '09:00' },
    end: { type: String, default: '17:00' },
  },
  slotDurationMinutes: {
    type: Number,
    min: 15,
    max: 120,
    default: 30,
    validate: { validator: (value) => value % 15 === 0, message: 'Slot duration must be a 15-minute increment' },
  },
  breaks: {
    type: [{
      _id: false,
      start: { type: String, required: true },
      end: { type: String, required: true },
    }],
    default: [],
  },
  daysOfWeek: { type: [{ type: Number, min: 0, max: 6 }], default: [1, 2, 3, 4, 5] },
  isActive: { type: Boolean, default: true },
}, { timestamps: true });

module.exports = mongoose.model('Counter', counterSchema);
