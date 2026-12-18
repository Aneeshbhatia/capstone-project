import React, { useCallback, useEffect, useState } from 'react';
import { request, formatTime } from '../lib/api.js';
import { Icon } from '../components/shared.jsx';
import useQueueSocket from '../hooks/useQueueSocket.js';

export default function PublicDisplayPage() {
  const [board, setBoard] = useState(null);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const result = await request('/display');
      if (!result || !Array.isArray(result.counters)) throw new Error('The public display returned an invalid response.');
      setBoard(result);
      setError('');
    } catch (requestError) {
      setError(requestError.message);
    } finally {
      setRefreshing(false);
    }
  }, []);
  const connected = useQueueSocket(refresh);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 10000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  return <main className="public-display">
    <header className="public-display-header">
      <a className="brand" href="/" aria-label="Queuewise home">
        <span className="brand-mark"><span /></span>
        <span>queuewise<span className="brand-period">.</span></span>
      </a>
      <div className={`public-display-live ${connected ? 'connected' : ''}`}><i /> {connected ? 'LIVE UPDATES' : 'WAITING ROOM'}</div>
      <div className="public-display-update">
        {board?.updatedAt ? `Updated ${formatTime(board.updatedAt)}` : 'Connecting…'}
        <button className="icon-button" type="button" onClick={refresh} disabled={refreshing} aria-label="Refresh waiting room" title="Refresh waiting room">
          <Icon name="refresh" size={16} />
        </button>
      </div>
    </header>
    <section className="public-display-content" aria-live="polite">
      <div className="public-display-title">
        <div className="eyebrow"><span className="eyebrow-dot" /> NOW SERVING</div>
        <h1>Waiting room</h1>
        <p>Watch the queue at each service counter. Please be ready when your number is called.</p>
      </div>
      {error
        ? <section className="public-display-message" role="alert">
          <h2>Waiting room unavailable</h2>
          <p>{error}</p>
          <button className="primary-button" type="button" onClick={refresh}>Try again</button>
        </section>
        : !board
          ? <section className="public-display-message" role="status"><span className="loading-spinner" /> Loading live queue…</section>
          : board.counters.length === 0
            ? <section className="public-display-message"><h2>No visitors are waiting</h2><p>Active tickets will appear here.</p></section>
            : <div className="public-display-counters">{board.counters.map((group) => (
              <article className="public-display-counter" key={group.counter.code}>
                <header className="public-display-counter-header">
                  <div><span className="panel-kicker">SERVICE COUNTER</span><h2>{group.counter.name}</h2></div>
                  <span className="public-display-counter-code">{group.counter.code}</span>
                </header>
                <section className="public-display-serving">
                  <div className="public-display-section-heading"><span className="status-pill serving"><i /> NOW SERVING</span><span>{group.serving.length}</span></div>
                  {group.serving.length
                    ? <div className="public-display-serving-list">{group.serving.map((ticket) => (
                      <div className="public-display-serving-ticket" key={`${group.counter.code}-${ticket.tokenNumber}`}>
                        <strong>#{ticket.tokenNumber}</strong><span>{ticket.service}</span>
                      </div>
                    ))}</div>
                    : <p className="public-display-empty">No number is being called right now.</p>}
                </section>
                <section className="public-display-waiting">
                  <div className="public-display-section-heading"><span>WAITING</span><span>{group.waiting.length}</span></div>
                  {group.waiting.length
                    ? <div className="public-display-waiting-list">{group.waiting.map((ticket) => (
                      <div className="public-display-waiting-ticket" key={`${group.counter.code}-${ticket.tokenNumber}`}>
                        <strong>#{ticket.tokenNumber}</strong>
                        <span>{ticket.service}</span>
                        <small>{ticket.waitMinutes == null ? 'Wait updating' : `~${ticket.waitMinutes} min`}</small>
                      </div>
                    ))}</div>
                    : <p className="public-display-empty">No one is waiting at this counter.</p>}
                </section>
              </article>
            ))}</div>}
      <p className="public-display-footnote">This board refreshes automatically every few seconds. Do not share your ticket QR code with others.</p>
    </section>
  </main>;
}
