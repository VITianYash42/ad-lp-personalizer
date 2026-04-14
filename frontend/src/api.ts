const BASE_URL = 'http://localhost:3001';

export async function checkBackendHealth() {
  const res = await fetch(`${BASE_URL}/api/health`);
  if (!res.ok) {
    throw new Error('Backend unavailable');
  }
  return res.json();
}

export async function generatePersonalizedPage(formData: FormData) {
  const res = await fetch(`${BASE_URL}/api/generate`, {
    method: 'POST',
    body: formData,
  });
  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.message || 'Something went wrong');
  }
  return res.json();
}
