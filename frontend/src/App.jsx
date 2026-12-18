import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { request, requestWithHeaders, localDateTime, nextSlotDateTime, formatTime, formatDate } from './lib/api.js';
import { useAuth } from './context/AuthContext.jsx';
import useQueueSocket from './hooks/useQueueSocket.js';
import useServiceCatalog from './hooks/useServiceCatalog.js';
import { Icon, StatCard, PanelHeading, EmptyState, Toast, QRDialog, SlotPicker, ServiceSelect, pageDescription } from './components/shared.jsx';
import AuthScreen from './views/AuthScreen.jsx';
import AdminManagement from './views/AdminManagement.jsx';
import CounterManager from './views/CounterManager.jsx';
import StudentPortal from './views/StudentPortal.jsx';
import PublicTicketPage from './views/PublicTicketPage.jsx';

function dateInputValue(date) {
  const value = new Date(date);
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function setInclusiveDateParams(params, from, to) {
  if (from) params.set('from', new Date(`${from}T00:00:00`).toISOString());
  if (to) {
    const end = new Date(`${to}T00:00:00`);
    end.setDate(end.getDate() + 1);
    params.set('to', end.toISOString());
  }
}

function csvCell(value) {
  const text = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return `"${safe.replace(/"/g, '""')}"`;
}

function App() {
  const { session, checkingSession, sessionError, verifySession, signIn, signOut } = useAuth();
  const ticketCode = new URLSearchParams(window.location.search).get('ticket');

  if (ticketCode) return <PublicTicketPage code={ticketCode} />;
  if (checkingSession) return <div className="auth-page"><div className="auth-card">Checking your account...</div></div>;
  if (!session) {
    if (sessionError.startsWith('Your session expired') || sessionError.startsWith('Signed out locally')) {
      return <AuthScreen onAuthenticated={signIn} initialMessage={sessionError} />;
    }
    return sessionError
      ? <div className="auth-page"><div className="auth-card"><h1>Can't connect</h1><p>{sessionError}</p><button className="primary-button full-width" onClick={verifySession}>Try again</button></div></div>
      : <AuthScreen onAuthenticated={signIn} />;
  }
  if (['admin', 'staff'].includes(session.user.role)) return <Dashboard auth={session} onSignOut={signOut} />;
  return <StudentPortal auth={session} onSignOut={signOut} />;
}

function Dashboard({ auth, onSignOut }) {
  const isAdmin = auth.user.role === 'admin';
  const [counters, setCounters] = useState([]);
  const [board, setBoard] = useState([]);
  const [appointments, setAppointments] = useState([]);
  const [appointmentFilter, setAppointmentFilter] = useState({ status: '', from: '', to: '' });
  const [appliedAppointmentFilter, setAppliedAppointmentFilter] = useState({ status: '', from: '', to: '' });
  const [appointmentsPage, setAppointmentsPage] = useState(1);
  const [appointmentsPagination, setAppointmentsPagination] = useState({ page: 1, limit: 25, total: 0 });
  const [appointmentsLoading, setAppointmentsLoading] = useState(false);
  const [adminTokens, setAdminTokens] = useState([]);
  const [tokenFilter, setTokenFilter] = useState({ code: '', status: '', from: '', to: '' });
  const [appliedTokenFilter, setAppliedTokenFilter] = useState({ code: '', status: '', from: '', to: '' });
  const [tokenPage, setTokenPage] = useState(1);
  const [tokenPagination, setTokenPagination] = useState({ page: 1, limit: 25, total: 0 });
  const [tokenLoading, setTokenLoading] = useState(false);
  const [analytics, setAnalytics] = useState(null);
  const [analyticsRange, setAnalyticsRange] = useState(() => {
    const to = dateInputValue(new Date());
    const fromDate = new Date();
    fromDate.setDate(fromDate.getDate() - 6);
    return { from: dateInputValue(fromDate), to };
  });
  const [appliedAnalyticsRange, setAppliedAnalyticsRange] = useState(() => {
    const to = dateInputValue(new Date());
    const fromDate = new Date();
    fromDate.setDate(fromDate.getDate() - 6);
    return { from: dateInputValue(fromDate), to };
  });
  const [analyticsLoading, setAnalyticsLoading] = useState(false);
  const [analyticsError, setAnalyticsError] = useState('');
  const { services, loading: servicesLoading, error: servicesError, refresh: refreshServices } = useServiceCatalog();
  const [recommendations, setRecommendations] = useState([]);
  const [recommendationsLoading, setRecommendationsLoading] = useState(false);
  const [recommendationError, setRecommendationError] = useState('');
  const [service, setService] = useState('');
  const [busy, setBusy] = useState(false);
  const [bookingSlotKey, setBookingSlotKey] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [notice, setNotice] = useState(null);
  const [ticketReceipt, setTicketReceipt] = useState(null);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const activePage = {
    '/': 'Overview',
    '/queue': 'Live queue',
    '/recommendations': 'Recommended slots',
    '/appointments': 'Appointments',
    '/analytics': 'Analytics',
    '/services': 'Services, staff & counters',
    '/admin/tokens': 'Token registry',
  }[pathname] || 'Overview';
  const isOverview = pathname === '/';
  const [tokenForm, setTokenForm] = useState({ customerName: '', counterId: '' });
  const [appointmentForm, setAppointmentForm] = useState({
    customerName: '',
    scheduledAt: nextSlotDateTime(Date.now() + 60 * 60 * 1000),
    counterId: '',
  });
  const [selectedSlot, setSelectedSlot] = useState(null);
  const dashboardRequestId = useRef(0);
  const recommendationRequestId = useRef(0);
  const analyticsRequestId = useRef(0);
  const tokenRequestId = useRef(0);
  const appointmentsRequestId = useRef(0);

  const serviceOptions = useMemo(() => services.map((item) => item.name), [services]);
  useEffect(() => {
    if (!serviceOptions.includes(service)) setService(serviceOptions[0] || '');
  }, [serviceOptions, service]);
  const serviceCounters = useMemo(() => counters.filter((counter) => (
    counter.isActive && (!counter.services?.length || counter.services.includes(service))
  )), [counters, service]);

  const refresh = useCallback(async () => {
    const requestId = ++dashboardRequestId.current;
    setRefreshing(true);
    try {
      const [nextBoard, nextAppointments, nextCounters] = await Promise.all([
        request('/board'),
        pathname === '/appointments' ? Promise.resolve(null) : request('/appointments?limit=8'),
        isAdmin ? request('/counters') : Promise.resolve(null),
      ]);
      if (requestId !== dashboardRequestId.current) return;
      setCounters(nextCounters || nextBoard.map((group) => ({ ...group.counter, isActive: true })));
      setBoard(nextBoard);
      if (nextAppointments) setAppointments(nextAppointments);
      setLastUpdated(new Date());
    } catch (error) {
      if (requestId === dashboardRequestId.current) {
        setNotice({ type: 'error', text: error.message });
      }
    } finally {
      if (requestId === dashboardRequestId.current) setRefreshing(false);
    }
  }, [isAdmin, pathname]);

  const loadAnalytics = useCallback(async (range = appliedAnalyticsRange) => {
    if (!isAdmin) return;
    if (!range.from || !range.to || range.from > range.to) {
      setAnalyticsError('Choose a valid date range.');
      return;
    }
    const params = new URLSearchParams();
    setInclusiveDateParams(params, range.from, range.to);
    const requestId = ++analyticsRequestId.current;
    setAnalyticsLoading(true);
    setAnalyticsError('');
    try {
      const result = await request(`/analytics?${params}`);
      if (requestId === analyticsRequestId.current) setAnalytics(result);
    } catch (error) {
      if (requestId === analyticsRequestId.current) setAnalyticsError(error.message);
    } finally {
      if (requestId === analyticsRequestId.current) setAnalyticsLoading(false);
    }
  }, [appliedAnalyticsRange, isAdmin]);

  const loadAdminTokens = useCallback(async (page = tokenPage, filters = appliedTokenFilter) => {
    const params = new URLSearchParams({ limit: '25', page: String(page) });
    if (filters.code.trim()) params.set('code', filters.code.trim());
    if (filters.status) params.set('status', filters.status);
    setInclusiveDateParams(params, filters.from, filters.to);
    const requestId = ++tokenRequestId.current;
    setTokenLoading(true);
    try {
      const result = await requestWithHeaders(`/admin/tokens?${params}`);
      if (requestId === tokenRequestId.current) {
        const total = Number(result.headers.get('X-Total-Count') || result.data.length);
        const limit = Number(result.headers.get('X-Limit') || 25);
        const pageCount = Math.max(1, Math.ceil(total / limit));
        if (page > pageCount) {
          setTokenPage(pageCount);
          return;
        }
        setAdminTokens(result.data);
        setTokenPagination({
          page: Number(result.headers.get('X-Page') || page),
          limit,
          total,
        });
      }
    } catch (error) {
      if (requestId === tokenRequestId.current) setNotice({ type: 'error', text: error.message });
    } finally {
      if (requestId === tokenRequestId.current) setTokenLoading(false);
    }
  }, [appliedTokenFilter, tokenPage]);

  const loadAppointments = useCallback(async (
    page = appointmentsPage,
    filters = appliedAppointmentFilter,
  ) => {
    const params = new URLSearchParams({ limit: '25', page: String(page) });
    if (filters.status) params.set('status', filters.status);
    setInclusiveDateParams(params, filters.from, filters.to);
    const requestId = ++appointmentsRequestId.current;
    setAppointmentsLoading(true);
    try {
      const result = await requestWithHeaders(`/appointments?${params}`);
      if (requestId !== appointmentsRequestId.current) return;
      const total = Number(result.headers.get('X-Total-Count') || result.data.length);
      const limit = Number(result.headers.get('X-Limit') || 25);
      const pageCount = Math.max(1, Math.ceil(total / limit));
      if (page > pageCount) {
        setAppointmentsPage(pageCount);
        return;
      }
      setAppointments(result.data);
      setAppointmentsPagination({
        page: Number(result.headers.get('X-Page') || page),
        limit,
        total,
      });
    } catch (error) {
      if (requestId === appointmentsRequestId.current) {
        setNotice({ type: 'error', text: error.message });
      }
    } finally {
      if (requestId === appointmentsRequestId.current) setAppointmentsLoading(false);
    }
  }, [appliedAppointmentFilter, appointmentsPage]);

  const loadRecommendations = useCallback(async () => {
    const requestId = ++recommendationRequestId.current;
    if (!service) {
      setRecommendations([]);
      setRecommendationError('');
      setRecommendationsLoading(false);
      return;
    }
    setRecommendationsLoading(true);
    setRecommendations([]);
    try {
      const rows = await request(`/recommendations?service=${encodeURIComponent(service)}&limit=5`);
      if (requestId !== recommendationRequestId.current) return;
      setRecommendations(rows);
      setRecommendationError('');
    } catch (error) {
      if (requestId !== recommendationRequestId.current) return;
      setRecommendationError(error.message);
      setNotice({ type: 'error', text: error.message });
      setRecommendations([]);
    } finally {
      if (requestId === recommendationRequestId.current) setRecommendationsLoading(false);
    }
  }, [service]);

  useEffect(() => {
    if (!isAdmin || pathname !== '/admin/tokens') return undefined;
    loadAdminTokens();
    const interval = window.setInterval(loadAdminTokens, 20000);
    return () => window.clearInterval(interval);
  }, [isAdmin, pathname, loadAdminTokens]);

  useEffect(() => {
    if (!isAdmin) return;
    loadAnalytics();
  }, [isAdmin, loadAnalytics]);

  const refreshDashboard = useCallback(() => {
    refresh();
    refreshServices();
    loadRecommendations();
    loadAnalytics();
    if (isAdmin && pathname === '/admin/tokens') loadAdminTokens();
    if (pathname === '/appointments') loadAppointments();
  }, [
    isAdmin,
    loadAppointments,
    loadAdminTokens,
    loadAnalytics,
    loadRecommendations,
    pathname,
    refresh,
    refreshServices,
  ]);

  const connected = useQueueSocket(refreshDashboard);

  useEffect(() => {
    refreshDashboard();
    const interval = window.setInterval(refreshDashboard, 20000);
    return () => window.clearInterval(interval);
  }, [refreshDashboard]);

  useEffect(() => {
    if (!notice) return undefined;
    const timeout = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  const queueRows = useMemo(() => board.flatMap((group) => [
    ...group.serving.map((token) => ({ ...token, counter: group.counter })),
    ...group.waiting.map((token) => ({ ...token, counter: group.counter })),
  ]), [board]);
  const waitingCount = board.reduce((sum, group) => sum + group.waiting.length, 0);
  const servingCount = board.reduce((sum, group) => sum + group.serving.length, 0);
  const activeCounterCount = counters.filter((counter) => counter.isActive).length;
  const noShowRate = analytics ? `${Math.round((analytics.noShowRate || 0) * 100)}%` : '—';
  const averageWait = recommendations[0]?.waitMinutes;
  const forecastSource = recommendations[0]?.forecastSource;

  async function submitToken(event) {
    event.preventDefault();
    setBusy(true);
    try {
      const token = await request('/tokens', {
        method: 'POST',
        body: JSON.stringify({
          service,
          customerName: tokenForm.customerName,
          ...(tokenForm.counterId ? { counterId: tokenForm.counterId } : {}),
        }),
      });
      setTicketReceipt({
        type: 'token',
        tokenNumber: token.tokenNumber,
        service: token.service,
        publicCode: token.publicCode,
        waitMinutes: token.waitMinutes,
        queuePosition: token.queuePosition,
        counter: token.counter || counters.find((counter) => counter._id === token.counterId),
      });
      setNotice({ type: 'success', text: `Token #${token.tokenNumber} issued · estimated wait ${token.waitMinutes} min` });
      setTokenForm({ customerName: '', counterId: '' });
      await refresh();
      await loadRecommendations();
    } catch (error) {
      setNotice({ type: 'error', text: error.message });
    } finally {
      setBusy(false);
    }
  }

  async function updateToken(token, status) {
    try {
      await request(`/tokens/${token._id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setNotice({ type: 'success', text: status === 'serving' ? `Token #${token.tokenNumber} is now serving` : `Token #${token.tokenNumber} completed` });
      await refresh();
      if (pathname === '/admin/tokens') await loadAdminTokens();
      await loadRecommendations();
    } catch (error) {
      setNotice({ type: 'error', text: error.message });
    }
  }

  async function bookAppointment(event, preferredSlot = null) {
    event?.preventDefault();
    const customerName = appointmentForm.customerName.trim();
    const scheduledAt = preferredSlot ? preferredSlot.slotAt : appointmentForm.scheduledAt;
    const counterId = preferredSlot?.counterId || appointmentForm.counterId;
    const scheduledDate = new Date(scheduledAt);
    if (!customerName) {
      setNotice({ type: 'error', text: 'Enter a visitor name before booking.' });
      document.querySelector('#booking-form input')?.focus();
      return;
    }
    if (!service || !serviceOptions.includes(service)) {
      setNotice({ type: 'error', text: 'Choose an active service before booking.' });
      return;
    }
    if (Number.isNaN(scheduledDate.getTime()) || scheduledDate <= new Date()) {
      setNotice({ type: 'error', text: 'Choose an available future appointment time.' });
      return;
    }
    setBusy(true);
    setBookingSlotKey(preferredSlot ? `${preferredSlot.counterId}-${preferredSlot.slotAt}` : '');
    try {
      const appointment = await request('/appointments', {
        method: 'POST',
        body: JSON.stringify({
          service,
          customerName,
          scheduledAt: scheduledDate.toISOString(),
          ...(counterId ? { counterId } : {}),
        }),
      });
      setTicketReceipt(appointment);
      setNotice({ type: 'success', text: `Appointment booked for ${formatDate(appointment.scheduledAt)}` });
      setAppointmentForm((form) => ({ ...form, customerName: '', counterId: '' }));
      setSelectedSlot(null);
      await refresh();
      if (pathname === '/appointments') await loadAppointments();
      await loadRecommendations();
    } catch (error) {
      setNotice({ type: 'error', text: error.message });
    } finally {
      setBusy(false);
      setBookingSlotKey('');
    }
  }

  async function createCounter(values) {
    setBusy(true);
    try {
      const created = await request('/counters', {
        method: 'POST',
        body: JSON.stringify({
          name: values.name,
          code: values.code,
          services: values.services,
          capacity: values.capacity,
          avgServiceMinutes: values.avgServiceMinutes,
        }),
      });
      try {
        await request(`/counters/${created._id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            operatingHours: values.operatingHours,
            daysOfWeek: values.daysOfWeek,
            breaks: values.breaks,
            slotDurationMinutes: values.slotDurationMinutes,
            isActive: values.isActive,
          }),
        });
        setNotice({ type: 'success', text: `${values.name} is ready to serve` });
      } catch (scheduleError) {
        setNotice({ type: 'error', text: `${values.name} was created, but its schedule could not be saved: ${scheduleError.message}` });
      }
      await refresh();
      await loadRecommendations();
      return created;
    } catch (error) {
      throw error;
    } finally {
      setBusy(false);
    }
  }

  async function updateCounter(counter, updates) {
    const updated = await request(`/counters/${counter._id}`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    });
    setCounters((current) => current.map((item) => item._id === updated._id ? updated : item));
    setNotice({ type: 'success', text: `Counter settings saved for ${counter.name}` });
    await loadRecommendations();
  }

  function changeService(nextService) {
    setService(nextService);
    setTokenForm((form) => ({ ...form, counterId: '' }));
    setAppointmentForm((form) => ({ ...form, counterId: '' }));
    setSelectedSlot(null);
  }

  function configureServiceCounter() {
    navigate('/services');
  }

  async function appointmentAction(appointment, action) {
    try {
      if (action === 'check-in') {
        const result = await request(`/appointments/${appointment._id}/check-in`, { method: 'POST' });
        setTicketReceipt({ type: 'token', ...result.token });
        setNotice({ type: 'success', text: `Checked in · token #${result.token.tokenNumber} issued` });
      } else if (action === 'no-show') {
        await request(`/appointments/${appointment._id}/no-show`, { method: 'POST' });
        setNotice({ type: 'success', text: `${appointment.customerName} marked as a no-show` });
      } else if (action === 'complete') {
        await request(`/appointments/${appointment._id}/complete`, { method: 'POST' });
        setNotice({ type: 'success', text: `${appointment.customerName}’s appointment completed` });
      } else if (action === 'cancel') {
        await request(`/appointments/${appointment._id}/cancel`, { method: 'POST' });
        setNotice({ type: 'success', text: `${appointment.customerName}’s appointment cancelled` });
      }
      await refresh();
      if (pathname === '/appointments') await loadAppointments();
      await loadRecommendations();
    } catch (error) {
      setNotice({ type: 'error', text: error.message });
    }
  }

  function chooseSlot(slot) {
    setSelectedSlot(slot);
    setAppointmentForm((form) => ({
      ...form,
      scheduledAt: localDateTime(slot.slotAt),
      counterId: slot.counterId,
    }));
    document.getElementById('booking-form')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  function bookRecommendedSlot(slot) {
    setSelectedSlot(slot);
    setAppointmentForm((form) => ({
      ...form,
      scheduledAt: localDateTime(slot.slotAt),
      counterId: slot.counterId,
    }));
    bookAppointment(null, slot);
  }

  function exportAnalyticsCsv() {
    if (!analytics) return;
    const rows = [
      ['QueueWise analytics'],
      ['From', appliedAnalyticsRange.from],
      ['Through', appliedAnalyticsRange.to],
      ['Time zone', analytics.timeZone || ''],
      ['Total tokens', analytics.totalTokens ?? 0],
      ['Completed tokens', analytics.completedTokens ?? 0],
      ['No-shows', analytics.noShows ?? 0],
      ['No-show rate', analytics.noShowRate ?? 0],
      ['Average service minutes', analytics.averageServiceMinutes ?? 0],
      [],
      ['Counter', 'Issued', 'Completed', 'No-shows'],
      ...(analytics.byCounter || []).map((counter) => [
        counter.counterName || 'Unassigned counter',
        counter.total,
        counter.completed,
        counter.noShows,
      ]),
      [],
      ['Hour', 'Tokens issued'],
      ...(analytics.hourly || []).map((item) => [item._id, item.tokens]),
    ];
    const csv = rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `queuewise-analytics-${appliedAnalyticsRange.from}-${appliedAnalyticsRange.to}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }
  const maxTraffic = Math.max(1, ...(analytics?.hourly || []).map((item) => item.tokens));
  const now = new Date();
  const dateLabel = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).format(now);
  const greeting = now.getHours() < 12 ? 'Good morning' : now.getHours() < 17 ? 'Good afternoon' : 'Good evening';

  if (!isAdmin && ['/analytics', '/services', '/admin/tokens'].includes(pathname)) {
    return <Navigate to="/queue" replace />;
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="#" onClick={(event) => event.preventDefault()}>
          <span className="brand-mark"><span /></span>
          <span>queuewise<span className="brand-period">.</span></span>
        </a>
        <div className="workspace-label">WORKSPACE</div>
        <nav className="side-nav" aria-label="Main navigation">
          {[
            ['Overview', 'grid', '/'],
            ['Live queue', 'queue', '/queue'],
            ['Recommended slots', 'spark', '/recommendations'],
            ['Appointments', 'calendar', '/appointments'],
            ['Analytics', 'chart', '/analytics'],
            ['Services, staff & counters', 'users', '/services'],
            ['Token registry', 'queue', '/admin/tokens'],
          ].filter(([, , path]) => isAdmin || !['/analytics', '/services', '/admin/tokens'].includes(path)).map(([label, icon, path]) => (
            <NavLink key={label} to={path} end={path === '/'} aria-label={label} title={label} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
              <Icon name={icon} /><span>{label}</span>
              {label === 'Live queue' && waitingCount > 0 && <span className="nav-count">{waitingCount}</span>}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-spacer" />
        <div className="sidebar-help">
          <span className="help-icon"><Icon name="spark" size={17} /></span>
          <strong>Smart recommendations</strong>
          <p>Slots are ranked using your queue and service history.</p>
        </div>
        <div className="profile">
          <div className="avatar">{auth.user.name.slice(0, 2).toUpperCase()}</div>
          <div className="profile-copy"><strong>{auth.user.name}</strong><span>{isAdmin ? 'Administrator' : 'Service staff'}</span></div>
          <button className="profile-menu" onClick={onSignOut}>Sign out</button>
        </div>
      </aside>

      <main className="main-content" id="overview">
        <header className="topbar">
          <div className="breadcrumb"><span>Workspace</span><span className="crumb-slash">/</span><strong>{activePage}</strong></div>
          <div className="topbar-right">
            <span className={`connection ${connected ? 'online' : ''}`}><i />{connected ? 'Live updates on' : 'Connecting'}</span>
            {lastUpdated && <span className="last-updated">Updated {formatTime(lastUpdated)}</span>}
            <span className="topbar-date">{dateLabel}</span>
            <button className="icon-button" aria-label="Refresh dashboard" title={refreshing ? 'Refreshing dashboard' : 'Refresh dashboard'} disabled={refreshing} onClick={() => {
              refresh();
              loadRecommendations();
              loadAnalytics();
            }}><span className={refreshing ? 'refreshing-icon' : ''}><Icon name="refresh" /></span></button>
          </div>
        </header>

        <div className="page-wrap">
          {isOverview
            ? <section className="welcome-row">
              <div>
                <div className="eyebrow"><span className="eyebrow-dot" /> SERVICE OPERATIONS</div>
                <h1>{greeting}<span className="title-comma">,</span> team</h1>
                <p className="welcome-subtitle">Here’s what’s happening across your service counters today.</p>
              </div>
              <NavLink className="primary-button" to="/queue"><Icon name="plus" size={17} /> Issue a token</NavLink>
            </section>
            : <section className="welcome-row page-title-row">
              <div>
                <div className="eyebrow"><span className="eyebrow-dot" /> SERVICE OPERATIONS</div>
                <h1>{activePage}</h1>
                <p className="welcome-subtitle">{pageDescription(pathname)}</p>
              </div>
            </section>}

          <Toast notice={notice} onDismiss={() => setNotice(null)} />

          {isOverview && <section className="stats-grid" aria-label="Queue summary">
            <StatCard label="Waiting in queue" value={waitingCount} meta={`${activeCounterCount} active counters`} icon="users" tone="blue" />
            <StatCard label="Currently serving" value={servingCount} meta="Across all counters" icon="queue" tone="violet" />
            <StatCard label="Recommended wait" value={averageWait == null ? '—' : `${averageWait} min`} meta={averageWait == null ? 'No wait data yet' : `For ${service}`} icon="clock" tone="amber" />
            <StatCard label="No-show rate" value={noShowRate} meta="Selected analytics period" icon="chart" tone="green" />
          </section>}

          <section className={`dashboard-grid ${isOverview ? '' : 'single-page'}`}>
            <div className="primary-column">
              {(isOverview || pathname === '/queue') && <section className="panel queue-panel" id="live-queue">
                <PanelHeading kicker="RIGHT NOW" title="Live queue" detail={`${waitingCount + servingCount} active ${waitingCount + servingCount === 1 ? 'token' : 'tokens'}`} action={<button className="text-button" onClick={refresh}>Refresh <Icon name="refresh" size={14} /></button>} />
                {counters.length === 0 ? (
                  <EmptyState title="No counters yet" text="Set up a service counter before issuing tokens." action={<NavLink className="empty-action" to="/services">Set up a counter</NavLink>} />
                ) : queueRows.length === 0 ? (
                  <EmptyState title="All clear for now" text="New tokens will appear here as soon as they’re issued." />
                ) : (
                  <div className="table-scroll">
                    <table className="queue-table">
                      <thead><tr><th>VISITOR</th><th>COUNTER</th><th>SERVICE</th><th>STATUS</th><th>ARRIVED</th><th /></tr></thead>
                      <tbody>{queueRows.map((token) => (
                        <tr key={token._id}>
                          <td><div className="visitor-cell"><span className={`token-badge ${token.status}`}>{String(token.tokenNumber).padStart(2, '0')}</span><span><strong>{token.customerName || 'Walk-in visitor'}</strong><small>Token #{token.tokenNumber}</small></span></div></td>
                          <td><span className="counter-label">{token.counter?.code}</span></td>
                          <td>{token.service}</td>
                          <td><span className={`status-pill ${token.status}`}><i />{token.status === 'serving' ? 'Serving' : 'Waiting'}</span></td>
                          <td className="muted-cell">{formatTime(token.createdAt)}</td>
                          <td className="row-action">{token.status === 'waiting'
                            ? <button className="small-action" onClick={() => updateToken(token, 'serving')}>Call in <Icon name="arrow" size={13} /></button>
                            : <button className="small-action complete-action" onClick={() => updateToken(token, 'completed')}><Icon name="check" size={13} /> Complete</button>}</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                )}
              </section>}

              {isAdmin && pathname === '/admin/tokens' && <section className="panel queue-panel">
                <PanelHeading kicker="ADMINISTRATION" title="Issued tokens" detail={`${tokenPagination.total} matching`} action={<button className="text-button" onClick={loadAdminTokens}>Refresh <Icon name="refresh" size={14} /></button>} />
                <form className="token-filter-form" onSubmit={(event) => {
                  event.preventDefault();
                  setTokenPage(1);
                  setAppliedTokenFilter({ ...tokenFilter });
                }}>
                  <label>Ticket code<input value={tokenFilter.code} onChange={(event) => setTokenFilter((current) => ({ ...current, code: event.target.value }))} placeholder="Find an exact ticket code" /></label>
                  <label>Status<select value={tokenFilter.status} onChange={(event) => setTokenFilter((current) => ({ ...current, status: event.target.value }))}><option value="">All statuses</option>{['waiting', 'serving', 'completed', 'no_show', 'cancelled'].map((status) => <option key={status} value={status}>{status.replace('_', ' ')}</option>)}</select></label>
                  <label>From<input type="date" value={tokenFilter.from} onChange={(event) => setTokenFilter((current) => ({ ...current, from: event.target.value }))} /></label>
                  <label>Through<input type="date" value={tokenFilter.to} onChange={(event) => setTokenFilter((current) => ({ ...current, to: event.target.value }))} /></label>
                  <button className="subtle-button" type="submit">Apply filters</button>
                </form>
                {tokenLoading && <div className="recommendation-loading" role="status">Loading token records…</div>}
                {adminTokens.length ? <div className="table-scroll"><table className="queue-table">
                  <thead><tr><th>TOKEN</th><th>STUDENT</th><th>SERVICE</th><th>COUNTER</th><th>STATUS</th><th>ISSUED</th><th /></tr></thead>
                  <tbody>{adminTokens.map((token) => <tr key={token._id}>
                    <td><strong>#{token.tokenNumber}</strong></td>
                    <td>{token.userId?.name || token.customerName || 'Walk-in visitor'}</td>
                    <td>{token.service}</td>
                    <td>{token.counterId?.code || '—'}</td>
                    <td><span className={`status-pill ${token.status}`}>{token.status.replace('_', ' ')}</span></td>
                    <td className="muted-cell">{formatDate(token.createdAt)}</td>
                    <td className="row-action">{token.status === 'waiting'
                      ? <button className="small-action" onClick={() => updateToken(token, 'serving')}>Call in</button>
                      : token.status === 'serving'
                        ? <button className="small-action complete-action" onClick={() => updateToken(token, 'completed')}>Complete</button>
                        : null}</td>
                  </tr>)}</tbody>
                </table></div> : <EmptyState title="No tokens match" text="Try removing a filter or wait for a student to issue a ticket." />}
                <div className="token-pagination">
                  <span>{tokenPagination.total} total · Page {tokenPage} of {Math.max(1, Math.ceil(tokenPagination.total / tokenPagination.limit))}</span>
                  <div>
                    <button className="subtle-button" type="button" disabled={tokenLoading || tokenPage <= 1} onClick={() => setTokenPage((page) => Math.max(1, page - 1))}>Previous</button>
                    <button className="subtle-button" type="button" disabled={tokenLoading || tokenPage >= Math.max(1, Math.ceil(tokenPagination.total / tokenPagination.limit))} onClick={() => setTokenPage((page) => page + 1)}>Next</button>
                  </div>
                </div>
              </section>}

              {(isOverview || pathname === '/recommendations') && <section className="panel recommendation-panel">
                <PanelHeading kicker="BEAT THE RUSH" title="Recommended slots" detail="Live queue + Python demand forecast" action={<span className="ai-chip"><Icon name="spark" size={13} /> SMART PICK</span>} />
                <div className="recommendation-service">
                  <ServiceSelect id="dashboard-service-select" value={service} services={services} loading={servicesLoading} error={servicesError} onRetry={refreshServices} onChange={changeService} />
                </div>
                {servicesLoading
                  ? <div className="recommendation-loading" role="status">Loading the service catalog…</div>
                  : servicesError
                    ? <EmptyState title="Service catalog unavailable" text={servicesError} action={<button className="empty-action" onClick={refreshServices}>Retry</button>} />
                    : !service
                      ? <EmptyState title="No services configured" text="Add an active service before generating recommendations." action={isAdmin ? <NavLink className="empty-action" to="/services">Manage services</NavLink> : null} />
                      : serviceCounters.length === 0
                  ? <EmptyState title={`No counter assigned to ${service}`} text="Assign this service to a counter to get recommended slots." action={<button className="empty-action" onClick={configureServiceCounter}>Assign {service}</button>} />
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
                    emptyText="All recommended windows are full. Try another service or check back later."
                  />}
                <div className="history-note"><span className="history-dot" />{forecastSource === 'python'
                  ? 'Python forecast based on recent service history.'
                  : forecastSource === 'fallback'
                    ? 'Using fallback demand estimates with the live queue.'
                    : 'Recommendations combine the live queue with available service history.'}</div>
              </section>}

              {(isOverview || pathname === '/appointments') && <section className="panel appointments-panel" id="appointments">
                <PanelHeading
                  kicker={pathname === '/appointments' ? 'OPERATIONS' : 'UP NEXT'}
                  title="Appointments"
                  detail={pathname === '/appointments'
                    ? `${appointmentsPagination.total} matching`
                    : `${appointments.length} upcoming`}
                  action={<button className="text-button" onClick={refreshDashboard}>Refresh <Icon name="refresh" size={14} /></button>}
                />
                {pathname === '/appointments' && <form className="token-filter-form appointment-filter-form" onSubmit={(event) => {
                  event.preventDefault();
                  if (appointmentFilter.from && appointmentFilter.to && appointmentFilter.from > appointmentFilter.to) {
                    setNotice({ type: 'error', text: 'Choose a valid appointment date range.' });
                    return;
                  }
                  setAppointmentsPage(1);
                  setAppliedAppointmentFilter({ ...appointmentFilter });
                }}>
                  <label>Status<select value={appointmentFilter.status} onChange={(event) => setAppointmentFilter((current) => ({ ...current, status: event.target.value }))}>
                    <option value="">All upcoming</option>
                    {['booked', 'checking_in', 'checked_in', 'completed', 'no_show', 'cancelled'].map((status) => (
                      <option key={status} value={status}>{status.replace('_', ' ')}</option>
                    ))}
                  </select></label>
                  <label>From<input type="date" value={appointmentFilter.from} onChange={(event) => setAppointmentFilter((current) => ({ ...current, from: event.target.value }))} /></label>
                  <label>Through<input type="date" value={appointmentFilter.to} onChange={(event) => setAppointmentFilter((current) => ({ ...current, to: event.target.value }))} /></label>
                  <button className="subtle-button" type="submit">Apply filters</button>
                </form>}
                {pathname === '/appointments' && appointmentsLoading && <div className="recommendation-loading" role="status">Loading appointments…</div>}
                {appointments.length ? <div className="appointment-list">{appointments.map((appointment) => (
                  <div className="appointment-row" key={appointment._id}>
                    <div className="appointment-date"><strong>{new Intl.DateTimeFormat(undefined, { day: '2-digit' }).format(new Date(appointment.scheduledAt))}</strong><span>{new Intl.DateTimeFormat(undefined, { month: 'short' }).format(new Date(appointment.scheduledAt))}</span></div>
                    <div className="appointment-copy"><strong>{appointment.userId?.name || appointment.customerName}</strong><span>{appointment.service} · {appointment.counterId?.name || 'Assigned counter'}{appointment.userId?.email ? ` · ${appointment.userId.email}` : ''}</span></div>
                    <span className="appointment-time">{formatTime(appointment.scheduledAt)}</span>
                    <div className="appointment-actions">
                      {appointment.status === 'booked'
                        ? <button title="Check in" aria-label={`Check in ${appointment.customerName}`} onClick={() => appointmentAction(appointment, 'check-in')}><Icon name="check" size={15} /></button>
                        : null}
                      {appointment.status === 'checked_in'
                        ? <button className="complete-appointment-button" title="Complete appointment" aria-label={`Complete ${appointment.customerName}`} onClick={() => appointmentAction(appointment, 'complete')}><Icon name="check" size={15} /> Complete</button>
                        : null}
                      {appointment.status === 'booked'
                        ? <>
                          {new Date(appointment.scheduledAt) <= new Date()
                            ? <button className="complete-appointment-button" title="Complete appointment" aria-label={`Complete ${appointment.customerName}`} onClick={() => appointmentAction(appointment, 'complete')}><Icon name="check" size={15} /> Complete</button>
                            : null}
                          <button className="no-show-button" title={new Date(appointment.scheduledAt) > new Date() ? 'Available after appointment time' : 'Mark no-show'} aria-label={`Mark ${appointment.customerName} no-show`} disabled={new Date(appointment.scheduledAt) > new Date()} onClick={() => appointmentAction(appointment, 'no-show')}><Icon name="close" size={15} /></button>
                        </>
                        : null}
                      {['booked', 'checked_in'].includes(appointment.status) && <button
                        className="no-show-button"
                        title="Cancel appointment"
                        aria-label={`Cancel ${appointment.customerName}'s appointment`}
                        onClick={() => appointmentAction(appointment, 'cancel')}
                      >Cancel</button>}
                    </div>
                  </div>
                ))}</div> : <EmptyState
                  title={appointmentsLoading ? 'Loading appointments…' : 'No appointments found'}
                  text={appointmentsLoading ? 'Refreshing the appointment list.' : 'Change the filters or book a new appointment to see it here.'}
                />}
                {pathname === '/appointments' && <div className="token-pagination">
                  <span>{appointmentsPagination.total} total · Page {appointmentsPage} of {Math.max(1, Math.ceil(appointmentsPagination.total / appointmentsPagination.limit))}</span>
                  <div>
                    <button className="subtle-button" type="button" disabled={appointmentsLoading || appointmentsPage <= 1} onClick={() => setAppointmentsPage((page) => Math.max(1, page - 1))}>Previous</button>
                    <button className="subtle-button" type="button" disabled={appointmentsLoading || appointmentsPage >= Math.max(1, Math.ceil(appointmentsPagination.total / appointmentsPagination.limit))} onClick={() => setAppointmentsPage((page) => page + 1)}>Next</button>
                  </div>
                </div>}
              </section>}
            </div>

            {isOverview ? <aside className="secondary-column">
              <section className="panel issue-panel" id="issue-token">
                <div className="form-panel-title"><span className="form-icon blue-icon"><Icon name="plus" /></span><div><h2>Issue a token</h2><p>Get a visitor in the queue</p></div></div>
                <form onSubmit={submitToken} className="form-stack">
                  <label>Visitor name <span className="optional-label">OPTIONAL</span><input value={tokenForm.customerName} onChange={(event) => setTokenForm({ ...tokenForm, customerName: event.target.value })} placeholder="e.g. Alex Morgan" /></label>
                  <ServiceSelect id="overview-token-service" value={service} services={services} loading={servicesLoading} error={servicesError} onRetry={refreshServices} onChange={changeService} />
                  <label>Counter<select value={tokenForm.counterId} onChange={(event) => setTokenForm({ ...tokenForm, counterId: event.target.value })}><option value="">Auto-assign least busy</option>{serviceCounters.map((counter) => <option key={counter._id} value={counter._id}>{counter.name} · {counter.code}</option>)}</select></label>
                  <button className="primary-button full-width" type="submit" disabled={busy || !service}><Icon name="plus" size={16} />{busy ? 'Please wait…' : 'Generate token'}</button>
                </form>
                <div className="form-footnote"><span className="secure-dot" /> Token number and wait estimate generated instantly</div>
              </section>

              <section className="panel booking-panel" id="booking-form">
                <div className="form-panel-title"><span className="form-icon violet-icon"><Icon name="calendar" /></span><div><h2>Book a slot</h2><p>Reserve a time that works</p></div></div>
                <form onSubmit={bookAppointment} className="form-stack">
                  <label>Visitor name<input required maxLength={100} value={appointmentForm.customerName} onChange={(event) => setAppointmentForm({ ...appointmentForm, customerName: event.target.value })} placeholder="Full name" /></label>
                  <ServiceSelect id="overview-booking-service" value={service} services={services} loading={servicesLoading} error={servicesError} onRetry={refreshServices} onChange={changeService} />
                  <label>Date &amp; time<input required type="datetime-local" step="1800" min={nextSlotDateTime(Date.now())} value={appointmentForm.scheduledAt} onChange={(event) => {
                    setAppointmentForm({ ...appointmentForm, scheduledAt: event.target.value, counterId: '' });
                    setSelectedSlot(null);
                  }} /></label>
                  <label>Counter<select value={appointmentForm.counterId} onChange={(event) => setAppointmentForm({ ...appointmentForm, counterId: event.target.value })}><option value="">Auto-assign</option>{serviceCounters.map((counter) => <option key={counter._id} value={counter._id}>{counter.name} · {counter.code}</option>)}</select></label>
                  <button className="secondary-button full-width" type="submit" disabled={busy || !service}><Icon name="calendar" size={16} />{busy ? 'Booking…' : 'Book appointment'}</button>
                </form>
                <p className="booking-tip"><Icon name="spark" size={14} /> Select a recommended slot to prefill the best counter and time.</p>
              </section>

              {isAdmin && <section className="panel analytics-panel" id="analytics">
                <PanelHeading kicker="TRAFFIC" title="Recent activity" action={<span className="chart-period">{appliedAnalyticsRange.from} – {appliedAnalyticsRange.to}</span>} />
                <div className="chart-summary"><strong>{analytics?.totalTokens ?? '—'}</strong><span>tokens issued</span></div>
                <div className="bar-chart" role="img" aria-label="Token traffic by hour">
                  {(analytics?.hourly || []).map((item) => (
                    <div className="bar-column" key={item._id} title={`${item.tokens} tokens at ${item._id}:00`}>
                      <span className="bar-value" style={{ height: `${Math.max(7, (item.tokens / maxTraffic) * 100)}%` }} />
                      {item._id % 3 === 0 && <small>{String(item._id).padStart(2, '0')}</small>}
                    </div>
                  ))}
                  {!analytics?.hourly?.length && <span className="chart-empty">Traffic appears as tokens are issued</span>}
                </div>
                <div className="chart-legend"><span><i /> Tokens issued</span><span>{analytics?.completedTokens ?? 0} completed</span></div>
              </section>}

              {isAdmin && <CounterManager
                counters={counters}
                onCreate={createCounter}
                onUpdate={updateCounter}
                onRefresh={refresh}
                requestedService={service}
              />}
            </aside> : <div className="secondary-column">
              {pathname === '/queue' && <section className="panel issue-panel" id="issue-token">
                <div className="form-panel-title"><span className="form-icon blue-icon"><Icon name="plus" /></span><div><h2>Issue a token</h2><p>Get a visitor in the queue</p></div></div>
                <form onSubmit={submitToken} className="form-stack">
                  <label>Visitor name <span className="optional-label">OPTIONAL</span><input value={tokenForm.customerName} onChange={(event) => setTokenForm({ ...tokenForm, customerName: event.target.value })} placeholder="e.g. Alex Morgan" /></label>
                  <ServiceSelect id="queue-token-service" value={service} services={services} loading={servicesLoading} error={servicesError} onRetry={refreshServices} onChange={changeService} />
                  <label>Counter<select value={tokenForm.counterId} onChange={(event) => setTokenForm({ ...tokenForm, counterId: event.target.value })}><option value="">Auto-assign least busy</option>{serviceCounters.map((counter) => <option key={counter._id} value={counter._id}>{counter.name} · {counter.code}</option>)}</select></label>
                  <button className="primary-button full-width" type="submit" disabled={busy || !service}><Icon name="plus" size={16} />{busy ? 'Please wait…' : 'Generate token'}</button>
                </form>
                <div className="form-footnote"><span className="secure-dot" /> Token number and wait estimate generated instantly</div>
              </section>}
              {['/appointments', '/recommendations'].includes(pathname) && <section className="panel booking-panel" id="booking-form">
                <div className="form-panel-title"><span className="form-icon violet-icon"><Icon name="calendar" /></span><div><h2>Book a slot</h2><p>Reserve a time that works</p></div></div>
                <form onSubmit={bookAppointment} className="form-stack">
                  <label>Visitor name<input required maxLength={100} value={appointmentForm.customerName} onChange={(event) => setAppointmentForm({ ...appointmentForm, customerName: event.target.value })} placeholder="Full name" /></label>
                  <ServiceSelect id="appointment-service" value={service} services={services} loading={servicesLoading} error={servicesError} onRetry={refreshServices} onChange={changeService} />
                  <label>Date &amp; time<input required type="datetime-local" step="1800" min={nextSlotDateTime(Date.now())} value={appointmentForm.scheduledAt} onChange={(event) => {
                    setAppointmentForm({ ...appointmentForm, scheduledAt: event.target.value, counterId: '' });
                    setSelectedSlot(null);
                  }} /></label>
                  <label>Counter<select value={appointmentForm.counterId} onChange={(event) => setAppointmentForm({ ...appointmentForm, counterId: event.target.value })}><option value="">Auto-assign</option>{serviceCounters.map((counter) => <option key={counter._id} value={counter._id}>{counter.name} · {counter.code}</option>)}</select></label>
                  <button className="secondary-button full-width" type="submit" disabled={busy || !service}><Icon name="calendar" size={16} />{busy ? 'Booking…' : 'Book appointment'}</button>
                </form>
                <p className="booking-tip"><Icon name="spark" size={14} /> Select a recommended slot to prefill the best counter and time.</p>
              </section>}
              {isAdmin && pathname === '/analytics' && <section className="panel analytics-panel" id="analytics">
                <PanelHeading kicker="TRAFFIC" title="Recent activity" action={<button className="text-button" type="button" onClick={() => loadAnalytics()} disabled={analyticsLoading}>Refresh <Icon name="refresh" size={14} /></button>} />
                <form className="analytics-filter-form" onSubmit={(event) => {
                  event.preventDefault();
                  if (!analyticsRange.from || !analyticsRange.to || analyticsRange.from > analyticsRange.to) {
                    setAnalyticsError('Choose a valid date range.');
                    return;
                  }
                  setAppliedAnalyticsRange({ ...analyticsRange });
                }}>
                  <label>From<input type="date" value={analyticsRange.from} onChange={(event) => setAnalyticsRange((current) => ({ ...current, from: event.target.value }))} /></label>
                  <label>Through<input type="date" value={analyticsRange.to} onChange={(event) => setAnalyticsRange((current) => ({ ...current, to: event.target.value }))} /></label>
                  <button className="subtle-button" type="submit" disabled={analyticsLoading}>Apply range</button>
                  <button className="subtle-button" type="button" onClick={exportAnalyticsCsv} disabled={!analytics}>Export CSV</button>
                </form>
                {analyticsError && <p className="management-error" role="alert">{analyticsError}</p>}
                {analyticsLoading && <div className="recommendation-loading" role="status">Loading analytics…</div>}
                <div className="chart-period analytics-period">{appliedAnalyticsRange.from} – {appliedAnalyticsRange.to}</div>
                <div className="chart-summary"><strong>{analytics?.totalTokens ?? '—'}</strong><span>tokens issued</span></div>
                <div className="analytics-metrics" aria-label="Analytics summary">
                  <div><span>Completed</span><strong>{analytics?.completedTokens ?? 0}</strong></div>
                  <div><span>No-shows</span><strong>{analytics?.noShows ?? 0}</strong></div>
                  <div><span>No-show rate</span><strong>{Math.round((analytics?.noShowRate || 0) * 100)}%</strong></div>
                  <div><span>Avg. service</span><strong>{Number(analytics?.averageServiceMinutes || 0).toFixed(1)} min</strong></div>
                </div>
                <div className="bar-chart" role="img" aria-label="Token traffic by hour">
                  {(analytics?.hourly || []).map((item) => (
                    <div className="bar-column" key={item._id} title={`${item.tokens} tokens at ${item._id}:00`}>
                      <span className="bar-value" style={{ height: `${Math.max(7, (item.tokens / maxTraffic) * 100)}%` }} />
                      {item._id % 3 === 0 && <small>{String(item._id).padStart(2, '0')}</small>}
                    </div>
                  ))}
                  {!analytics?.hourly?.length && <span className="chart-empty">Traffic appears as tokens are issued</span>}
                </div>
                <div className="chart-legend"><span><i /> Tokens issued</span><span>{analytics?.completedTokens ?? 0} completed</span></div>
                {analytics?.byCounter?.length > 0 && <div className="analytics-counter-list">
                  <h3>Counter performance</h3>
                  {analytics.byCounter.map((counter) => <div className="analytics-counter-row" key={counter.counterId}>
                    <strong>{counter.counterName || 'Unassigned counter'}</strong>
                    <span>{counter.total} issued</span>
                    <span>{counter.completed} completed</span>
                    <span>{counter.noShows} no-shows</span>
                  </div>)}
                </div>}
              </section>}
              {isAdmin && pathname === '/services' && <AdminManagement
                services={services}
                servicesLoading={servicesLoading}
                servicesError={servicesError}
                refreshServices={refreshServices}
                onServiceAdded={changeService}
              />}
              {isAdmin && pathname === '/services' && <CounterManager
                counters={counters}
                onCreate={createCounter}
                onUpdate={updateCounter}
                onRefresh={refresh}
                requestedService={service}
              />}
            </div>}
          </section>

          <footer className="footer-note"><span>queuewise<span className="brand-period">.</span></span><span>Service, without the wait.</span><span>{new Date().getFullYear()} · Live operations</span></footer>
        </div>
      </main>
      {ticketReceipt && <QRDialog ticket={ticketReceipt} onClose={() => setTicketReceipt(null)} />}
    </div>
  );
}

export default App;
