import React, { useCallback, useEffect, useState } from 'react';
import { request } from '../lib/api.js';
import { EmptyState, Icon, PanelHeading } from '../components/shared.jsx';

export default function AdminManagement({
  services,
  servicesLoading,
  servicesError,
  refreshServices,
  onServiceAdded,
}) {
  const [staff, setStaff] = useState([]);
  const [staffLoading, setStaffLoading] = useState(true);
  const [staffError, setStaffError] = useState('');
  const [serviceForm, setServiceForm] = useState({ name: '', description: '' });
  const [staffForm, setStaffForm] = useState({ name: '', email: '', password: '' });
  const [savingService, setSavingService] = useState(false);
  const [savingStaff, setSavingStaff] = useState(false);
  const [notice, setNotice] = useState('');

  const loadStaff = useCallback(async () => {
    setStaffLoading(true);
    try {
      setStaff(await request('/staff'));
      setStaffError('');
    } catch (error) {
      setStaffError(error.message);
    } finally {
      setStaffLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStaff();
  }, [loadStaff]);

  async function createService(event) {
    event.preventDefault();
    setSavingService(true);
    setNotice('');
    try {
      const created = await request('/services', {
        method: 'POST',
        body: JSON.stringify(serviceForm),
      });
      setServiceForm({ name: '', description: '' });
      await refreshServices();
      onServiceAdded(created.name);
      setNotice(`${created.name} was added to the service catalog.`);
    } catch (error) {
      setNotice(error.message);
    } finally {
      setSavingService(false);
    }
  }

  async function saveService(service, updates) {
    const updated = await request(`/services/${service._id}`, {
      method: 'PATCH',
      body: JSON.stringify(updates),
    });
    await refreshServices();
    setNotice(`${updated.name} was updated.`);
  }

  async function createStaff(event) {
    event.preventDefault();
    setSavingStaff(true);
    setNotice('');
    try {
      const created = await request('/staff', {
        method: 'POST',
        body: JSON.stringify(staffForm),
      });
      setStaffForm({ name: '', email: '', password: '' });
      await loadStaff();
      setNotice(`${created.name} now has a staff account.`);
    } catch (error) {
      setNotice(error.message);
    } finally {
      setSavingStaff(false);
    }
  }

  async function setStaffActive(member, isActive) {
    setNotice('');
    try {
      if (isActive) {
        await request(`/staff/${member._id}`, {
          method: 'PATCH',
          body: JSON.stringify({ isActive: true }),
        });
      } else {
        await request(`/staff/${member._id}`, { method: 'DELETE' });
      }
      await loadStaff();
      setNotice(`${member.name}'s account ${isActive ? 'was reactivated' : 'was deactivated'}.`);
    } catch (error) {
      setNotice(error.message);
    }
  }

  return <div className="admin-management-grid">
    {notice && <div className={`admin-management-notice ${notice.includes('was added') || notice.includes('was updated') || notice.includes('now has') || notice.includes('reactivated') || notice.includes('deactivated') ? 'success' : 'error'}`} role="status">{notice}</div>}
    <section className="panel management-panel">
      <PanelHeading kicker="SERVICE CATALOG" title="Services" detail={`${services.length} active`} />
      {servicesError && <div className="management-error" role="alert">{servicesError}<button type="button" className="text-button" onClick={refreshServices}>Retry</button></div>}
      {servicesLoading
        ? <p className="management-loading" role="status">Loading services…</p>
        : services.length
          ? <div className="management-list">{services.map((service) => (
            <ServiceRow key={service._id} service={service} onSave={saveService} />
          ))}</div>
          : <EmptyState title="No active services" text="Add a service below to make it available for queue tickets and appointments." />}
      <form className="form-stack management-form" onSubmit={createService}>
        <h3>Add a service</h3>
        <label>Service name<input required maxLength={100} value={serviceForm.name} onChange={(event) => setServiceForm({ ...serviceForm, name: event.target.value })} /></label>
        <label>Description<input maxLength={500} value={serviceForm.description} onChange={(event) => setServiceForm({ ...serviceForm, description: event.target.value })} /></label>
        <button className="primary-button" type="submit" disabled={savingService}>{savingService ? 'Adding…' : <><Icon name="plus" size={15} /> Add service</>}</button>
      </form>
    </section>

    <section className="panel management-panel">
      <PanelHeading kicker="TEAM ACCESS" title="Staff accounts" detail={`${staff.filter((member) => member.isActive !== false).length} active`} />
      {staffError && <div className="management-error" role="alert">{staffError}<button type="button" className="text-button" onClick={loadStaff}>Retry</button></div>}
      {staffLoading
        ? <p className="management-loading" role="status">Loading staff…</p>
        : staff.length
          ? <div className="management-list">{staff.map((member) => (
            <article className="management-row staff-management-row" key={member._id}>
              <span className="management-row-icon"><Icon name="users" size={16} /></span>
              <span className="management-row-copy"><strong>{member.name}</strong><small>{member.email}</small></span>
              <span className={`management-badge ${member.isActive === false ? 'inactive' : ''}`}>{member.isActive === false ? 'Inactive' : 'Active'}</span>
              <button type="button" className="small-action" onClick={() => setStaffActive(member, member.isActive === false)}>
                {member.isActive === false ? 'Reactivate' : 'Deactivate'}
              </button>
            </article>
          ))}</div>
          : <EmptyState title="No staff accounts" text="Create a staff account to let service staff manage the live queue." />}
      <form className="form-stack management-form" onSubmit={createStaff}>
        <h3>Add staff member</h3>
        <label>Full name<input required maxLength={100} autoComplete="name" value={staffForm.name} onChange={(event) => setStaffForm({ ...staffForm, name: event.target.value })} /></label>
        <label>Email address<input required type="email" autoComplete="email" value={staffForm.email} onChange={(event) => setStaffForm({ ...staffForm, email: event.target.value })} /></label>
        <label>Temporary password<input required type="password" minLength={12} maxLength={128} autoComplete="new-password" value={staffForm.password} onChange={(event) => setStaffForm({ ...staffForm, password: event.target.value })} /><small>Use at least 12 characters. Share it securely with the new staff member.</small></label>
        <button className="primary-button" type="submit" disabled={savingStaff}>{savingStaff ? 'Creating…' : <><Icon name="plus" size={15} /> Create staff account</>}</button>
      </form>
    </section>
  </div>;
}

function ServiceRow({ service, onSave }) {
  const [name, setName] = useState(service.name);
  const [description, setDescription] = useState(service.description || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function submit(event) {
    event.preventDefault();
    setSaving(true);
    setError('');
    try {
      await onSave(service, { name, description });
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(false);
    }
  }

  async function deactivate() {
    setSaving(true);
    setError('');
    try {
      await onSave(service, { isActive: false });
    } catch (saveError) {
      setError(saveError.message);
    } finally {
      setSaving(false);
    }
  }

  return <form className="management-row service-management-row" onSubmit={submit}>
    <div className="service-management-fields">
      <label>Name<input required value={name} onChange={(event) => setName(event.target.value)} /></label>
      <label>Description<input value={description} onChange={(event) => setDescription(event.target.value)} /></label>
      {error && <span className="management-error" role="alert">{error}</span>}
    </div>
    <button className="small-action" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
    <button className="small-action management-danger" type="button" disabled={saving} onClick={deactivate}>Deactivate</button>
  </form>;
}
