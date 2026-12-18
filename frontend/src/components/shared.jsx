import React from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { formatDate, ticketUrl } from '../lib/api.js';

export function Icon({ name, size = 18 }) {
  const paths = {
    grid: <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>,
    queue: <><path d="M4 6h16M4 12h16M4 18h10" /><circle cx="19" cy="18" r="2" /></>,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></>,
    chart: <><path d="M4 19V5M4 19h17" /><path d="m7 15 4-4 3 2 6-7" /></>,
    users: <><circle cx="9" cy="8" r="3" /><path d="M3 20v-1a6 6 0 0 1 12 0v1M16 5a3 3 0 0 1 0 6M18 14a5 5 0 0 1 3 5v1" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    plus: <><path d="M12 5v14M5 12h14" /></>,
    refresh: <><path d="M20 7v5h-5M4 17v-5h5" /><path d="M5.5 9A7 7 0 0 1 18 6l2 6M4 12l2 6a7 7 0 0 0 12.5-3" /></>,
    arrow: <><path d="M5 12h14M13 6l6 6-6 6" /></>,
    check: <path d="m5 12 4 4L19 6" />,
    close: <><path d="m6 6 12 12M18 6 6 18" /></>,
    spark: <><path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z" /><path d="m19 16 .8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16Z" /></>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}

export function StatCard({ label, value, meta, icon, tone }) {
  return <article className="stat-card"><div className={`stat-icon ${tone}`}><Icon name={icon} /></div><div className="stat-content"><span>{label}</span><strong>{value}</strong><small>{meta}</small></div><span className={`stat-accent ${tone}`} /></article>;
}

export function PanelHeading({ kicker, title, detail, action }) {
  return <div className="panel-heading"><div><div className="panel-kicker">{kicker}</div><div className="panel-title-row"><h2>{title}</h2>{detail && <span className="panel-detail">{detail}</span>}</div></div>{action}</div>;
}

export function EmptyState({ title, text, action }) {
  return <div className="empty-state"><span className="empty-icon"><Icon name="spark" size={18} /></span><strong>{title}</strong><p>{text}</p>{action}</div>;
}

export function Toast({ notice, onDismiss }) {
  if (!notice) return null;
  return <div className={`toast ${notice.type}`} role={notice.type === 'error' ? 'alert' : 'status'}><span><Icon name={notice.type === 'success' ? 'check' : 'close'} size={17} /></span>{notice.text}<button onClick={onDismiss} aria-label="Dismiss notification"><Icon name="close" size={15} /></button></div>;
}

export function QRDialog({ ticket, titleId = 'qr-title', onClose, student = false }) {
  if (!ticket) return null;
  return <div className="qr-overlay" role="presentation" onClick={onClose}>
    <section className="qr-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(event) => event.stopPropagation()}>
      <button className="qr-close" aria-label="Close ticket" onClick={onClose}><Icon name="close" size={18} /></button>
      <span className="qr-dialog-icon"><Icon name="spark" /></span>
      <div className="panel-kicker">{ticket.type === 'token' ? 'QUEUE TICKET' : 'APPOINTMENT CONFIRMED'}</div>
      <h2 id={titleId}>{ticket.type === 'token' ? `Token #${ticket.tokenNumber}` : 'Your appointment is booked'}</h2>
      <p className="qr-service">{ticket.service}</p>
      <div className="qr-code-wrap"><QRCodeSVG value={ticketUrl(ticket.publicCode)} size={184} level="M" includeMargin /></div>
      <div className="qr-details">
        {ticket.status && <span>Status · {ticket.status.replace('_', ' ')}</span>}
        {ticket.counter?.name && <span>{student ? 'Counter · ' : ''}{ticket.counter.name}{ticket.counter.code ? ` · ${ticket.counter.code}` : ''}</span>}
        {ticket.queuePosition != null && <span>Queue position · {ticket.queuePosition}</span>}
        {ticket.waitMinutes != null && <span>Estimated wait · {ticket.waitMinutes} min</span>}
        {ticket.scheduledAt && <span>Scheduled · {formatDate(ticket.scheduledAt)}</span>}
        {ticket.status === 'completed' && <strong className="ticket-resolution-message">Your query has been resolved by staff.</strong>}
      </div>
      <p className="qr-caption">Scan to check ticket status. Your QR code does not include personal details.</p>
    </section>
  </div>;
}

export function SlotPicker({
  slots,
  loading,
  error,
  service,
  selectedSlot,
  onSelect,
  onBook,
  bookingSlotKey,
  bookDisabled = false,
  emptyText,
}) {
  if (loading) return <div className="recommendation-loading" role="status"><span className="loading-spinner" />Finding the best slots for {service}…</div>;
  if (error) return <EmptyState title="Recommendations unavailable" text={error} />;
  if (!slots.length) return <EmptyState title="No slots available" text={emptyText || 'Try another service or check back later.'} />;
  return <div className="slot-list">{slots.slice(0, 5).map((slot, index) => {
    const selected = selectedSlot?.counterId === slot.counterId && selectedSlot?.slotAt === slot.slotAt;
    const key = `${slot.counterId}-${slot.slotAt}`;
    const booking = bookingSlotKey === key;
    const forecastDate = slot.forecastDate && !Number.isNaN(new Date(slot.forecastDate).getTime())
      ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(slot.forecastDate))
      : '';
    return <div className="slot-option" key={key}>
      <button type="button" className={`slot-card ${selected ? 'selected' : ''}`} aria-pressed={selected} onClick={() => onSelect(slot)}>
        <span className={`slot-rank ${index === 0 ? 'best' : ''}`}>{index === 0 ? <Icon name="spark" size={14} /> : `0${index + 1}`}</span>
        <span className="slot-main">
          <strong>{new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(slot.slotAt))}</strong>
          <small>{slot.counterName} · {slot.counterCode}{slot.estimatedCrowd != null ? ` · ~${slot.estimatedCrowd} expected` : ''}</small>
          {slot.reason && <small className="slot-reason">{slot.reason}</small>}
          {slot.forecastSource && <small className="slot-forecast">{slot.forecastSource === 'python' ? 'Python forecast' : 'Fallback forecast'}{forecastDate ? ` · ${forecastDate}` : ''}</small>}
        </span>
        <span className="slot-wait"><strong>{slot.waitMinutes}<small> min</small></strong><small>est. wait</small></span>
        <span className="slot-select-icon"><Icon name="arrow" size={15} /></span>
      </button>
      {onBook && <button
        type="button"
        className="slot-book-button"
        disabled={bookDisabled}
        onClick={() => onBook(slot)}
      >{booking ? 'Booking…' : 'Book'}</button>}
    </div>;
  })}</div>;
}

export function ServiceSelect({ id, value, services, loading, error, onRetry, onChange, disabled = false }) {
  return <label htmlFor={id}>Service
    <select id={id} value={value} disabled={disabled || loading || services.length === 0} onChange={(event) => onChange(event.target.value)}>
      {!services.length && <option value="">{loading ? 'Loading services…' : 'No services available'}</option>}
      {services.map((service) => <option key={service._id || service.name} value={service.name}>{service.name}</option>)}
    </select>
    {error
      ? <small className="service-select-message error" role="alert">{error} <button type="button" onClick={onRetry}>Retry</button></small>
      : !loading && services.length === 0
        ? <small className="service-select-message">An administrator must add an active service before booking.</small>
        : null}
  </label>;
}

export function pageDescription(pathname) {
  const descriptions = {
    '/queue': 'Issue tokens and manage visitors waiting at your service counters.',
    '/recommendations': 'Compare quieter counters and time windows for each service.',
    '/appointments': 'Book appointments and check visitors in when they arrive.',
    '/analytics': 'Review service demand, completions, and no-show patterns.',
    '/services': 'Manage service options, staff accounts, and service counters.',
  };
  return descriptions[pathname] || 'Manage your service operations.';
}
