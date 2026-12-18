const SlotReservation = require('../models/SlotReservation');
const Appointment = require('../models/Appointment');
const {
  DEFAULT_OPERATING_HOURS,
  normalizeSchedule,
} = require('./counter-schedule');
const { getTimeZone, localTimeParts, zonedDateTime } = require('./time');

function slotStartAt(
  date,
  slotDurationMinutes = 30,
  operatingHours = DEFAULT_OPERATING_HOURS,
  timeZone = getTimeZone(),
) {
  const { date: localDate, hour, minute, second } = localTimeParts(date, timeZone);
  const schedule = normalizeSchedule({ operatingHours, slotDurationMinutes });
  const localMinute = hour * 60 + minute;
  const alignedMinute = localMinute < schedule.open
    ? schedule.open
    : schedule.open + Math.floor((localMinute - schedule.open) / slotDurationMinutes) * slotDurationMinutes;
  if (alignedMinute === localMinute && second === 0 && new Date(date).getUTCMilliseconds() === 0) {
    return new Date(date);
  }
  return zonedDateTime(localDate, Math.floor(alignedMinute / 60), alignedMinute % 60, timeZone);
}

async function reserveCapacity(
  counterId,
  scheduledAt,
  capacity,
  slotDurationMinutes = 30,
  operatingHours,
  timeZone = getTimeZone(),
) {
  const slotStart = slotStartAt(scheduledAt, slotDurationMinutes, operatingHours, timeZone);
  const key = { counterId, slotStart };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      let reservation = await SlotReservation.findOne(key);
      if (!reservation) {
        const existingCount = await Appointment.countDocuments({
          counterId,
          status: { $in: ['booked', 'checking_in', 'checked_in'] },
          $or: [
            { reservationSlotStart: slotStart },
            {
              reservationSlotStart: { $exists: false },
              scheduledAt: {
                $gte: slotStart,
                $lt: new Date(slotStart.getTime() + slotDurationMinutes * 60000),
              },
            },
          ],
        });
        try {
          await SlotReservation.create({ ...key, count: existingCount });
        } catch (error) {
          if (error.code !== 11000) throw error;
        }
      }
      reservation = await SlotReservation.findOneAndUpdate(
        { ...key, count: { $lt: capacity } },
        { $inc: { count: 1 } },
        { new: true },
      );
      if (reservation) return slotStart;
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
  }
  throw Object.assign(new Error('Selected slot is fully booked'), { status: 409 });
}

async function releaseCapacity(
  counterId,
  scheduledAt,
  slotDurationMinutes = 30,
  operatingHours,
  reservationSlotStart,
) {
  const slotStart = reservationSlotStart
    ? new Date(reservationSlotStart)
    : slotStartAt(scheduledAt, slotDurationMinutes, operatingHours);
  await SlotReservation.updateOne(
    { counterId, slotStart, count: { $gt: 0 } },
    { $inc: { count: -1 } },
  );
}

module.exports = { releaseCapacity, reserveCapacity, slotStartAt };
