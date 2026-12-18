export const API_URL = (import.meta.env.VITE_API_URL
  || `${window.location.protocol}//${window.location.hostname}:5000/api`).replace(/\/$/, '');
export const SOCKET_URL = API_URL.replace(/\/api$/, '');
export const PUBLIC_APP_URL = (import.meta.env.VITE_PUBLIC_APP_URL || window.location.origin).replace(/\/$/, '');

async function performRequest(path, options = {}) {
  const sessionToken = localStorage.getItem('queuewise-session');
  const headers = {
    'Content-Type': 'application/json',
    ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
    ...options.headers,
  };
  const response = await fetch(`${API_URL}${path}`, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && sessionToken) {
      localStorage.removeItem('queuewise-session');
      window.dispatchEvent(new CustomEvent('queuewise:unauthorized'));
    }
    const error = new Error(data.error || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return { data, headers: response.headers };
}

export async function request(path, options = {}) {
  const { data } = await performRequest(path, options);
  return data;
}

export async function requestWithHeaders(path, options = {}) {
  return performRequest(path, options);
}

export function localDateTime(date) {
  const value = new Date(date);
  value.setMinutes(value.getMinutes() - value.getTimezoneOffset());
  return value.toISOString().slice(0, 16);
}

export function nextSlotDateTime(from = new Date()) {
  const date = new Date(from);
  date.setSeconds(0, 0);
  const nextMinute = Math.ceil(date.getMinutes() / 30) * 30;
  date.setMinutes(nextMinute);
  if (date <= from) date.setMinutes(date.getMinutes() + 30);
  return localDateTime(date);
}

export function formatTime(date) {
  return new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }).format(new Date(date));
}

export function formatDate(date) {
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(date));
}

export function ticketUrl(code) {
  return `${PUBLIC_APP_URL}${window.location.pathname}?ticket=${encodeURIComponent(code)}`;
}
