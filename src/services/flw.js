import { spawn } from 'node:child_process';

function convertWebmAudio(bytes) {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'pipe',
      '-threads', '1', '-f', 'matroska', '-i', 'pipe:0', '-map', '0:a:0', '-vn', '-threads', '1',
      '-t', '300', '-ac', '1', '-c:a', 'libopus', '-b:a', '48k', '-fs', '3000000', '-f', 'ogg', 'pipe:1'],
    { stdio: ['pipe', 'pipe', 'ignore'], timeout: 20000, killSignal: 'SIGKILL' });
    const chunks = [];
    ffmpeg.stdout.on('data', chunk => chunks.push(chunk));
    ffmpeg.stdin.on('error', () => {}); // O processo pode fechar a entrada antes de consumir toda a gravação.
    ffmpeg.on('error', () => reject(new ApiError('O conversor de áudio está indisponível no servidor.')));
    ffmpeg.on('close', code => {
      if (code === 0 && chunks.length) resolve(Buffer.concat(chunks));
      else reject(new ApiError('Não foi possível preparar a gravação para o WhatsApp.', 422));
    });
    ffmpeg.stdin.end(bytes);
  });
}

export class ApiError extends Error {
  constructor(message, status = 502, uncertain = false) {
    super(message);
    this.status = status;
    this.uncertain = uncertain;
  }
}

export class FlwClient {
  constructor(config) {
    this.config = config;
  }
  async request(path, { method = 'GET', body, query = {}, base = this.config.apiBase } = {}) {
    if (!this.config.apiToken)
      throw new ApiError('Configure FLW_API_TOKEN no .env e reinicie o servidor.', 503);
    const url = new URL(`${base}${path}`);
    for (const [key, value] of Object.entries(query))
      if (value !== undefined) url.searchParams.set(key, String(value));
    let response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${this.config.apiToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(25000),
      });
    } catch {
      throw new ApiError(
        'A FLW não respondeu a tempo. Confira o resultado na plataforma antes de reenviar.',
        502,
        method === 'POST',
      );
    }
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      const message =
        response.status === 401
          ? 'Token FLW inválido ou expirado.'
          : response.status === 429
            ? 'Limite de requisições da FLW atingido. Aguarde para continuar.'
            : `A FLW recusou a operação (HTTP ${response.status}). ${String(data?.detail || data?.title || data?.message || '').slice(0, 250)}`;
      throw new ApiError(
        message,
        response.status === 429 ? 429 : 502,
        method === 'POST' && response.status >= 500,
      );
    }
    if (!data || typeof data !== 'object') {
      throw new ApiError(
        'A FLW retornou uma resposta inválida. Confira a operação na plataforma antes de reenviar.',
        502,
        method === 'POST',
      );
    }
    return data;
  }
  async allPages(path, query = {}) {
    const items = [];
    for (let page = 1; page <= 100; page++) {
      const data = await this.request(path, { query: { ...query, PageNumber: page, PageSize: 100 } });
      if (Array.isArray(data)) return data;
      items.push(...(data?.items || []));
      if (!data?.hasMorePages && !(data?.totalPages > page)) return items;
    }
    throw new ApiError('A consulta excedeu 100 páginas. Refine a consulta na plataforma FLW.');
  }
  channels() {
    return this.request('/v1/channel', { query: { ChannelType: 'Whatsapp' } });
  }
  templates(channelId) {
    return this.allPages('/v1/template', {
      ApprovedOnly: true,
      Archived: false,
      ChannelId: channelId,
      IncludeDetails: 'All',
    });
  }
  sendTemplate(body) {
    return this.request('/v1/send/template', { method: 'POST', body });
  }
  messageStatus(id) {
    return this.request(`/v1/send/message/${encodeURIComponent(id)}`);
  }
  sessions(channelId, after, page = 1, contactId) {
    return this.request('/v2/session', {
      query: {
        PageNumber: page,
        PageSize: 20,
        ChannelsId: channelId,
        ContactId: contactId,
        'LastInteractionAt.After': after,
        IncludeDetails: 'ContactDetails',
        OrderBy: 'LastInteractionAt',
        OrderDirection: 'DESCENDING',
      },
    });
  }
  session(id) {
    return this.request(`/v2/session/${encodeURIComponent(id)}`, { query: { IncludeDetails: 'ContactDetails' } });
  }
  messages(id, page = 1, { after, before } = {}) {
    return this.request(`/v1/session/${encodeURIComponent(id)}/message`, {
      query: { PageNumber: page, PageSize: 25, OrderBy: 'CreatedAt', OrderDirection: 'DESCENDING',
        'CreatedAt.After': after, 'CreatedAt.Before': before },
    });
  }
  reply(id, text) {
    return this.sessionMessage(id, { text });
  }
  async uploadAudio(bytes, mimeType, extension) {
    if (mimeType === 'audio/webm') {
      bytes = await convertWebmAudio(bytes);
      mimeType = 'audio/ogg';
      extension = 'ogg';
    }
    const base = new URL('/core', this.config.apiBase).href;
    const upload = await this.request('/v2/file', {
      base, query: { Type: 'AUDIO', Name: 'audio.' + extension, MimeType: mimeType },
    });
    const target = URL.canParse(upload.urlUpload) && new URL(upload.urlUpload);
    if (!upload.tempFileId || !target || target.protocol !== 'https:' || target.username || target.password)
      throw new ApiError('A FLW não forneceu um destino válido para carregar o áudio.');
    let response;
    try {
      response = await fetch(target, { method: 'PUT', headers: { 'Content-Type': mimeType }, body: bytes,
        redirect: 'error', signal: AbortSignal.timeout(60000) });
    } catch {
      throw new ApiError('Não foi possível carregar o áudio no armazenamento da FLW.');
    }
    if (!response.ok) throw new ApiError(`O armazenamento da FLW recusou o áudio (HTTP ${response.status}).`);
    const file = await this.request('/v2/file', { base, method: 'POST', body: { tempFileId: upload.tempFileId } });
    if (!file.id) throw new ApiError('A FLW não confirmou o arquivo de áudio.');
    return file.id;
  }
  sessionMessage(id, body) {
    return this.request(`/v1/session/${encodeURIComponent(id)}/message`, { method: 'POST', body });
  }
}
