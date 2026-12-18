import React, { useState } from 'react';
import { Icon, PanelHeading } from '../components/shared.jsx';

const WEEKDAYS = [
  ['Sunday', 0],
  ['Monday', 1],
  ['Tuesday', 2],
  ['Wednesday', 3],
  ['Thursday', 4],
  ['Friday', 5],
  ['Saturday', 6],
];

function toCounterForm(counter) {
  return {
    name: counter?.name || '',
    code: counter?.code || '',
    services: (counter?.services || []).join(', '),
    capacity: counter?.capacity ?? 1,
    avgServiceMinutes: counter?.avgServiceMinutes ?? 10,
    operatingHours: {
      start: counter?.operatingHours?.start || '09:00',
      end: counter?.operatingHours?.end || '17:00',
    },
    daysOfWeek: counter?.daysOfWeek || [1, 2, 3, 4, 5],
    breaks: (counter?.breaks || []).map(({ start, end }) => ({ start, end })),
    slotDurationMinutes: counter?.slotDurationMinutes ?? 30,
    isActive: counter?.isActive !== false,
  };
}

function CounterForm({ counter, onSubmit, onCancel, submitLabel }) {
  const [form, setForm] = useState(() => toCounterForm(counter));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const update = (key, value) => setForm((current) => ({ ...current, [key]: value }));

  async function submit(event) {
    event.preventDefault();
    setError('');
    if (form.daysOfWeek.length === 0) {
      setError('Choose at least one operating day.');
      return;
    }
    const services = [...new Set(form.services.split(',').map((item) => item.trim()).filter(Boolean))];
    setSaving(true);
    try {
      await onSubmit({
        name: form.name.trim(),
        code: form.code.trim().toUpperCase(),
        services,
        capacity: Number(form.capacity),
        avgServiceMinutes: Number(form.avgServiceMinutes),
        operatingHours: form.operatingHours,
        daysOfWeek: form.daysOfWeek,
        breaks: form.breaks,
        slotDurationMinutes: Number(form.slotDurationMinutes),
        isActive: form.isActive,
      });
    } catch (submitError) {
      setError(submitError.message);
    } finally {
      setSaving(false);
    }
  }

  function toggleDay(day) {
    update('daysOfWeek', form.daysOfWeek.includes(day)
      ? form.daysOfWeek.filter((value) => value !== day)
      : [...form.daysOfWeek, day].sort((a, b) => a - b));
  }

  function updateBreak(index, key, value) {
    update('breaks', form.breaks.map((interval, position) => (
      position === index ? { ...interval, [key]: value } : interval
    )));
  }

  return <form className="form-stack counter-form counter-editor-form" onSubmit={submit}>
    <div className="counter-form-pair">
      <label>Counter name<input required maxLength={100} value={form.name} onChange={(event) => update('name', event.target.value)} placeholder="e.g. Service Desk" /></label>
      <label>Code<input required maxLength={20} value={form.code} onChange={(event) => update('code', event.target.value.toUpperCase())} placeholder="e.g. A1" /></label>
    </div>
    <label>Supported services <span className="optional-label">COMMA SEPARATED</span><input value={form.services} onChange={(event) => update('services', event.target.value)} placeholder="Leave blank to accept all services" /></label>
    <div className="counter-form-pair">
      <label>Capacity<input required type="number" min="1" step="1" value={form.capacity} onChange={(event) => update('capacity', event.target.value)} /></label>
      <label>Avg. service minutes<input required type="number" min="1" step="1" value={form.avgServiceMinutes} onChange={(event) => update('avgServiceMinutes', event.target.value)} /></label>
    </div>
    <div className="counter-form-pair">
      <label>Opens<input required type="time" value={form.operatingHours.start} onChange={(event) => update('operatingHours', { ...form.operatingHours, start: event.target.value })} /></label>
      <label>Closes<input required type="time" value={form.operatingHours.end} onChange={(event) => update('operatingHours', { ...form.operatingHours, end: event.target.value })} /></label>
    </div>
    <fieldset className="counter-days-field">
      <legend>Operating days</legend>
      <div className="counter-day-options">{WEEKDAYS.map(([label, day]) => <label key={day}>
        <input type="checkbox" checked={form.daysOfWeek.includes(day)} onChange={() => toggleDay(day)} />
        <span>{label.slice(0, 3)}</span>
      </label>)}</div>
    </fieldset>
    <div className="counter-breaks">
      <div className="counter-break-heading"><strong>Breaks</strong><button className="text-button" type="button" disabled={form.breaks.length >= 10} onClick={() => update('breaks', [...form.breaks, { start: '12:00', end: '13:00' }])}><Icon name="plus" size={13} /> Add break</button></div>
      {form.breaks.length === 0 && <span className="counter-form-hint">No scheduled breaks</span>}
      {form.breaks.map((interval, index) => <div className="counter-form-pair counter-break-row" key={`break-${index}`}>
        <label>Break starts<input required type="time" value={interval.start} onChange={(event) => updateBreak(index, 'start', event.target.value)} /></label>
        <label>Break ends<input required type="time" value={interval.end} onChange={(event) => updateBreak(index, 'end', event.target.value)} /></label>
        <button className="counter-remove-break" type="button" aria-label={`Remove break ${index + 1}`} onClick={() => update('breaks', form.breaks.filter((_, position) => position !== index))}><Icon name="close" size={14} /></button>
      </div>)}
    </div>
    <div className="counter-form-pair">
      <label>Appointment slot duration
        <select value={form.slotDurationMinutes} onChange={(event) => update('slotDurationMinutes', event.target.value)}>
          {[15, 30, 45, 60, 75, 90, 105, 120].map((minutes) => <option value={minutes} key={minutes}>{minutes} minutes</option>)}
        </select>
      </label>
      <label className="counter-active-toggle"><input type="checkbox" checked={form.isActive} onChange={(event) => update('isActive', event.target.checked)} /> Counter is active</label>
    </div>
    {error && <span className="counter-service-error" role="alert">{error}</span>}
    <div className="counter-form-actions">
      {onCancel && <button className="subtle-button" type="button" onClick={onCancel} disabled={saving}>Cancel</button>}
      <button className="subtle-button full-width" type="submit" disabled={saving}><Icon name={counter ? 'check' : 'plus'} size={15} />{saving ? 'Saving…' : submitLabel}</button>
    </div>
  </form>;
}

export default function CounterManager({ counters, onCreate, onUpdate, onRefresh, requestedService }) {
  const [editingId, setEditingId] = useState(null);
  const [creating, setCreating] = useState(false);
  const [assignmentError, setAssignmentError] = useState('');

  async function createCounter(values) {
    const created = await onCreate(values);
    setCreating(false);
    await onRefresh();
    return created;
  }

  async function updateCounter(counter, values) {
    await onUpdate(counter, values);
    setEditingId(null);
  }

  async function assignRequestedService(counter) {
    setAssignmentError('');
    try {
      await onUpdate(counter, { services: [...counter.services, requestedService] });
    } catch (error) {
      setAssignmentError(error.message);
    }
  }

  return <section className="panel counter-setup-panel">
    <PanelHeading kicker="YOUR SERVICE DESK" title="Counter setup" detail={`${counters.length} configured`} action={<button className="text-button" type="button" onClick={onRefresh}>Refresh <Icon name="refresh" size={14} /></button>} />
    {counters.length > 0 && <div className="counter-chip-list">{counters.map((counter) => (
      <article className="counter-chip" key={counter._id}>
        <div className="counter-chip-summary">
          <span className="counter-chip-mark">{counter.code}</span>
          <span><strong>{counter.name}</strong><small>{counter.capacity} {counter.capacity === 1 ? 'service lane' : 'service lanes'} · {counter.isActive ? 'Active' : 'Inactive'}</small></span>
          <i className={counter.isActive ? 'active' : ''} title={counter.isActive ? 'Active' : 'Inactive'} />
          <button className="small-action" type="button" onClick={() => setEditingId(editingId === counter._id ? null : counter._id)}>{editingId === counter._id ? 'Close' : 'Edit'}</button>
        </div>
        {editingId === counter._id && <CounterForm
          key={counter._id}
          counter={counter}
          submitLabel="Save counter"
          onCancel={() => setEditingId(null)}
          onSubmit={(values) => updateCounter(counter, values)}
        />}
        {requestedService && counter.services?.length > 0 && !counter.services.includes(requestedService) && <button
          className="assign-service-button"
          type="button"
          onClick={() => assignRequestedService(counter)}
        >Add {requestedService} to {counter.name}</button>}
        {assignmentError && <span className="counter-service-error" role="alert">{assignmentError}</span>}
      </article>
    ))}</div>}
    {creating
      ? <CounterForm submitLabel="Add counter" onCancel={() => setCreating(false)} onSubmit={createCounter} />
      : <button className="subtle-button full-width" type="button" onClick={() => setCreating(true)}><Icon name="plus" size={15} /> Add counter</button>}
  </section>;
}
