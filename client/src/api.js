function csrfToken() {
  const cookie = document.cookie.split('; ').find((item) => item.startsWith('csrftoken='));
  return cookie ? decodeURIComponent(cookie.slice('csrftoken='.length)) : '';
}

export async function api(path, { method = 'GET', body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (!['GET', 'HEAD', 'OPTIONS', 'TRACE'].includes(method.toUpperCase())) {
    headers['X-CSRFToken'] = csrfToken();
  }
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const details = data?.errors
      ? Object.entries(data.errors)
        .map(([field, messages]) => `${field}: ${messages.join(' ')}`)
        .join(' ')
      : '';
    throw new Error([data?.error, details].filter(Boolean).join(' ') || `Request failed (${res.status})`);
  }
  return data;
}
