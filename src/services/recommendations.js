const Appointment = require('../models/Appointment');
const Counter = require('../models/Counter');
const SlotReservation = require('../models/SlotReservation');
const Token = require('../models/Token');
const { slotStartAt } = require('./appointment-capacity');
const { averageServiceMinutes, estimateWait } = require('./queue-core');
const { generateSlots, normalizeSchedule } = require('./counter-schedule');
const {
  addCalendarDays,
  dateKey,
  getTimeZone,
  localHour,
  zonedDateTime,
} = require('./time');

const FORECAST_URL = (process.env.FORECAST_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
const LOOKAHEAD_MINUTES = 8 * 60;
const forecastCache = new Map();
const CACHE_TTL_MS = 5 * 60 * 1000;

function addMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * 60000);
}

async function historicalHourlyObservations(service, targetDate, timeZone = getTimeZone()) {
  const targetStart = zonedDateTime(targetDate, 0, 0, timeZone);
  const since = new Date(targetStart.getTime() - 31 * 86400000);
  const rows = await Token.aggregate([
    { $match: { service, createdAt: { $gte: since, $lt: targetStart } } },
    {
      $group: {
        _id: {
          day: {
            $dateToString: {
              format: '%Y-%m-%d',
              date: '$createdAt',
              timezone: timeZone,
            },
          },
          hour: { $hour: { date: '$createdAt', timezone: timeZone } },
        },
        count: { $sum: 1 },
      },
    },
  ]);
  const counts = new Map(rows.map((row) => [`${row._id.day}:${row._id.hour}`, row.count]));
  const history = [];
  for (let daysAgo = 1; daysAgo <= 30; daysAgo += 1) {
    const observedDate = addCalendarDays(targetDate, -daysAgo);
    for (let hour = 0; hour < 24; hour += 1) {
      history.push({ date: observedDate, hour, count: counts.get(`${observedDate}:${hour}`) || 0 });
    }
  }
  return history;
}

function fallbackForecast(history, targetDate) {
  const [targetYear, targetMonth, targetDay] = targetDate.split('-').map(Number);
  const targetTimestamp = Date.UTC(targetYear, targetMonth - 1, targetDay);
  const targetWeekday = new Date(targetTimestamp).getUTCDay();
  const forecast = new Map();
  for (let hour = 0; hour < 24; hour += 1) {
    const observations = history.filter((row) => row.hour === hour);
    let weightedTotal = 0;
    let weights = 0;
    for (const row of observations) {
      const age = Math.max(1, Math.round(
        (targetTimestamp - Date.parse(`${row.date}T00:00:00Z`)) / 86400000,
      ));
      const weekdayWeight = new Date(`${row.date}T12:00:00Z`).getUTCDay() === targetWeekday ? 2 : 1;
      const recencyWeight = age <= 7 ? 2 : 1;
      const weight = weekdayWeight * recencyWeight;
      weightedTotal += row.count * weight;
      weights += weight;
    }
    forecast.set(hour, weights ? weightedTotal / weights : 0);
  }
  return forecast;
}

async function pythonForecast(service, targetDate, history) {
  const response = await fetch(`${FORECAST_URL}/forecast`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ service, targetDate, history }),
    signal: AbortSignal.timeout(2500),
  });
  if (!response.ok) throw new Error(`Forecast service returned ${response.status}`);
  const data = await response.json();
  if (!data || !Array.isArray(data.forecast) || data.forecast.length !== 24
    || data.forecast.some((row) => !row || !Number.isInteger(row.hour)
      || row.hour < 0 || row.hour > 23
      || !Number.isFinite(row.expectedTokens) || row.expectedTokens < 0)
    || new Set(data.forecast.map((row) => row.hour)).size !== 24) {
    throw new Error('Forecast service returned an invalid response');
  }
  return new Map(data.forecast.map((row) => [row.hour, row.expectedTokens]));
}

async function forecastHourlyDemand(service, targetDate, timeZone = getTimeZone()) {
  const cacheKey = `${timeZone}:${service}:${targetDate}`;
  const cached = forecastCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { forecast: cached.forecast, source: cached.source };
  }
  const history = await historicalHourlyObservations(service, targetDate, timeZone);
  let forecast;
  let source;
  try {
    forecast = await pythonForecast(service, targetDate, history);
    source = 'python';
  } catch {
    forecast = fallbackForecast(history, targetDate);
    source = 'fallback';
  }
  for (const [key, value] of forecastCache) {
    if (value.expiresAt <= Date.now()) forecastCache.delete(key);
  }
  if (forecastCache.size >= 500) forecastCache.delete(forecastCache.keys().next().value);
  forecastCache.set(cacheKey, { forecast, source, expiresAt: Date.now() + CACHE_TTL_MS });
  return { forecast, source };
}

async function recommendSlots(service, from = new Date(), limit = 5) {
  if (typeof service !== 'string' || !service.trim()) {
    throw Object.assign(new Error('service is required'), { status: 400 });
  }
  if (!(from instanceof Date) || Number.isNaN(from.getTime())) {
    throw Object.assign(new Error('from must be a valid date'), { status: 400 });
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw Object.assign(new Error('limit must be between 1 and 50'), { status: 400 });
  }

  const timeZone = getTimeZone();
  const now = new Date();
  if (from > addMinutes(now, 30 * 86400000)) {
    throw Object.assign(new Error('from must be within the next 30 days'), { status: 400 });
  }
  const recommendationFrom = from > now ? from : now;
  const normalizedService = service.trim();
  const counters = await Counter.find({
    isActive: true,
    $or: [{ services: normalizedService }, { services: { $size: 0 } }],
  }).lean();
  if (!counters.length) return [];

  const horizonEnd = addMinutes(recommendationFrom, LOOKAHEAD_MINUTES);
  const counterSlots = new Map();
  const slots = [];
  for (const counter of counters) {
    const availableSlots = generateSlots(counter, recommendationFrom, horizonEnd, timeZone);
    counterSlots.set(String(counter._id), availableSlots);
    slots.push(...availableSlots);
  }
  if (!slots.length) return [];
  const firstSlot = new Date(Math.min(...slots.map((slot) => slot.getTime())));
  const lastSlot = new Date(Math.max(...slots.map((slot) => slot.getTime())));

  const dates = [];
  for (let day = dateKey(now, timeZone); day <= dateKey(horizonEnd, timeZone); day = addCalendarDays(day, 1)) {
    dates.push(day);
  }
  const forecasts = new Map(await Promise.all(dates.map(async (date) => [
    date,
    await forecastHourlyDemand(normalizedService, date, timeZone),
  ])));
  const maxDuration = Math.max(...counters.map((counter) => normalizeSchedule(counter).slotDurationMinutes));
  const reservationQueryStart = new Date(now.getTime() - maxDuration * 60000);
  const reservationQueryEnd = new Date(lastSlot.getTime() + maxDuration * 60000);
  const [appointments, reservedSlots] = await Promise.all([
    Appointment.find({
      counterId: { $in: counters.map((counter) => counter._id) },
      scheduledAt: {
        $gte: reservationQueryStart,
        $lt: new Date(lastSlot.getTime() + maxDuration * 60000),
      },
      status: { $in: ['booked', 'checking_in', 'checked_in'] },
    }).select('counterId scheduledAt slotDurationMinutes reservationSlotStart').lean(),
    SlotReservation.find({
      counterId: { $in: counters.map((counter) => counter._id) },
      slotStart: { $gte: reservationQueryStart, $lt: reservationQueryEnd },
    }).select('counterId slotStart count').lean(),
  ]);
  const reservations = new Map();
  const counterById = new Map(counters.map((counter) => [String(counter._id), counter]));
  const setReservationCount = (counterId, slotStart, count, additive = false) => {
    const counterKey = String(counterId);
    if (!reservations.has(counterKey)) reservations.set(counterKey, new Map());
    const byTime = reservations.get(counterKey);
    const time = new Date(slotStart).getTime();
    const previous = byTime.get(time) || 0;
    byTime.set(time, additive ? previous + count : Math.max(previous, count));
  };
  for (const appointment of appointments) {
    const counter = counterById.get(String(appointment.counterId));
    const duration = appointment.slotDurationMinutes || counter.slotDurationMinutes || 30;
    const storedSlotStart = appointment.reservationSlotStart || appointment.scheduledAt;
    const slotStart = slotStartAt(
      storedSlotStart,
      duration,
      counter.operatingHours,
      timeZone,
    );
    setReservationCount(appointment.counterId, slotStart, 1, true);
  }
  for (const reservation of reservedSlots) {
    setReservationCount(reservation.counterId, reservation.slotStart, reservation.count);
  }

  const candidates = [];
  for (const counter of counters) {
    const [average, current] = await Promise.all([
      averageServiceMinutes(counter, normalizedService, recommendationFrom),
      estimateWait(counter, normalizedService, now),
    ]);
    const duration = normalizeSchedule(counter).slotDurationMinutes;
    const counterReservations = reservations.get(String(counter._id)) || new Map();
    const reservationEvents = [...counterReservations.entries()]
      .filter(([timestamp]) => timestamp >= now.getTime())
      .sort((a, b) => a[0] - b[0]);
    let reservationIndex = 0;
    let projectedWorkload = current.waitMinutes * counter.capacity;
    let previousAt = now;
    for (const slot of counterSlots.get(String(counter._id))) {
      const forecastResult = forecasts.get(dateKey(slot, timeZone));
      const projectedArrivals = (forecastResult.forecast.get(localHour(slot, timeZone)) || 0)
        * duration / 60;
      while (previousAt < slot) {
        const segmentEnd = new Date(Math.min(
          slot.getTime(),
          previousAt.getTime() + duration * 60000,
        ));
        const elapsedMinutes = (segmentEnd - previousAt) / 60000;
        while (
          reservationIndex < reservationEvents.length
          && reservationEvents[reservationIndex][0] < segmentEnd.getTime()
        ) {
          projectedWorkload += reservationEvents[reservationIndex][1] * average;
          reservationIndex += 1;
        }
        const midpoint = addMinutes(previousAt, elapsedMinutes / 2);
        const midpointForecast = forecasts.get(dateKey(midpoint, timeZone)).forecast;
        const arrivals = (midpointForecast.get(localHour(midpoint, timeZone)) || 0)
          * elapsedMinutes / 60;
        projectedWorkload = Math.max(
          0,
          projectedWorkload - counter.capacity * elapsedMinutes,
        ) + arrivals * average;
        previousAt = segmentEnd;
      }
      const currentReservationSlot = slotStartAt(
        slot,
        duration,
        counter.operatingHours,
        timeZone,
      );
      const booked = counterReservations.get(currentReservationSlot.getTime()) || 0;
      if (booked >= counter.capacity) continue;
      candidates.push({
        counterId: counter._id.toString(),
        counterName: counter.name,
        counterCode: counter.code,
        slotAt: slot,
        waitMinutes: Math.max(0, Math.ceil(
          (projectedWorkload + booked * average) / counter.capacity,
        )),
        averageServiceMinutes: average,
        estimatedCrowd: Math.ceil(projectedArrivals),
        availableCapacity: counter.capacity - booked,
        slotDurationMinutes: duration,
        forecastDate: dateKey(slot, timeZone),
        forecastSource: forecastResult.source,
        reason: `${forecastResult.source === 'python' ? 'Python' : 'Historical fallback'} forecast for ${dateKey(slot, timeZone)} estimates about ${Math.round(projectedArrivals)} arrivals during this ${duration}-minute slot; ${booked} reservations are already counted in the wait estimate.`,
      });
    }
  }
  candidates.sort((a, b) => a.waitMinutes - b.waitMinutes || a.slotAt - b.slotAt);
  return candidates.slice(0, limit).map((candidate, index) => ({
    ...candidate,
    reason: `${index === 0 ? 'Lowest predicted wait' : 'Low predicted wait'} using live queue load. ${candidate.reason}`,
  }));
}

module.exports = {
  fallbackForecast,
  forecastHourlyDemand,
  historicalHourlyObservations,
  LOOKAHEAD_MINUTES,
  recommendSlots,
};
