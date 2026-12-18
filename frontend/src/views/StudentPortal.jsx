import React, { useCallback, useEffect, useRef, useState } from 'react';
import { request, localDateTime, nextSlotDateTime, formatTime, formatDate } from '../lib/api.js';
import { Icon, PanelHeading, EmptyState, SlotPicker, QRDialog, ServiceSelect } from '../components/shared.jsx';
import useQueueSocket from '../hooks/useQueueSocket.js';
import useServiceCatalog from '../hooks/useServiceCatalog.js';

export default function StudentPortal({ auth, onSignOut }) {
  const [tokens, setTokens] = useState([]);
  const [appointments, setAppointments] = useState([]);
  const [loading, setLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState(null);
  const { services, loading: servicesLoading, error: servicesError, refresh: refreshServices } = useServiceCatalog();
  const [service, setService] = useState('');
  const [customerName, setCustomerName] = useState(auth.user.name);
  const [appointmentDate, setAppointmentDate] = useState(nextSlotDateTime(Date.now() + 60 * 60 * 1000));
  const [appointmentCounterId, setAppointmentCounterId] = useState('');
  const [reschedulingAppointment, setReschedulingAppointment] = useState(null);
  const [recommendations, setRecommendations] = useState([]);
  const [recommendationsLoading, setRecommendationsLoading] = useState(false);
  const [recommendationError, setRecommendationError] = useState('');
  const [selectedSlot, setSelectedSlot] = useState(null);
  const [busy, setBusy] = useState(false);
  const [bookingSlotKey, setBookingSlotKey] = useState('');
  const [error, setError] = useState('');
  const [ticket, setTicket] = useState(null);
  const [resolutionNotice, setResolutionNotice] = useState(null);
  const previousStatuses = useRef(null);
  const refreshRequestId = useRef(0);
  const recommendationRequestId = useRef(0);
  const [issuedQueuePositions, setIssuedQueuePositions] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('queuewise-positions') || '{}');
    } catch {
      return {};
    }
  });

  useEffect(() => {
    if (!services.some((item) => item.name === service)) setService(services[0]?.name || '');
  }, [services, service]);

  const refresh = useCallback(async () => {
    const requestId = ++refreshRequestId.current;
    try {
      const [tokensFromApi, nextAppointments] = await Promise.all([
        request('/me/tokens'),
        request('/me/appointments'),
      ]);
      const nextTokens = await Promise.all(tokensFromApi.map(async (item) => {
        const rememberedPosition = issuedQueuePositions[item._id];
        if (!item.publicCode || !['waiting', 'serving'].includes(item.status)) {
          return { ...item, queuePosition: item.queuePosition ?? rememberedPosition };
        }
        try {
          const live = await request(`/public/tickets/${encodeURIComponent(item.publicCode)}`);
          return {
            ...item,
            status: live.status,
            waitMinutes: live.waitMinutes ?? item.waitMinutes,
            queuePosition: live.queuePosition ?? item.queuePosition ?? rememberedPosition,
          };
        } catch {
          return { ...item, queuePosition: item.queuePosition ?? rememberedPosition };
        }
      }));
      if (requestId !== refreshRequestId.current) return;
      const currentStatuses = new Map([
        ...nextTokens.map((item) => [`token:${item._id}`, item.status]),
        ...nextAppointments.map((item) => [`appointment:${item._id}`, item.status]),
      ]);
      if (previousStatuses.current) {
        const calledToken = nextTokens.find((item) => (
          item.status === 'serving'
          && previousStatuses.current.get(`token:${item._id}`) !== 'serving'
        ));
        const resolvedToken = nextTokens.find((item) => (
          item.status === 'completed'
          && previousStatuses.current.get(`token:${item._id}`) !== 'completed'
        ));
        const resolvedAppointment = nextAppointments.find((item) => (
          item.status === 'completed'
          && previousStatuses.current.get(`appointment:${item._id}`) !== 'completed'
        ));
        if (calledToken) {
          setResolutionNotice({
            id: `turn:${calledToken._id}`,
            message: `It's your turn: token #${calledToken.tokenNumber} for ${calledToken.service} is being called.`,
          });
        } else if (resolvedToken) {
          setResolutionNotice({
            id: `token:${resolvedToken._id}`,
            message: `Your query for ${resolvedToken.service} has been resolved by staff.`,
          });
        } else if (resolvedAppointment) {
          setResolutionNotice({
            id: `appointment:${resolvedAppointment._id}`,
            message: `Your ${resolvedAppointment.service} appointment has been completed by staff.`,
          });
        }
      }
      previousStatuses.current = currentStatuses;
      setTokens(nextTokens);
      setAppointments(nextAppointments);
      setLastUpdated(new Date());
      setError('');
    } catch (requestError) {
      if (requestId === refreshRequestId.current) setError(requestError.message);
    } finally {
      if (requestId === refreshRequestId.current) setLoading(false);
    }
  }, [issuedQueuePositions]);

  const loadRecommendations = useCallback(async () => {
    const requestId = ++recommendationRequestId.current;
    if (!service) {
      setRecommendations([]);
      setRecommendationError('');
      setRecommendationsLoading(false);
      return;
    }
    setRecommendationsLoading(true);
    try {
      const rows = await request(`/recommendations?service=${encodeURIComponent(service)}&limit=5`);
      if (requestId !== recommendationRequestId.current) return;
      setRecommendations(rows);
      setRecommendationError('');
    } catch (requestError) {
      if (requestId !== recommendationRequestId.current) return;
      setRecommendations([]);
      setRecommendationError(requestError.message);
    } finally {
      if (requestId === recommendationRequestId.current) setRecommendationsLoading(false);
    }
  }, [service]);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 15000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    loadRecommendations();
  }, [loadRecommendations]);

  useQueueSocket(refresh);

  async function issueToken(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const nextTicket = await request('/tokens', {
        method: 'POST',
        body: JSON.stringify({ service, customerName: customerName.trim() }),
      });
      if (nextTicket.queuePosition != null) {
        setIssuedQueuePositions((current) => {
          const updated = { ...current, [nextTicket._id]: nextTicket.queuePosition };
          localStorage.setItem('queuewise-positions', JSON.stringify(updated));
          return updated;
        });
      }
      setTicket({ type: 'token', ...nextTicket });
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function bookAppointment(event, preferredSlot = null) {
    event?.preventDefault();
    const name = customerName.trim();
    const scheduledAt = preferredSlot ? preferredSlot.slotAt : appointmentDate;
    const counterId = preferredSlot?.counterId || appointmentCounterId;
    const scheduledDate = new Date(scheduledAt);
    if (!name) {
      setError('Enter your name before booking.');
      document.querySelector('#student-booking-form input')?.focus();
      return;
    }
    if (!service || !services.some((item) => item.name === service)) {
      setError('Choose an active service before booking.');
      return;
    }
    if (Number.isNaN(scheduledDate.getTime()) || scheduledDate <= new Date()) {
      setError('Choose an available future appointment time.');
      return;
    }
    if (reschedulingAppointment && service !== reschedulingAppointment.service) {
      setError('A rescheduled appointment must keep its original service.');
      return;
    }
    setBusy(true);
    setBookingSlotKey(preferredSlot ? `${preferredSlot.counterId}-${preferredSlot.slotAt}` : '');
    setError('');
    try {
      const appointment = await request('/appointments', {
        method: 'POST',
        body: JSON.stringify({
          service,
          customerName: name,
          scheduledAt: scheduledDate.toISOString(),
          ...(counterId ? { counterId } : {}),
        }),
      });
      if (reschedulingAppointment) {
        try {
          await request(`/appointments/${reschedulingAppointment._id}/cancel`, { method: 'POST' });
        } catch (cancelError) {
          try {
            await request(`/appointments/${appointment._id}/cancel`, { method: 'POST' });
          } catch {
            throw new Error(`The replacement was booked, but the original could not be cancelled. Please contact service staff. ${cancelError.message}`);
          }
          throw cancelError;
        }
      }
      setTicket({ type: 'appointment', ...appointment });
      setSelectedSlot(null);
      setAppointmentCounterId('');
      setReschedulingAppointment(null);
      await refresh();
      await loadRecommendations();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
      setBookingSlotKey('');
    }
  }

  function chooseSlot(slot) {
    setSelectedSlot(slot);
    setAppointmentDate(localDateTime(slot.slotAt));
    setAppointmentCounterId(slot.counterId);
  }

  function bookRecommendedSlot(slot) {
    setSelectedSlot(slot);
    setAppointmentDate(localDateTime(slot.slotAt));
    setAppointmentCounterId(slot.counterId);
    bookAppointment(null, slot);
  }

  function changeService(nextService) {
    if (reschedulingAppointment && nextService !== reschedulingAppointment.service) return;
    setService(nextService);
    setSelectedSlot(null);
    setAppointmentCounterId('');
  }

  function startReschedule(appointment) {
    setReschedulingAppointment(appointment);
    setService(appointment.service);
    setAppointmentDate(nextSlotDateTime(Date.now() + 60 * 60 * 1000));
    setAppointmentCounterId('');
    setSelectedSlot(null);
    document.getElementById('student-booking-form')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  async function cancelAppointment(appointment) {
    if (!window.confirm(`Cancel your ${appointment.service} appointment?`)) return;
    setBusy(true);
    setError('');
    try {
      await request(`/appointments/${appointment._id}/cancel`, { method: 'POST' });
      setResolutionNotice({
        id: `appointment-cancelled:${appointment._id}`,
        message: `Your ${appointment.service} appointment was cancelled.`,
      });
      await refresh();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  async function cancelToken(token) {
    if (!window.confirm(`Cancel your waiting token #${token.tokenNumber} for ${token.service}?`)) return;
    setBusy(true);
    setError('');
    try {
      await request(`/tokens/${token._id}/cancel`, { method: 'POST' });
      setResolutionNotice({
        id: `token-cancelled:${token._id}`,
        message: `Your waiting token #${token.tokenNumber} for ${token.service} was cancelled.`,
      });
      await refresh();
      await loadRecommendations();
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setBusy(false);
    }
  }

  const activeTickets = tokens.filter((item) => ['waiting', 'serving'].includes(item.status)).length;
  const upcomingAppointments = appointments.filter((item) => (
    ['booked', 'checked_in'].includes(item.status) && new Date(item.scheduledAt) >= new Date()
  )).length;

  return <div className="student-page">
    <header className="student-header">
      <a className="brand" href="#" onClick={(event) => event.preventDefault()}><span className="brand-mark"><span /></span><span>queuewise<span className="brand-period">.</span></span></a>
      <div className="student-account"><span className="student-avatar">{auth.user.name.slice(0, 1).toUpperCase()}</span><span className="student-account-name">{auth.user.name}<small>Student account</small></span><button className="subtle-button" onClick={onSignOut}>Sign out</button></div>
    </header>
    <main className="student-content">
      <section className="student-welcome">
        <div><div className="eyebrow"><span className="eyebrow-dot" /> STUDENT PORTAL</div><h1>Welcome, {auth.user.name.split(' ')[0]}</h1><p className="welcome-subtitle">Everything for your next visit, all in one place.</p></div>
        <div className="student-refresh"><span>{lastUpdated ? `Updated ${formatTime(lastUpdated)}` : 'Your visits at a glance'}</span><button className="subtle-button" onClick={refresh} disabled={loading}><Icon name="refresh" size={15} /> Refresh</button></div>
      </section>
      {error && <div className="student-error" role="alert">{error}</div>}
      <section className="student-summary" aria-label="Your activity summary">
        <article className="student-summary-card"><span className="student-summary-icon blue-icon"><Icon name="queue" /></span><div><strong>{activeTickets}</strong><span>Active tickets</span></div></article>
        <article className="student-summary-card"><span className="student-summary-icon violet-icon"><Icon name="calendar" /></span><div><strong>{upcomingAppointments}</strong><span>Upcoming visits</span></div></article>
        <article className="student-summary-card"><span className="student-summary-icon green-icon"><Icon name="check" /></span><div><strong>{tokens.length + appointments.length}</strong><span>Total bookings</span></div></article>
      </section>
      <section className="student-actions-grid">
      <section className="panel student-issue-panel">
        <div className="form-panel-title"><span className="form-icon blue-icon"><Icon name="plus" /></span><div><h2>Get a queue ticket</h2><p>We’ll assign the least busy counter for your service.</p></div></div>
        <form className="student-issue-form" onSubmit={issueToken}>
          <label>Your name<input value={customerName} maxLength={100} onChange={(event) => setCustomerName(event.target.value)} required /></label>
          <ServiceSelect id="student-token-service" value={service} services={services} loading={servicesLoading} error={servicesError} onRetry={refreshServices} onChange={changeService} disabled={Boolean(reschedulingAppointment)} />
          <button className="primary-button" type="submit" disabled={busy || !service}>{busy ? 'Issuing…' : 'Issue ticket'}</button>
        </form>
      </section>
      <section className="panel student-issue-panel">
        <div className="form-panel-title"><span className="form-icon violet-icon"><Icon name="calendar" /></span><div><h2>{reschedulingAppointment ? 'Reschedule appointment' : 'Book an appointment'}</h2><p>{reschedulingAppointment ? `Choose a new time for your ${reschedulingAppointment.service} visit.` : 'Choose a time and we’ll find an available counter.'}</p></div>
          {reschedulingAppointment && <button type="button" className="text-button" onClick={() => setReschedulingAppointment(null)}>Stop rescheduling</button>}
        </div>
        <div className="student-slot-picker">
          {servicesLoading
            ? <p className="management-loading" role="status">Loading the service catalog…</p>
            : servicesError
              ? <EmptyState title="Service catalog unavailable" text={servicesError} action={<button className="empty-action" onClick={refreshServices}>Retry</button>} />
              : services.length === 0
                ? <EmptyState title="No services configured" text="Ask an administrator to add an active service before booking." />
                : <SlotPicker
                  slots={recommendations}
                  loading={recommendationsLoading}
                  error={recommendationError}
                  service={service}
                  selectedSlot={selectedSlot}
                  onSelect={chooseSlot}
                  onBook={bookRecommendedSlot}
                  bookingSlotKey={bookingSlotKey}
                  bookDisabled={busy}
                />}
        </div>
        <form id="student-booking-form" className="student-issue-form student-appointment-form" onSubmit={bookAppointment}>
          <label>Your name<input value={customerName} maxLength={100} onChange={(event) => setCustomerName(event.target.value)} required /></label>
          <ServiceSelect id="student-booking-service" value={service} services={services} loading={servicesLoading} error={servicesError} onRetry={refreshServices} onChange={changeService} disabled={Boolean(reschedulingAppointment)} />
          <label>Date &amp; time<input type="datetime-local" step="1800" min={nextSlotDateTime(Date.now())} value={appointmentDate} onChange={(event) => {
            setAppointmentDate(event.target.value);
            setAppointmentCounterId('');
            setSelectedSlot(null);
          }} required /></label>
          {selectedSlot && <p className="preferred-counter-note">Preferred counter: <strong>{selectedSlot.counterName} · {selectedSlot.counterCode}</strong> · estimated wait {selectedSlot.waitMinutes} min</p>}
          <button className="secondary-button" type="submit" disabled={busy || !service}>{busy ? 'Please wait…' : reschedulingAppointment ? 'Confirm new time' : 'Book appointment'}</button>
        </form>
      </section>
      </section>
      <section className="panel student-list-panel">
        <PanelHeading kicker="YOUR ACCOUNT" title="My tickets" detail={`${tokens.length} ${tokens.length === 1 ? 'ticket' : 'tickets'}`} />
        {tokens.length ? <div className="student-ticket-list">{tokens.map((item) => <article className="student-ticket" key={item._id}>
          <span className={`token-badge ${item.status}`}>{String(item.tokenNumber).padStart(2, '0')}</span>
          <div className="student-ticket-copy"><strong>Token #{item.tokenNumber} · {item.service}</strong><span>{item.counterId?.name || 'Counter assigned'} · {formatDate(item.createdAt)}</span></div>
          <div className="student-ticket-status">
            <span className={`status-pill ${item.status}`}>{item.status.replace('_', ' ')}</span>
            {item.status === 'waiting' && item.queuePosition != null && <span className="student-resolution-copy">Position {item.queuePosition} in queue</span>}
            {['waiting', 'serving'].includes(item.status) && item.waitMinutes != null && <span className="student-resolution-copy">Live wait · {item.waitMinutes} min</span>}
            {item.status === 'serving' && <span className="student-resolution-copy">You're being called now</span>}
            {item.status === 'completed' && <span className="student-resolution-copy">Your query has been resolved.</span>}
          </div>
          <div className="appointment-self-service">
            <button className="small-action" onClick={() => setTicket({ type: 'token', ...item, counter: item.counterId })}>View ticket</button>
            {item.status === 'waiting' && <button type="button" className="small-action" disabled={busy} onClick={() => cancelToken(item)}>Cancel</button>}
          </div>
        </article>)}</div> : <EmptyState title={loading ? 'Loading tickets…' : 'No tickets yet'} text={loading ? 'Getting your latest activity.' : 'Your issued tickets will appear here with live status updates.'} />}
      </section>
      <section className="panel student-list-panel">
        <PanelHeading kicker="UPCOMING VISITS" title="My appointments" detail={`${appointments.length} appointments`} />
        {appointments.length ? <div className="student-ticket-list">{appointments.map((item) => <article className="student-ticket" key={item._id}>
          <span className="appointment-date"><strong>{new Intl.DateTimeFormat(undefined, { day: '2-digit' }).format(new Date(item.scheduledAt))}</strong><span>{new Intl.DateTimeFormat(undefined, { month: 'short' }).format(new Date(item.scheduledAt))}</span></span>
          <div className="student-ticket-copy"><strong>{item.service}</strong><span>{item.counterId?.name || 'Counter assigned'} · {formatDate(item.scheduledAt)}</span></div>
          <div className="student-ticket-status">
            <span className={`status-pill ${item.status}`}>{item.status.replace('_', ' ')}</span>
            {item.status === 'completed' && <span className="student-resolution-copy">Your appointment is complete.</span>}
          </div>
          {item.publicCode && <button className="small-action" onClick={() => setTicket({ type: 'appointment', ...item, counter: item.counterId })}>View ticket</button>}
          {item.status === 'booked' && <div className="appointment-self-service">
            <button type="button" className="small-action" disabled={busy} onClick={() => startReschedule(item)}>Reschedule</button>
            <button type="button" className="small-action" disabled={busy} onClick={() => cancelAppointment(item)}>Cancel</button>
          </div>}
        </article>)}</div> : <EmptyState title={loading ? 'Loading appointments…' : 'No appointments yet'} text={loading ? 'Getting your latest activity.' : 'Appointments made with your account will appear here.'} />}
      </section>
    </main>
    {resolutionNotice && <div className="student-resolution-banner" role="status">
      <span className="student-resolution-icon"><Icon name="check" size={17} /></span>
      <span>{resolutionNotice.message}</span>
      <button type="button" aria-label="Dismiss update" onClick={() => setResolutionNotice(null)}><Icon name="close" size={15} /></button>
    </div>}
    {ticket && <QRDialog ticket={ticket} onClose={() => setTicket(null)} student />}
  </div>;
}

