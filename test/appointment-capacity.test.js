const test = require('node:test');
const assert = require('node:assert/strict');
const Appointment = require('../src/models/Appointment');
const SlotReservation = require('../src/models/SlotReservation');
const { releaseCapacity, reserveCapacity } = require('../src/services/appointment-capacity');

test('slot reservations are atomic and cancellation releases capacity', async () => {
  const methods = {
    findOne: SlotReservation.findOne,
    create: SlotReservation.create,
    findOneAndUpdate: SlotReservation.findOneAndUpdate,
    updateOne: SlotReservation.updateOne,
    countDocuments: Appointment.countDocuments,
  };
  let reservation = null;
  SlotReservation.findOne = async () => (reservation && { ...reservation });
  SlotReservation.create = async (data) => {
    if (reservation) throw Object.assign(new Error('duplicate key'), { code: 11000 });
    reservation = { ...data };
    return reservation;
  };
  SlotReservation.findOneAndUpdate = async (filter, update) => {
    if (!reservation || !(reservation.count < filter.count.$lt)) return null;
    reservation.count += update.$inc.count;
    return { ...reservation };
  };
  SlotReservation.updateOne = async (filter, update) => {
    if (reservation && reservation.count > 0) reservation.count += update.$inc.count;
    return { modifiedCount: 1 };
  };
  Appointment.countDocuments = async () => 0;

  try {
    const counterId = '507f1f77bcf86cd799439011';
    const scheduledAt = new Date('2026-01-05T10:00:00Z');
    const attempts = await Promise.allSettled([
      reserveCapacity(counterId, scheduledAt, 1),
      reserveCapacity(counterId, scheduledAt, 1),
    ]);

    assert.equal(attempts.filter((attempt) => attempt.status === 'fulfilled').length, 1);
    assert.equal(attempts.filter((attempt) => attempt.status === 'rejected').length, 1);
    assert.equal(reservation.count, 1);

    await releaseCapacity(counterId, scheduledAt);
    assert.equal(reservation.count, 0);
    await reserveCapacity(counterId, scheduledAt, 1);
    assert.equal(reservation.count, 1);
  } finally {
    SlotReservation.findOne = methods.findOne;
    SlotReservation.create = methods.create;
    SlotReservation.findOneAndUpdate = methods.findOneAndUpdate;
    SlotReservation.updateOne = methods.updateOne;
    Appointment.countDocuments = methods.countDocuments;
  }
});
