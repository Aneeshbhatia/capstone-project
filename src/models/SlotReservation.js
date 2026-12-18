const mongoose = require('mongoose');

const slotReservationSchema = new mongoose.Schema({
  counterId: { type: mongoose.Schema.Types.ObjectId, ref: 'Counter', required: true },
  slotStart: { type: Date, required: true },
  count: { type: Number, min: 0, default: 0 },
});

slotReservationSchema.index({ counterId: 1, slotStart: 1 }, { unique: true });

module.exports = mongoose.model('SlotReservation', slotReservationSchema);
