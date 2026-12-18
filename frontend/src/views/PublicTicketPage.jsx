import React, { useCallback, useEffect, useState } from 'react';
import { request, formatDate } from '../lib/api.js';
import usePublicTicketSocket from '../hooks/usePublicTicketSocket.js';

export default function PublicTicketPage({ code }) {
  const [ticket, setTicket] = useState(null);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      setTicket(await request(`/public/tickets/${encodeURIComponent(code)}`));
      setError('');
    } catch (requestError) {
      setError(requestError.message);
    }
  }, [code]);

  const connected = usePublicTicketSocket(code, refresh);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 15000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  return <div className="auth-page"><section className="auth-card ticket-status-card">
    <a className="brand auth-brand" href="#"><span className="brand-mark"><span /></span><span>queuewise<span className="brand-period">.</span></span></a>
    <div className="eyebrow"><span className="eyebrow-dot" /> PUBLIC TICKET STATUS</div>
    {error ? <><h1>Ticket unavailable</h1><p className="auth-error">{error}</p><button className="subtle-button" type="button" onClick={refresh}>Try again</button></> : ticket ? <>
      <h1>{ticket.type === 'token' ? `Token #${ticket.tokenNumber}` : 'Your appointment'}</h1>
      <p className="auth-description">{ticket.service}</p>
      <div className="ticket-status-details">
        <strong className={`status-pill ${ticket.status}`}>{ticket.status.replace('_', ' ')}</strong>
        {ticket.counter?.name && <span>{ticket.counter.name}{ticket.counter.code ? ` · ${ticket.counter.code}` : ''}</span>}
        {ticket.queuePosition != null && <span>Queue position · {ticket.queuePosition}</span>}
        {ticket.waitMinutes != null && <span>Estimated wait · {ticket.waitMinutes} min</span>}
        {ticket.scheduledAt && <span>Scheduled · {formatDate(ticket.scheduledAt)}</span>}
      </div>
      <p className="auth-admin-note">{connected ? 'Live ticket updates are connected; periodic refresh remains active.' : 'Ticket status refreshes automatically while live updates are unavailable.'}</p>
    </> : <p className="auth-description">Loading ticket status…</p>}
  </section></div>;
}

