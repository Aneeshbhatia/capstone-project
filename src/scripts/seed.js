require('dotenv').config();
const { createHash } = require('crypto');
const mongoose = require('mongoose');
const Appointment = require('../models/Appointment');
const Counter = require('../models/Counter');
const Service = require('../models/Service');
const SlotReservation = require('../models/SlotReservation');
const Token = require('../models/Token');
const TokenSequence = require('../models/TokenSequence');
const { ensureAdminAccount } = require('../services/admin-bootstrap');
const { addCalendarDays, dateKey, getTimeZone, zonedDateTime } = require('../services/time');
const { generateSlots, normalizeSchedule } = require('../services/counter-schedule');
const { slotStartAt } = require('../services/appointment-capacity');

const serviceNames = [
  'General service',
  'Document verification',
  'Bill payment',
  'Account services',
  'Appointment consultation',
];

const counterSpecs = [
  {
    name: 'General Services',
    code: 'GEN',
    services: serviceNames,
    capacity: 2,
    avgServiceMinutes: 10,
    operatingHours: { start: '09:00', end: '17:00' },
    slotDurationMinutes: 30,
    breaks: [{ start: '12:00', end: '13:00' }],
    daysOfWeek: [1, 2, 3, 4, 5],
  },
  {
    name: 'Document Verification',
    code: 'DOC',
    services: ['Document verification'],
    capacity: 1,
    avgServiceMinutes: 15,
    operatingHours: { start: '09:00', end: '17:00' },
    slotDurationMinutes: 30,
    breaks: [{ start: '12:30', end: '13:00' }],
    daysOfWeek: [1, 2, 3, 4, 5],
  },
  {
    name: 'Payments',
    code: 'PAY',
    services: ['Bill payment'],
    capacity: 2,
    avgServiceMinutes: 8,
    operatingHours: { start: '08:30', end: '17:00' },
    slotDurationMinutes: 30,
    breaks: [{ start: '12:00', end: '12:30' }],
    daysOfWeek: [1, 2, 3, 4, 5, 6],
  },
  {
    name: 'Accounts',
    code: 'ACC',
    services: ['Account services', 'Appointment consultation'],
    capacity: 2,
    avgServiceMinutes: 12,
    operatingHours: { start: '09:00', end: '16:00' },
    slotDurationMinutes: 60,
    breaks: [{ start: '12:00', end: '13:00' }],
    daysOfWeek: [1, 2, 3, 4, 5],
  },
];

function stableCode(seedKey) {
  const hash = createHash('sha256').update(seedKey).digest('hex').slice(0, 32);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20)}`;
}

async function nextTokenNumber(counterId, day) {
  const query = { counterId, day };
  try {
    const sequence = await TokenSequence.findOneAndUpdate(
      query,
      { $inc: { value: 1 } },
      { new: true, upsert: true, setDefaultsOnInsert: true },
    );
    return sequence.value;
  } catch (error) {
    if (error.code !== 11000) throw error;
    const sequence = await TokenSequence.findOneAndUpdate(query, { $inc: { value: 1 } }, { new: true });
    return sequence.value;
  }
}

async function seedHistoricalTraffic(counters) {
  const timezone = getTimeZone();
  const today = dateKey(new Date(), timezone);
  for (let daysAgo = 1; daysAgo <= 30; daysAgo += 1) {
    const day = addCalendarDays(today, -daysAgo);
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    for (let counterIndex = 0; counterIndex < counters.length; counterIndex += 1) {
      const counter = counters[counterIndex];
      const schedule = normalizeSchedule(counter);
      if (!schedule.daysOfWeek.includes(weekday)) continue;
      const dayStart = zonedDateTime(day, 0, 0, timezone);
      const dayEnd = zonedDateTime(addCalendarDays(day, 1), 0, 0, timezone);
      const daySlots = generateSlots(counter, dayStart, dayEnd, timezone);
      if (!daySlots.length) continue;
      for (let serviceIndex = 0; serviceIndex < counter.services.length; serviceIndex += 1) {
        const service = counter.services[serviceIndex];
        const count = 2 + ((daysAgo + counterIndex + serviceIndex) % 4);
        for (let item = 0; item < count; item += 1) {
          const seedKey = `history:${counter.code}:${day}:${service}:${item}`;
          if (await Token.exists({ seedKey })) continue;
          const slotIndex = (item * 7 + daysAgo * 11 + serviceIndex * 13) % daySlots.length;
          const offsetMinutes = Math.min(item, schedule.slotDurationMinutes - 1);
          const createdAt = new Date(daySlots[slotIndex].getTime() + offsetMinutes * 60000);
          const average = counter.avgServiceMinutes;
          const startedAt = new Date(createdAt.getTime() + 2 * 60000);
          const completedAt = new Date(startedAt.getTime() + average * 60000);
          const tokenNumber = await nextTokenNumber(counter._id, day);
          await Token.updateOne(
            { seedKey },
            {
              $setOnInsert: {
                seedKey,
                publicCode: stableCode(seedKey),
                counterId: counter._id,
                tokenNumber,
                service,
                customerName: 'Demo visitor',
                userId: null,
                status: 'completed',
                createdAt,
                startedAt,
                completedAt,
              },
            },
            { upsert: true },
          );
        }
      }
    }
  }
}

async function seedAppointments(counters) {
  const now = new Date();
  const from = new Date(now.getTime() + 24 * 60 * 60000);
  const until = new Date(from.getTime() + 30 * 86400000);
  const timezone = getTimeZone();
  for (let index = 0; index < counters.length; index += 1) {
    const counter = counters[index];
    const schedule = normalizeSchedule(counter);
    const slots = generateSlots(counter, from, until, timezone);
    if (!slots.length) continue;
    const scheduledAt = slots[index % Math.min(slots.length, 5)];
    const reservationSlotStart = slotStartAt(
      scheduledAt,
      schedule.slotDurationMinutes,
      schedule.operatingHours,
      timezone,
    );
    const seedKey = `sample-appointment:${counter.code}`;
    await Appointment.updateOne(
      { seedKey },
      {
        $setOnInsert: {
          seedKey,
          publicCode: stableCode(seedKey),
          counterId: counter._id,
          service: counter.services[0],
          customerName: 'Demo appointment',
          userId: null,
          scheduledAt,
          slotDurationMinutes: schedule.slotDurationMinutes,
          reservationSlotStart,
          status: 'booked',
        },
      },
      { upsert: true },
    );
    const appointment = await Appointment.findOne({ seedKey }).lean();
    const slotStart = appointment.reservationSlotStart
      || slotStartAt(
        appointment.scheduledAt,
        schedule.slotDurationMinutes,
        schedule.operatingHours,
        timezone,
      );
    const reservationCount = await Appointment.countDocuments({
      counterId: counter._id,
      status: { $in: ['booked', 'checking_in', 'checked_in'] },
      $or: [
        { reservationSlotStart: slotStart },
        {
          reservationSlotStart: { $exists: false },
          scheduledAt: {
            $gte: slotStart,
            $lt: new Date(slotStart.getTime() + schedule.slotDurationMinutes * 60000),
          },
        },
      ],
    });
    await SlotReservation.updateOne(
      { counterId: counter._id, slotStart },
      {
        $max: { count: reservationCount },
        $setOnInsert: { counterId: counter._id, slotStart },
      },
      { upsert: true },
    );
  }
}

async function seed() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is required');
  await mongoose.connect(process.env.MONGODB_URI);
  await Promise.all([Token.init(), Appointment.init(), SlotReservation.init(), TokenSequence.init()]);
  for (const name of serviceNames) {
    await Service.updateOne({ name }, { $setOnInsert: { name, description: '' } }, { upsert: true });
  }
  const counters = [];
  for (const spec of counterSpecs) {
    normalizeSchedule(spec);
    await Counter.updateOne({ code: spec.code }, { $setOnInsert: spec }, { upsert: true });
    counters.push(await Counter.findOne({ code: spec.code }).lean());
  }
  await seedHistoricalTraffic(counters);
  await seedAppointments(counters);
  await ensureAdminAccount();
  console.log('Seed data is ready.');
}

seed()
  .catch((error) => {
    console.error('Unable to seed database:', error);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
