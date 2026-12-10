async function request(method, url, body) {
  const options = { method, headers: {}, credentials: 'same-origin' };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch(url, options);
  } catch {
    throw new Error('Sem conexão com o servidor. Verifique sua rede.');
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* resposta sem corpo */
  }
  if (!res.ok) {
    const error = new Error(data?.error || 'Falha de comunicação com o servidor.');
    error.status = res.status;
    if (res.status === 401 && !url.includes('/auth/')) api.onUnauthorized?.();
    throw error;
  }
  return data;
}

export const api = {
  onUnauthorized: null,
  get: (url) => request('GET', url),
  post: (url, body = {}) => request('POST', url, body),
  patch: (url, body = {}) => request('PATCH', url, body),
  put: (url, body = {}) => request('PUT', url, body),
  del: (url) => request('DELETE', url),

  /** Upload com acompanhamento de progresso (0 a 1). */
  upload(url, formData, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.withCredentials = true;
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
      xhr.onload = () => {
        let data = null;
        try {
          data = JSON.parse(xhr.responseText);
        } catch {
          /* ignore */
        }
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(new Error(data?.error || 'Falha ao enviar o arquivo.'));
      };
      xhr.onerror = () => reject(new Error('Sem conexão com o servidor.'));
      xhr.send(formData);
    });
  },
};
