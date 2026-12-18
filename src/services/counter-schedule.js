const {
  addCalendarDays,
  dateKey,
  localTimeParts,
  zonedDateTime,
} = require('./time');

const DEFAULT_OPERATING_HOURS = { start: '09:00', end: '17:00' };
const DEFAULT_DAYS_OF_WEEK = [1, 2, 3, 4, 5];

function invalid(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function parseClock(value, field) {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    invalid(`${field} must use HH:mm 24-hour time`);
  }
  const [hour, minute] = value.split(':').map(Number);
  return hour * 60 + minute;
}

function normalizeSchedule(config = {}) {
  const operatingHours = config.operatingHours === undefined
    ? DEFAULT_OPERATING_HOURS
    : config.operatingHours;
  if (!operatingHours || typeof operatingHours !== 'object' || Array.isArray(operatingHours)) {
    invalid('operatingHours must contain start and end times');
  }
  const open = parseClock(operatingHours.start, 'operatingHours.start');
  const close = parseClock(operatingHours.end, 'operatingHours.end');
  if (close <= open) invalid('operatingHours.end must be after start');
  const slotDurationMinutes = config.slotDurationMinutes === undefined
    ? 30
    : config.slotDurationMinutes;
  if (!Number.isInteger(slotDurationMinutes)
    || slotDurationMinutes < 15 || slotDurationMinutes > 120 || slotDurationMinutes % 15 !== 0) {
    invalid('slotDurationMinutes must be a 15-minute increment between 15 and 120');
  }
  const daysOfWeek = config.daysOfWeek === undefined
    ? DEFAULT_DAYS_OF_WEEK
    : config.daysOfWeek;
  if (!Array.isArray(daysOfWeek) || daysOfWeek.length < 1 || daysOfWeek.length > 7
    || daysOfWeek.some((day) => !Number.isInteger(day) || day < 0 || day > 6)
    || new Set(daysOfWeek).size !== daysOfWeek.length) {
    invalid('daysOfWeek must contain unique weekday numbers from 0 to 6');
  }
  const breaks = config.breaks === undefined ? [] : config.breaks;
  if (!Array.isArray(breaks) || breaks.length > 10) invalid('breaks must be an array of at most 10 intervals');
  const normalizedBreaks = breaks.map((interval, index) => {
    if (!interval || typeof interval !== 'object' || Array.isArray(interval)) {
      invalid(`breaks[${index}] must contain start and end times`);
    }
    const start = parseClock(interval.start, `breaks[${index}].start`);
    const end = parseClock(interval.end, `breaks[${index}].end`);
    if (start >= end || start < open || end > close) {
      invalid(`breaks[${index}] must be within operating hours`);
    }
    return { start: interval.start, end: interval.end, startMinute: start, endMinute: end };
  }).sort((a, b) => a.startMinute - b.startMinute);
  for (let index = 1; index < normalizedBreaks.length; index += 1) {
    if (normalizedBreaks[index].startMinute < normalizedBreaks[index - 1].endMinute) {
      invalid('break intervals cannot overlap');
    }
  }
  return {
    operatingHours: { start: operatingHours.start, end: operatingHours.end },
    slotDurationMinutes,
    breaks: normalizedBreaks.map(({ start, end }) => ({ start, end })),
    daysOfWeek: [...daysOfWeek].sort((a, b) => a - b),
    open,
    close,
  };
}

function weekday(dateString) {
  const [year, month, day] = dateString.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function overlapsBreak(startMinute, endMinute, breaks) {
  return breaks.some((interval) => {
    const breakStart = parseClock(interval.start, 'breaks.start');
    const breakEnd = parseClock(interval.end, 'breaks.end');
    return startMinute < breakEnd && endMinute > breakStart;
  });
}

function isSlotAllowed(counter, date, timeZone = process.env.APP_TIMEZONE || 'UTC') {
  const schedule = normalizeSchedule(counter);
  const parts = localTimeParts(date, timeZone);
  const startMinute = parts.hour * 60 + parts.minute;
  const endMinute = startMinute + schedule.slotDurationMinutes;
  return parts.second === 0
    && date.getUTCMilliseconds() === 0
    && schedule.daysOfWeek.includes(weekday(parts.date))
    && startMinute >= schedule.open
    && endMinute <= schedule.close
    && (startMinute - schedule.open) % schedule.slotDurationMinutes === 0
    && !overlapsBreak(startMinute, endMinute, schedule.breaks);
}

function generateSlots(counter, from, until, timeZone = process.env.APP_TIMEZONE || 'UTC') {
  const schedule = normalizeSchedule(counter);
  const slots = new Map();
  for (
    let day = dateKey(from, timeZone);
    day <= dateKey(until, timeZone);
    day = addCalendarDays(day, 1)
  ) {
    if (!schedule.daysOfWeek.includes(weekday(day))) continue;
    for (
      let minute = schedule.open;
      minute + schedule.slotDurationMinutes <= schedule.close;
      minute += schedule.slotDurationMinutes
    ) {
      if (overlapsBreak(minute, minute + schedule.slotDurationMinutes, schedule.breaks)) continue;
      const slot = zonedDateTime(day, Math.floor(minute / 60), minute % 60, timeZone);
      if (slot >= from && slot < until) slots.set(slot.getTime(), slot);
    }
  }
  return [...slots.values()].sort((a, b) => a - b);
}

module.exports = {
  DEFAULT_DAYS_OF_WEEK,
  DEFAULT_OPERATING_HOURS,
  generateSlots,
  isSlotAllowed,
  normalizeSchedule,
};
