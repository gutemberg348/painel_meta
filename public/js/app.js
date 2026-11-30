/* Vieira Link — interface sem build. Cada operação é validada pelo servidor. */
const $ = (selector, root = document) => root.querySelector(selector);
const main = $('#main');
const modal = $('#modal');
const csrf = $('meta[name="csrf-token"]').content;
const account = document.body.dataset;
const canRemoveChats = ['manager', 'agent'].includes(account.role);
const allowedPages = new Set([...document.querySelectorAll('[data-page]')].map(link => link.dataset.page));
const staffRoles = { agent: 'Atendente', sender: 'Enviador', manager: 'Gerente' };
const state = {
  configured: account.configured === 'true',
  users: [],
  staffChannels: [],
  page: '',
  lists: [],
  contacts: [],
  campaigns: [],
  templates: [],
  templateChannel: '',
  channels: [],
  conversations: [],
  selectedConversation: null,
  conversationChannel: '',
  conversationDays: '7',
  conversationSearch: '',
  unreadOnly: false,
  inboxFiltersOpen: false,
  campaignFilter: 'all',
  contactList: '',
  search: '',
};
let navigation = 0;
let refreshBusy = false;
const titles = {
  dashboard: 'Visão geral',
  campaigns: 'Campanhas',
  conversations: 'Caixa de entrada',
  contacts: 'Contatos',
  lists: 'Listas de contatos',
  templates: 'Templates',
  settings: 'Configurações',
  users: 'Usuários',
};
const icons = () => lucide.createIcons();
const icon = (name) => `<i data-lucide="${name}"></i>`;
const escape = (value) =>
  String(value ?? '').replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );
const number = (value) => Number(value || 0).toLocaleString('pt-BR');
const date = (value) =>
  value ? new Date(value).toLocaleDateString('pt-BR', { day: '2-digit', month: 'short' }) : '—';
const time = (value) =>
  value ? new Date(value).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : '';
const initials = (value) =>
  String(value || '?')
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((v) => v[0])
    .join('')
    .toUpperCase();
const phone = (value) => {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length === 13 && digits.startsWith('55')
    ? `+55 (${digits.slice(2, 4)}) ${digits.slice(4, 9)}-${digits.slice(9)}`
    : `+${digits}`;
};
const statusMap = {
  draft: ['Rascunho', ''],
  running: ['Em andamento', 'blue'],
  paused: ['Pausada', 'orange'],
  completed: ['Processada', 'green'],
  cancelled: ['Cancelada', ''],
  pending: ['Pendente', ''],
  sending: ['Enviando', 'blue'],
  queued: ['Na fila FLW', 'blue'],
  processing: ['Processando', 'blue'],
  saved: ['Aceita pela FLW', 'blue'],
  sent: ['Enviada', 'blue'],
  delivered: ['Entregue', 'green'],
  read: ['Lida', 'purple'],
  failed: ['Falhou', 'red'],
  unknown: ['Verificar na FLW', 'orange'],
  skipped: ['Ignorada', ''],
  deleted: ['Excluída', ''],
  wait_reply: ['Aguardando resposta', 'blue'],
};
function badge(status) {
  const [label, color] = statusMap[String(status).toLowerCase()] || [status, ''];
  return `<span class="badge ${color}">${escape(label)}</span>`;
}
function button(label, action, glyph = 'plus', variant = 'primary', attrs = '') {
  return `<button type="button" class="button ${variant}" data-action="${action}" ${attrs}>${icon(glyph)}${label}</button>`;
}
function pageHeading(title, subtitle, actions = '') {
  return `<div class="page-heading"><div><h1>${title}</h1><p>${subtitle}</p></div><div class="heading-actions">${actions}</div></div>`;
}
function empty(title, description, action = '', glyph = 'inbox', compact = false) {
  return `<div class="empty-state ${compact ? 'compact' : ''}"><span class="empty-icon">${icon(glyph)}</span><h3>${title}</h3><p>${description}</p>${action}</div>`;
}
const loading = () => '<div class="loading-state"><span class="spinner"></span>Carregando...</div>';

async function api(path, options = {}) {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf, ...options.headers },
    body: options.body instanceof Blob ? options.body : options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  if (response.status === 401) {
    window.location.href = '/login';
    throw new Error('Sua sessão expirou.');
  }
  if (response.status === 413 && options.body instanceof Blob)
    throw new Error('O arquivo ultrapassa o limite do servidor. Use um áudio menor ou confira client_max_body_size no Nginx.');
  const data = await response.json().catch(() => ({}));
  if (!response.ok)
    throw new Error(
      [data.error || 'Não foi possível concluir a operação.', ...(data.details || [])].join('\n'),
    );
  return data;
}
function toast(message, error = false) {
  const element = document.createElement('div');
  element.className = `toast ${error ? 'error' : ''}`;
  element.innerHTML = `${icon(error ? 'circle-alert' : 'circle-check')}<span>${escape(message)}</span>`;
  $('#toasts').append(element);
  icons();
  setTimeout(() => element.remove(), error ? 9000 : 5000);
}
function connectionBanner() {
  if (account.role !== 'manager') return `<div class="alert">${icon('plug-zap')}Peça ao gerente para configurar a integração FLW.</div>`;
  return `<div class="alert">${icon('plug-zap')}<span>Conecte sua conta FLW para carregar canais, templates e conversas. Configure o token no <strong>.env</strong> e reinicie o servidor. <a href="#settings">Ver configuração</a></span></div>`;
}

async function renderPage(silent = false) {
  disposeVoiceRecorder?.();
  const page = window.location.hash.slice(1).split('?')[0];
  state.page = allowedPages.has(page) ? page : account.home;
  const current = ++navigation;
  $('#breadcrumb-title').textContent = titles[state.page];
  document.title = `${titles[state.page]} · Vieira Link`;
  document.querySelectorAll('[data-page]').forEach((link) => {
    const currentPage = link.dataset.page === state.page;
    link.classList.toggle('active', currentPage);
    if (currentPage) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  if (!silent) setMenuOpen(false);
  if (!silent) main.innerHTML = loading();
  try {
    const html = await pages[state.page](current);
    if (current !== navigation) return;
    main.innerHTML = html;
    icons();
    if (state.page === 'conversations' && $('#conversation-more')) {
      const list = $('#conversation-items');
      if (canRemoveChats) enableConversationHold(list);
      list.addEventListener('scroll', () => checkInboxScroll(list), { passive: true });
      showInboxLoadState();
      requestAnimationFrame(() => checkInboxScroll(list));
    }
    if (state.page === 'conversations' && state.selectedConversation) {
      await openConversation(state.selectedConversation.id, false);
    }
  } catch (error) {
    if (current !== navigation) return;
    main.innerHTML =
      pageHeading(titles[state.page], 'Seu workspace, sempre conectado.') +
      `<div class="panel">${empty('Não foi possível carregar', escape(error.message), button('Tentar novamente', 'refresh', 'refresh-cw'), 'cloud-off')}</div>`;
    icons();
  }
}

function chart(activity) {
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - 6 + i);
    const key = d.toISOString().slice(0, 10);
    return {
      label: d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', timeZone: 'UTC' }),
      ...(activity.find((a) => a.day === key) || { total: 0, delivered: 0 }),
    };
  });
  const max = Math.max(4, ...days.map((d) => d.total));
  const points = days.map((d, i) => `${45 + i * 70},${125 - (d.total / max) * 100}`);
  const delivered = days.map((d, i) => `${45 + i * 70},${125 - (d.delivered / max) * 100}`);
  return `<svg class="chart-svg" viewBox="0 0 490 160" role="img" aria-label="Atividade de envios nos últimos sete dias. ${number(days.reduce((s, d) => s + d.total, 0))} registros atualizados.">
    <defs><linearGradient id="chart-gradient" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#76b1fa" stop-opacity=".2"/><stop offset="100%" stop-color="#76b1fa" stop-opacity="0"/></linearGradient></defs>
    ${[0, 1, 2, 3, 4].map((i) => `<line class="chart-grid" x1="40" y1="${25 + i * 25}" x2="478" y2="${25 + i * 25}"/><text x="0" y="${29 + i * 25}">${Math.round(max * (1 - i / 4))}</text>`).join('')}
    <path class="chart-area" d="M45,125 L${points.join(' L')} L465,125 Z"/><polyline class="chart-line" points="${points.join(' ')}"/><polyline class="chart-delivered" points="${delivered.join(' ')}" fill="none" stroke-width="2"/>
    ${days.map((d, i) => `<text x="${45 + i * 70}" y="151" text-anchor="middle">${d.label}</text>`).join('')}</svg>`;
}
function campaignTable(rows, compact = false) {
  if (!rows.length)
    return empty(
      'Nenhuma campanha para exibir',
      'Crie uma campanha com um template aprovado e uma lista de destinatários.',
      button('Criar primeira campanha', 'new-campaign', 'plus', 'primary small'),
      'send',
      compact,
    );
  return `<div class="table-wrap"><table><thead><tr><th>Campanha</th><th>Status</th><th>Destinatários</th><th>Entregues</th><th>Criada em</th><th></th></tr></thead><tbody>${rows
    .map(
      (c) => `<tr>
    <td><div class="cell-title"><span class="row-icon">${icon('send')}</span><div class="table-primary">${escape(c.name)}<small>${escape(c.list_name)}</small></div></div></td><td>${badge(c.status)}</td><td>${number(c.total)}</td><td>${number(c.delivered)} <span class="muted">/ ${number(c.total)}</span></td><td>${date(c.created_at)}</td><td><button class="icon-button" data-action="campaign-details" data-id="${c.id}" title="Ver campanha" aria-label="Ver campanha ${escape(c.name)}">${icon('ellipsis')}</button></td></tr>`,
    )
    .join('')}</tbody></table></div>`;
}
const pages = {
  async dashboard() {
    const data = await api('/overview');
    state.configured = data.configured;
    state.campaigns = data.campaigns;
    updateConnection(data.configured);
    const ready = [data.configured, data.contacts > 0, data.lists > 0, data.campaigns.length > 0];
    const activityCount = data.activity.reduce((sum, day) => sum + day.total, 0);
    const readyCount = ready.filter(Boolean).length;
    const deliveryShare = data.totals.total
      ? `${Math.round((data.totals.delivered / data.totals.total) * 100)}% dos destinatários`
      : 'Sem destinatários ainda';
    const metrics = [
      ['Envios aceitos', data.totals.accepted, 'send', '', 'Recebidos pela FLW'],
      ['Entregues', data.totals.delivered, 'check-check', 'green', deliveryShare],
      ['Mensagens lidas', data.totals.read, 'eye', 'purple', 'Leituras confirmadas'],
      ['Contatos', data.contacts, 'users-round', 'orange', `${number(data.lists)} ${data.lists === 1 ? 'lista cadastrada' : 'listas cadastradas'}`],
    ];
    const steps = [
      ['Configurar integração', 'settings'],
      ['Adicionar contatos', 'contacts'],
      ['Organizar uma lista', 'lists'],
      ['Criar primeira campanha', 'campaigns'],
    ];
    return pageHeading(
      'Visão geral',
      'Acompanhe os envios e a atividade do seu WhatsApp.',
      button('Nova campanha', 'new-campaign'),
    ) + `
      <section class="stats-grid" aria-label="Indicadores acumulados">
        ${metrics.map(([label, value, glyph, color, foot]) => `
          <article class="stat-card">
            <div class="stat-top"><h2>${label}</h2><span class="stat-icon ${color}">${icon(glyph)}</span></div>
            <div class="stat-value">${number(value)}</div><div class="stat-foot">${foot}</div>
          </article>`).join('')}
      </section>
      <div class="dashboard-grid">
        <section class="panel activity-panel">
          <div class="panel-head">
            <h2>Atividade de mensagens</h2>
            <span class="period-label">${icon('calendar-days')}Últimos 7 dias</span>
          </div>
          <div class="chart">
            <div class="chart-summary"><strong>${number(activityCount)}</strong><span>destinatários com atualização no período (UTC)</span></div>
            ${chart(data.activity)}
            <div class="chart-legend"><span><i class="legend-line"></i>Destinatários</span><span><i class="legend-line pale"></i>Entregues</span></div>
          </div>
        </section>
        <section class="panel shortcuts">
          <div class="panel-head"><h2>Ações rápidas</h2></div>
          <button class="shortcut" data-action="import-contacts"><span>${icon('file-up')}</span><span><strong>Importar números</strong><small>Cole contatos ou carregue CSV e TXT</small></span></button>
          <a class="shortcut" href="#conversations"><span>${icon('inbox')}</span><span><strong>Abrir caixa de entrada</strong><small>Ler e responder conversas</small></span></a>
          <a class="shortcut" href="#templates"><span>${icon('panels-top-left')}</span><span><strong>Consultar templates</strong><small>Ver modelos aprovados para envio</small></span></a>
        </section>
      </div>
      <section class="panel"><div class="panel-head"><h2>Campanhas recentes</h2><a href="#campaigns" class="button ghost">Ver todas</a></div>${campaignTable(data.campaigns.slice(0, 4), true)}</section>
      ${readyCount < steps.length ? `<section class="panel setup-panel"><div class="panel-head"><h2>Configuração inicial</h2><span class="period-label">${readyCount} de ${steps.length} etapas</span></div>
        <div class="setup-list">${steps.map(([label, route], index) => `<a class="setup-step" href="#${route}"><span class="step-number ${ready[index] ? 'done' : ''}">${icon(ready[index] ? 'check' : 'circle')}</span><strong>${label}</strong><span class="sr-only">${ready[index] ? 'Concluída' : 'Pendente'}</span></a>`).join('')}</div></section>` : ''}`;
  },
  async campaigns() {
    state.campaigns = await api('/campaigns');
    return (
      pageHeading(
        'Campanhas',
        'Crie, acompanhe e gerencie suas campanhas de WhatsApp.',
        button('Nova campanha', 'new-campaign'),
      ) +
      `<div class="toolbar"><div class="tabs">${[
        ['all', 'Todas'],
        ['draft', 'Rascunhos'],
        ['running', 'Em andamento'],
        ['paused', 'Pausadas'],
        ['completed', 'Processadas'],
      ]
        .map(
          ([key, label]) =>
            `<button class="tab ${state.campaignFilter === key ? 'active' : ''}" data-action="filter-campaigns" data-filter="${key}">${label}</button>`,
        )
        .join(
          '',
        )}</div>${button('Atualizar', 'refresh', 'refresh-cw', '')}</div><div class="panel" id="campaign-table">${campaignTable(state.campaigns.filter((c) => state.campaignFilter === 'all' || c.status === state.campaignFilter))}</div>`
    );
  },
  async lists() {
    state.lists = await api('/lists');
    return (
      pageHeading(
        'Listas de contatos',
        'Organize sua audiência em listas e personalize suas campanhas.',
        button('Nova lista', 'new-list', 'folder-plus'),
      ) +
      `<div class="list-grid">${state.lists.map((list) => `<article class="list-card"><div class="list-card-top"><span class="folder-icon ${list.color}">${icon('folder-open')}</span><div class="card-actions"><button class="icon-button" data-action="edit-list" data-id="${list.id}" aria-label="Editar lista ${escape(list.name)}">${icon('pencil')}</button><button class="icon-button" data-action="delete-list" data-id="${list.id}" aria-label="Excluir lista ${escape(list.name)}">${icon('trash-2')}</button></div></div><h3>${escape(list.name)}</h3><p>${escape(list.description || 'Uma lista pronta para novas conexões.')}</p><div class="list-card-footer"><span class="list-count"><strong>${number(list.contact_count)}</strong> contatos</span><div class="list-actions"><button class="button ghost" data-action="list-contacts" data-id="${list.id}">Ver contatos</button>${list.contact_count >= 2 ? `<button class="button" data-action="split-list" data-id="${list.id}">${icon('split')}Dividir lista</button>` : ''}</div></div><small class="muted">${number(list.opted_in_count)} com autorização de envio</small></article>`).join('')}<button class="list-card-new" data-action="new-list">${icon('folder-plus')}Criar uma nova lista</button></div>`
    );
  },
  async contacts() {
    [state.contacts, state.lists] = await Promise.all([api('/contacts'), api('/lists')]);
    return (
      pageHeading(
        'Contatos',
        `${number(state.contacts.length)} contatos cadastrados no painel.`,
        button('Adicionar em lote', 'import-contacts', 'upload', '') +
          button('Novo contato', 'new-contact', 'user-plus'),
      ) +
      `<div class="filter-bar contact-filters">
        <label for="contact-search">Buscar contato<span class="search-field">${icon('search')}<input type="search" id="contact-search" placeholder="Nome, telefone ou e-mail" value="${escape(state.search)}"></span></label>
        <label for="contact-list-filter">Lista de contatos<select id="contact-list-filter"><option value="">Todas as listas</option>${state.lists.map((l) => `<option value="${escape(l.id)}" ${state.contactList === l.id ? 'selected' : ''}>${escape(l.name)}</option>`).join('')}</select></label>
      </div><div class="panel" id="contacts-table">${contactsTable()}</div>`
    );
  },
  async templates(current) {
    if (!state.configured)
      return (
        pageHeading(
          'Templates de mensagem',
          'Seus templates aprovados, prontos para iniciar uma conversa.',
        ) +
        connectionBanner()
      );
    const channels = (await api('/channels')).filter((channel) => channel.active && /cloudapi|dialog360/i.test(channel.type));
    if (current !== navigation) return;
    const heading = pageHeading('Templates de mensagem', 'Escolha um modelo aprovado para iniciar uma campanha.');
    if (!channels.length) return heading + `<div class="panel">${empty('Nenhum canal oficial ativo', 'Confira os canais WhatsApp vinculados à conta FLW.', '', 'smartphone')}</div>`;
    const selected = [state.templateChannel, state.conversationChannel, account.inboxChannel]
      .find((id) => channels.some((channel) => channel.id === id))
      || (channels.length === 1 ? channels[0].id : '');
    const filter = `<form id="template-filter" class="filter-bar template-filters">
      <label for="template-channel">Canal WhatsApp<select id="template-channel" required>
        <option value="" disabled ${selected ? '' : 'selected'}>Selecione um canal</option>
        ${channels.map((c) => `<option value="${escape(c.id)}" ${selected === c.id ? 'selected' : ''}>${escape([c.identity?.displayName || c.name || 'WhatsApp', c.numberFormatted || c.number].filter(Boolean).join(' · '))}</option>`).join('')}
      </select></label>
      <button class="button primary" type="submit">${icon('list-filter')}Filtrar templates</button>
    </form>`;
    if (!selected) return heading + filter + `<div class="panel">${empty('Escolha um canal', 'Selecione o número e clique em Filtrar templates para consultar os modelos.', '', 'panels-top-left')}</div>`;
    let models;
    try {
      models = await api(`/templates?channelId=${encodeURIComponent(selected)}`);
    } catch (error) {
      return heading + filter + `<div class="alert error" role="alert">${escape(error.message)}</div>`;
    }
    if (current !== navigation) return;
    state.templateChannel = selected;
    state.templates = models.filter((t) => t.channelId === selected && t.active && !t.archived && String(t.status).toUpperCase() === 'APPROVED');
    return (
      heading + filter +
      (state.templates.length
        ? `<div class="list-grid">${state.templates.map((t) => `<article class="template-card"><span class="badge green">${icon('check-check')}Aprovado</span><h3>${escape(t.name)}</h3><div class="message-preview">${escape(t.text || 'Template com mídia ou conteúdo interativo.')}</div><div class="template-card-footer"><span>${number(t.params?.length)} variáveis · ${escape(t.fileType && t.fileType !== 'UNDEFINED' ? t.fileType.toLowerCase() : 'texto')}</span><button class="button ghost" data-action="use-template" data-id="${escape(t.id)}">Usar template</button></div></article>`).join('')}</div>`
        : `<div class="panel">${empty('Nenhum template aprovado neste canal', 'Os modelos ativos aparecem aqui após a aprovação na FLW.', '', 'panels-top-left')}</div>`)
    );
  },
  async conversations(current) {
    if (!state.configured)
      return (
        pageHeading('Caixa de entrada', 'Acompanhe suas conversas e continue de onde parou.') +
        connectionBanner()
      );
    const data = await inboxPage();
    if (current !== navigation) return;
    inboxStream = { navigation: current, depth: 1, more: data.hasMorePages, checkedAt: Date.now(), loading: false, error: false };
    inboxStream.selection = null;
    state.conversationChannel = data.channelId;
    watchInbox(data.channelId);
    state.conversations = data.items || [];
    if (state.selectedConversation?.peerKey) state.selectedConversation =
      state.conversations.find(c => c.peerKey === state.selectedConversation.peerKey) || state.selectedConversation;
    const channels = data.channels || [];
    const channelLabel = (channel) => escape([channel.name, channel.number].filter(Boolean).join(' · '));
    const channelField = channels.length === 1
      ? `<div class="inbox-channel">${icon('smartphone')}<span>${channelLabel(channels[0])}</span></div>`
      : `<select id="conversation-channel" aria-label="Canal WhatsApp"><option value="">Escolha um canal WhatsApp</option>${channels.map((channel) => `<option value="${escape(channel.id)}" ${channel.id === data.channelId ? 'selected' : ''}>${channelLabel(channel)}</option>`).join('')}</select>`;
    const heading = `<div class="page-heading inbox-heading"><h1>Caixa de entrada</h1>
      ${button('Atualizar lista', 'conversation-refresh', 'refresh-cw', '')}</div>`;
    if (!channels.length) {
      if (account.role === 'agent') return heading + `<div class="panel">${empty('WhatsApp indisponível', 'Peça ao gerente para vincular um número ativo ao seu login em Usuários.', '', 'smartphone')}</div>`;
      return heading + `<div class="panel">${empty('Nenhum canal WhatsApp disponível', 'Confira os canais associados ao token nas configurações da FLW.', '', 'inbox')}</div>`;
    }
    return heading + `
      <div class="inbox" id="inbox">
        <section class="conversation-list" aria-label="Lista de conversas">
          <div class="conversation-list-head">
            <div class="inbox-list-title"><div><h2>Conversas</h2><small>${data.channelId ? channelLabel(channels.find(c => c.id === data.channelId)) : 'Selecione o canal de atendimento'}</small></div>
              ${data.channelId && canRemoveChats ? `<button class="icon-button inbox-filter-button" type="button" data-action="start-chat-selection" aria-label="Selecionar conversas" title="Selecionar conversas">${icon('list-checks')}</button>` : ''}
              <button class="icon-button inbox-filter-button" type="button" data-action="toggle-inbox-filters" aria-controls="inbox-filters" aria-label="Filtros de canal e período" aria-expanded="${!data.channelId || state.inboxFiltersOpen}">${icon('sliders-horizontal')}Filtros</button></div>
            ${data.channelId && canRemoveChats ? `<div class="chat-selection-bar" hidden>
              <button type="button" class="icon-button inbox-filter-button" data-action="cancel-chat-selection" aria-label="Cancelar seleção" title="Cancelar seleção">${icon('x')}</button>
              <strong role="status" id="chat-selection-count"></strong>
              <button type="button" class="button danger" data-action="delete-chat-selection">Apagar</button></div>` : ''}
            <div id="inbox-filters" class="inbox-filter-fields" ${!data.channelId || state.inboxFiltersOpen ? '' : 'hidden'}>
              <div class="filter-field"><span>Canal WhatsApp</span>${channelField}</div>
              ${data.channelId ? `<label>Última interação<select id="conversation-days">${[
                ['1', 'Últimas 24 horas'], ['7', 'Últimos 7 dias'], ['30', 'Últimos 30 dias'], ['90', 'Últimos 90 dias'],
              ].map(([days, label]) => `<option value="${days}" ${days === state.conversationDays ? 'selected' : ''}>${label}</option>`).join('')}</select></label>` : ''}
            </div>
            ${data.channelId ? `<div class="search-field">${icon('search')}<input id="conversation-search" type="search" placeholder="Buscar nome ou telefone" aria-label="Buscar entre as conversas carregadas" value="${escape(state.conversationSearch)}"></div>
              <div class="inbox-segments" role="group" aria-label="Filtrar conversas">
                <button type="button" data-action="filter-inbox-rows" data-mode="all" aria-pressed="${!state.unreadOnly}">Todas</button>
                <button type="button" data-action="filter-inbox-rows" data-mode="unread" aria-pressed="${state.unreadOnly}">Não lidas <b>${number(state.conversations.filter(c => c.unreadCount > 0).length)}</b></button>
              </div>` : ''}
          </div>
          <div class="conversation-items" id="conversation-items">
            <div id="conversation-rows">${data.channelId ? conversationItems() : empty('Escolha um canal', 'Selecione o número que você quer acompanhar.', '', 'smartphone', true)}</div>
            ${data.channelId ? '<div id="conversation-more" class="conversation-more"></div>' : ''}
          </div>
        </section>
        <section class="conversation-thread" id="conversation-thread">
          ${idleThread()}
        </section>
      </div>`;
  },
  async users() {
    const [users, channels] = await Promise.all([
      api('/users'),
      state.configured ? api('/users/channels').catch(() => null) : [],
    ]);
    state.users = users;
    state.staffChannels = channels || [];
    const channelNames = new Map(state.staffChannels.map(c => [c.id, staffChannelLabel(c)]));
    return pageHeading('Usuários', 'Gerencie o acesso da equipe ao painel.', button('Criar usuário', 'new-user', 'user-plus')) +
      (channels === null ? '<p class="alert">Não foi possível carregar os números de WhatsApp. Atualize a página para tentar novamente.</p>' : '') +
      `<div class="panel table-wrap"><table><thead><tr><th>Usuário</th><th>Perfil</th><th>WhatsApp de atendimento</th><th>Acesso</th><th></th></tr></thead><tbody>${state.users.map(user => `<tr>
        <td><strong>${escape(user.username)}</strong></td><td>${staffRoles[user.role]}</td>
        <td>${user.role === 'agent' ? escape(user.channelId ? channelNames.get(user.channelId) || 'Número indisponível' : 'Aguardando vínculo') : '—'}</td>
        <td><span class="badge ${user.active ? 'green' : ''}">${user.active ? 'Ativo' : 'Desativado'}</span></td>
        <td>${user.role === 'manager' ? 'Conta do servidor' : `<button class="button ghost" data-action="edit-user" data-id="${escape(user.id)}" aria-label="Editar ${escape(user.username)}">${icon('pencil')}Editar</button>`}</td>
      </tr>`).join('')}</tbody></table></div>`;
  },
  async settings() {
    const data = await api('/settings');
    updateConnection(data.configured);
    return (
      pageHeading(
        'Configurações',
        'Gerencie a integração e confira as configurações do workspace.',
      ) +
      `<div class="settings-grid"><section class="panel"><div class="panel-head"><div><h2>Integração FLW Chat</h2><p>Seus canais e mensagens em um só lugar.</p></div><span class="stat-icon">${icon('plug-zap')}</span></div><div class="settings-body"><div class="settings-row"><div><strong>Token da API</strong><small>${data.configured ? 'Token configurado no servidor. Teste para validar.' : 'Adicione seu token permanente no arquivo .env.'}</small></div><span class="badge ${data.configured ? 'green' : 'orange'}">${data.configured ? 'Configurado' : 'Não configurado'}</span></div><div class="settings-row"><div><strong>Endereço da API</strong><small>Servidor usado nas requisições</small></div><code>${escape(data.apiBase)}</code></div><div class="settings-row"><div><strong>Intervalo entre envios</strong><small>Fila persistente com processamento individual</small></div><span class="badge blue">${data.sendInterval / 1000}s / contato</span></div><div class="settings-row"><div><strong>Callbacks de entrega</strong><small>${data.webhookConfigured ? `Último evento: ${data.lastWebhook ? date(data.lastWebhook) + ' às ' + time(data.lastWebhook) : 'nenhum recebido'}` : 'Opcional. Configure PUBLIC_URL e WEBHOOK_SECRET.'}</small></div><span class="badge ${data.webhookConfigured ? 'green' : ''}">${data.webhookConfigured ? 'Configurado' : 'Não configurado'}</span></div><div class="settings-row"><div><strong>Administrador</strong><small>Usuário definido em ADMIN_USERNAME</small></div><span class="badge">${escape(data.username)}</span></div><div class="settings-row"><div><strong>Validar integração</strong><small>Consulta seus canais sem enviar mensagens.</small></div>${button('Testar conexão', 'test-connection', 'activity', 'primary', data.configured ? '' : 'disabled')}</div><div id="connection-result"></div></div></section>
      <aside class="settings-guide">${icon('book-open')}<h3>Conecte em poucos passos</h3><p>O token fica protegido no servidor. Ele não é enviado ao navegador.</p><ol><li>Na FLW, abra <strong>Ajustes → Integrações → Integração via API</strong>.</li><li>Copie seu token permanente.</li><li>Preencha <strong>FLW_API_TOKEN</strong> no arquivo <strong>.env</strong> deste projeto.</li><li>Reinicie o servidor e teste a conexão.</li></ol><a class="button" href="https://flwchat.readme.io/reference/autentica%C3%A7%C3%A3o" target="_blank" rel="noreferrer">${icon('external-link')}Consultar documentação</a><p>As respostas são consultadas diretamente na API. O webhook é opcional para atualizar as entregas.</p></aside></div>`
    );
  },
};

function updateConnection(configured, verified = false) {
  const element = $('#connection-badge');
  state.configured = configured;
  state.connectionVerified = configured && (verified || state.connectionVerified);
  element.classList.toggle('connected', configured);
  element.innerHTML = `<span class="status-dot"></span>${state.connectionVerified ? 'Conexão verificada' : configured ? 'Token configurado' : 'Conexão pendente'}`;
}
function contactsTable() {
  const query = state.search.toLocaleLowerCase();
  const rows = state.contacts.filter(
    (c) =>
      (!state.contactList || c.lists.some((l) => l.id === state.contactList)) &&
      `${c.name} ${c.phone} ${c.email}`.toLocaleLowerCase().includes(query),
  );
  if (!rows.length)
    return empty(
      state.contacts.length ? 'Nenhum contato encontrado' : 'Nenhum contato cadastrado',
      state.contacts.length
        ? 'Experimente outro nome ou selecione uma lista diferente.'
        : 'Cadastre um contato, cole vários números ou importe um arquivo CSV ou TXT.',
      button('Adicionar contato', 'new-contact', 'user-plus', 'primary small'),
      'users-round',
    );
  return `<div class="table-wrap"><table><thead><tr><th>Contato</th><th>WhatsApp</th><th>Listas</th><th>Permissão de envio</th><th></th></tr></thead><tbody>${rows
    .map(
      (c) =>
        `<tr><td><div class="cell-title"><span class="avatar">${escape(initials(c.name))}</span><div class="table-primary">${escape(c.name)}<small>${escape(c.email || 'Sem e-mail')}</small></div></div></td><td>${escape(phone(c.phone))}</td><td>${
          c.lists.length
            ? c.lists
                .slice(0, 2)
                .map((l) => `<span class="badge blue">${escape(l.name)}</span>`)
                .join(' ') + (c.lists.length > 2 ? ` +${c.lists.length - 2}` : '')
            : '<span class="muted">Sem lista</span>'
        }</td><td><span class="badge ${c.opted_in ? 'green' : 'orange'}">${c.opted_in ? 'Autorizado' : 'Sem autorização'}</span></td><td><div class="row-actions"><button class="icon-button" data-action="edit-contact" data-id="${c.id}" aria-label="Editar ${escape(c.name)}">${icon('pencil')}</button><button class="icon-button" data-action="delete-contact" data-id="${c.id}" aria-label="Excluir ${escape(c.name)}">${icon('trash-2')}</button></div></td></tr>`,
    )
    .join('')}</tbody></table></div>`;
}

function showModal(title, subtitle, body, footer = '', wide = false, formId = '') {
  campaignWatch = null;
  modal.classList.remove('composer-modal', 'sticker-modal');
  modal.classList.toggle('wide', wide);
  $('#modal-content').innerHTML =
    `${formId ? `<form id="${formId}" class="modal-form">` : ''}<div class="modal-header"><div><h2 id="modal-title">${title}</h2><p>${subtitle}</p></div><button type="button" class="icon-button" data-action="close-modal" aria-label="Fechar janela">${icon('x')}</button></div><div class="modal-body">${body}</div><div class="alert error modal-error" id="modal-error" role="alert"></div>${footer ? `<div class="modal-footer">${footer}</div>` : ''}${formId ? '</form>' : ''}`;
  modal.setAttribute('aria-labelledby', 'modal-title');
  if (!modal.open) modal.showModal();
  icons();
}
const cancelButton = '<button type="button" class="button" data-action="close-modal">Cancelar</button>';
function formFooter(text) {
  return `${cancelButton}<button type="submit" class="button primary">${icon('check')}${text}</button>`;
}
function bindForm(id, handler) {
  $(`#${id}`).addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const submit = $('button[type="submit"]', form);
    const errorBox = $('#modal-error');
    errorBox.classList.remove('visible');
    submit.disabled = true;
    try {
      await handler(new FormData(form), form);
    } catch (error) {
      errorBox.textContent = error.message;
      errorBox.classList.add('visible');
    } finally {
      submit.disabled = false;
    }
  });
}
function confirmDialog({ title, text, label = 'Confirmar', danger = false, action, refresh = () => renderPage(true) }) {
  showModal(
    title,
    'Confira antes de continuar.',
    `<p class="muted">${text}</p>`,
    `${cancelButton}<button type="submit" class="button ${danger ? 'danger' : 'primary'}">${label}</button>`,
    false,
    'confirmation-form',
  );
  bindForm('confirmation-form', async () => {
    await action();
    modal.close();
    await refresh();
  });
}
function listModal(list) {
  showModal(
    list ? 'Editar lista' : 'Nova lista',
    'Organize seus contatos por público, interesse ou campanha.',
    `<div class="form-stack"><label>Nome da lista${list ? '' : ' (opcional)'}<input name="name" ${list ? 'required' : ''} maxlength="120" placeholder="${list ? 'Nome da lista' : 'Nome automático se ficar em branco'}" value="${escape(list?.name)}" autofocus></label><label>Descrição<textarea name="description" maxlength="500" placeholder="Para quem é esta lista?">${escape(list?.description)}</textarea></label><label>Cor da lista<select name="color">${[
      ['blue', 'Azul'],
      ['purple', 'Lilás'],
      ['green', 'Verde'],
      ['orange', 'Laranja'],
    ]
      .map(([v, label]) => `<option value="${v}" ${list?.color === v ? 'selected' : ''}>${label}</option>`)
      .join('')}</select></label></div>`,
    formFooter(list ? 'Salvar alterações' : 'Criar lista'),
    false,
    'list-form',
  );
  bindForm('list-form', async (form) => {
    const result = await api(list ? `/lists/${list.id}` : '/lists', {
      method: list ? 'PUT' : 'POST',
      body: Object.fromEntries(form),
    });
    modal.close();
    toast(list ? 'Lista atualizada.' : `Lista criada: ${result.name}.`);
    await renderPage(true);
  });
}
async function splitListModal(list) {
  const { planDivision, partName } = await import('/js/list-division.js');
  const total = list.contact_count;
  showModal('Dividir lista', `${escape(list.name)} · ${number(total)} contatos`,
    `<div class="form-stack">
      <div class="form-grid">
        <label>Como dividir<select name="method">
          <option value="size">Por contatos em cada lista</option>
          <option value="half">Em duas metades</option>
          <option value="parts">Por quantidade de listas</option>
        </select></label>
        <label id="split-value-field"><span id="split-value-label"></span><input type="number" name="value" step="1" inputmode="numeric" required></label>
      </div>
      <label>Nome base das novas listas<input name="baseName" value="${escape(list.name)}" required maxlength="120"></label>
      <div class="division-preview" aria-live="polite"><strong id="division-summary"></strong><ul id="division-parts"></ul></div>
      <p class="field-hint">A lista original será preservada. Os contatos serão distribuídos na ordem em que foram adicionados à lista.</p>
    </div>`, formFooter('Salvar novas listas'), false, 'split-list-form');
  const form = $('#split-list-form');
  const method = form.elements.namedItem('method');
  const quantity = form.elements.namedItem('value');
  const baseName = form.elements.namedItem('baseName');
  const submit = $('button[type="submit"]', form);
  function options() {
    return {
      mode: method.value === 'size' ? 'size' : 'parts',
      value: method.value === 'half' ? 2 : quantity.valueAsNumber,
      baseName: baseName.value.trim(),
      expectedTotal: total,
    };
  }
  function preview() {
    const input = options();
    const plan = planDivision(total, input.mode, input.value);
    const valid = Boolean(plan && input.baseName);
    submit.disabled = !valid;
    const summary = $('#division-summary');
    const parts = $('#division-parts');
    parts.replaceChildren();
    if (!valid) {
      summary.textContent = input.baseName ? 'Escolha uma quantidade que forme pelo menos duas listas com contatos.' : 'Informe um nome base para as listas.';
      return;
    }
    summary.textContent = `${number(plan.count)} novas listas · ${number(total)} contatos`;
    const indexes = plan.count > 4 ? [0, 1, -1, plan.count - 1] : Array.from({ length: plan.count }, (_, i) => i);
    parts.innerHTML = indexes.map(i => {
      if (i < 0) return `<li class="muted">… e mais ${number(plan.count - 3)} listas intermediárias</li>`;
      const size = plan.sizeAt(i);
      return `<li><span>${escape(partName(input.baseName, i, plan.count))}</span><small>${number(size)} ${size === 1 ? 'contato' : 'contatos'}</small></li>`;
    }).join('');
  }
  function selectMethod() {
    const bySize = method.value === 'size';
    quantity.disabled = method.value === 'half';
    $('#split-value-field').hidden = quantity.disabled;
    $('#split-value-label').textContent = bySize ? 'Contatos por lista' : 'Quantidade de listas';
    quantity.min = bySize ? 1 : 2;
    quantity.max = bySize ? total - 1 : total;
    quantity.value = bySize ? Math.min(50, total - 1) : 2;
    preview();
  }
  method.value = total > 50 ? 'size' : 'half';
  selectMethod();
  method.addEventListener('change', selectMethod);
  quantity.addEventListener('input', preview);
  baseName.addEventListener('input', preview);
  bindForm('split-list-form', async () => {
    const result = await api(`/lists/${list.id}/split`, { method: 'POST', body: options() });
    modal.close();
    toast(`${number(result.created)} novas listas salvas.`);
    await renderPage(true);
  });
}
function staffChannelLabel(channel) {
  return [channel.name, channel.number].filter(Boolean).join(' · ');
}
function staffModal(user) {
  const editing = Boolean(user);
  const staffRole = user?.role || 'agent';
  showModal(editing ? 'Editar usuário' : 'Criar usuário',
    editing ? 'Salvar alterações encerra as sessões anteriores deste usuário.' : 'Defina o login da pessoa e as áreas que ela poderá acessar.',
    `<div class="form-stack">
      <label>Usuário<input name="username" autocomplete="off" required minlength="3" maxlength="80" pattern="[a-zA-Z0-9._\\-]{3,80}" value="${escape(user?.username || '')}" ${editing ? 'readonly' : 'autofocus'}></label>
      <label>${editing ? 'Nova senha (opcional)' : 'Senha'}<input name="password" type="password" autocomplete="new-password" minlength="10" maxlength="256" ${editing ? '' : 'required'} placeholder="Pelo menos 10 caracteres"></label>
      <label>Perfil<select name="role"><option value="agent" ${staffRole === 'agent' ? 'selected' : ''}>Atendente</option><option value="sender" ${staffRole === 'sender' ? 'selected' : ''}>Enviador</option></select></label>
      <div id="staff-channel-field"><label>WhatsApp de atendimento<select name="channelId">
        <option value="">Selecione o número do atendente</option>
        ${state.staffChannels.map(c => `<option value="${escape(c.id)}" ${c.id === user?.channelId ? 'selected' : ''}>${escape(staffChannelLabel(c))}</option>`).join('')}
      </select></label><p class="field-hint">${state.staffChannels.length ? 'Este login atende e recebe notificações apenas deste número.' : 'Confira a integração FLW para disponibilizar um número de atendimento.'}</p></div>
      ${editing ? `<label class="check-label"><input type="checkbox" name="active" ${user.active ? 'checked' : ''}>Acesso ativo</label>` : ''}
    </div>`, formFooter(editing ? 'Salvar alterações' : 'Criar usuário'), false, 'staff-form');
  const staffForm = $('#staff-form');
  function updateChannelField() {
    const assigned = staffForm.elements.role.value === 'agent';
    const active = !editing || staffForm.elements.active.checked;
    $('#staff-channel-field').hidden = !assigned;
    staffForm.elements.channelId.disabled = !assigned || !active;
    staffForm.elements.channelId.required = assigned && active;
    if (assigned && !user?.channelId && state.staffChannels.length === 1) staffForm.elements.channelId.value = state.staffChannels[0].id;
  }
  staffForm.elements.role.addEventListener('change', updateChannelField);
  staffForm.elements.active?.addEventListener('change', updateChannelField);
  updateChannelField();
  bindForm('staff-form', async (form) => {
    const body = { role: form.get('role') };
    if (form.get('channelId')) body.channelId = form.get('channelId');
    if (editing) body.active = form.has('active');
    else body.username = form.get('username');
    if (form.get('password')) body.password = form.get('password');
    await api(editing ? `/users/${user.id}` : '/users', { method: editing ? 'PUT' : 'POST', body });
    modal.close();
    toast(editing ? 'Acesso atualizado.' : 'Usuário criado.');
    await renderPage(true);
  });
}
async function contactModal(contact) {
  state.lists = await api('/lists');
  showModal(
    contact ? 'Editar contato' : 'Novo contato',
    'Mantenha as informações da sua audiência organizadas.',
    `<div class="form-stack"><label>Nome completo<input name="name" required maxlength="120" placeholder="Ex.: Marina Oliveira" value="${escape(contact?.name)}" autofocus></label><div class="form-grid"><label>WhatsApp com DDI e DDD<input name="phone" required inputmode="tel" placeholder="55 91 99999-9999" value="${escape(contact?.phone)}"><p class="field-hint">Inclua o código do país. Ex.: 55 para Brasil.</p></label><label>E-mail <span class="muted">(opcional)</span><input name="email" type="email" placeholder="contato@empresa.com" value="${escape(contact?.email)}"></label></div><div><span class="field-label">Adicionar às listas</span>${state.lists.length ? `<div class="check-grid">${state.lists.map((l) => `<label class="check-label"><input type="checkbox" name="listIds" value="${l.id}" ${contact?.lists.some((item) => item.id === l.id) || (!contact && state.contactList === l.id) ? 'checked' : ''}>${escape(l.name)}</label>`).join('')}</div>` : '<p class="field-hint">Você pode criar listas e associar este contato depois.</p>'}</div>
      ${contact ? `<label>Permissão de envio<select name="permission"><option value="0" ${contact.opted_in ? '' : 'selected'}>Sem autorização</option><option value="1" ${contact.opted_in ? 'selected' : ''}>Autorizado</option></select></label>` : ''}</div>`,
    formFooter(contact ? 'Salvar alterações' : 'Adicionar contato'),
    false,
    'contact-form',
  );
  bindForm('contact-form', async (form) => {
    const permission = form.get('permission');
    await api(contact ? `/contacts/${contact.id}` : '/contacts', {
      method: contact ? 'PUT' : 'POST',
      body: {
        name: form.get('name'),
        phone: form.get('phone'),
        email: form.get('email'),
        ...(contact && permission !== String(contact.opted_in) ? { optedIn: permission === '1' } : {}),
        listIds: form.getAll('listIds'),
      },
    });
    modal.close();
    toast('Contato salvo com sucesso.');
    await renderPage(true);
  });
}
async function importModal() {
  return openEasyImport();
}

async function campaignModal() {
  return openEasyCampaign();
}

function campaignActions(campaign) {
  const id = campaign.id;
  const pending = campaign.deliveries.filter((d) => d.status === 'pending').length;
  let actions = '';
  if (['draft', 'paused'].includes(campaign.status))
    actions += button(
      campaign.status === 'paused' ? `Continuar (${pending} pendentes)` : 'Revisar e disparar',
      'start-campaign',
      'send',
      'primary',
      `data-id="${id}"`,
    );
  if (campaign.status === 'running')
    actions += button('Pausar campanha', 'pause-campaign', 'pause', '', `data-id="${id}"`);
  if (['draft', 'paused', 'running'].includes(campaign.status))
    actions += button('Cancelar campanha', 'cancel-campaign', 'circle-x', '', `data-id="${id}"`);
  if (campaign.deliveries.length)
    actions += button('Atualizar entregas', 'sync-campaign', 'refresh-cw', '', `data-id="${id}"`);
  return actions;
}
const deliveryRow = d => `<tr><td>${escape(d.name)}</td><td>${escape(phone(d.phone))}</td><td>${badge(d.status)}</td><td class="text-break">${escape(d.error || '—')}</td></tr>`;
function deliveryTable(deliveries) {
  return deliveries.length
    ? `<div class="table-wrap"><table><thead><tr><th>Contato</th><th>Telefone</th><th>Status</th><th>Detalhes</th></tr></thead><tbody>${deliveries.map(deliveryRow).join('')}</tbody></table></div>`
    : `<div class="alert">${icon('info')}Os destinatários serão definidos no início do disparo, considerando a lista e as autorizações atuais.</div>`;
}
let campaignWatch;
let campaignOpenRequest = 0;
async function campaignDetails(id) {
  const request = ++campaignOpenRequest;
  const page = navigation;
  const [campaign, lists] = await Promise.all([api(`/campaigns/${id}`), api('/lists')]);
  if (request !== campaignOpenRequest || page !== navigation) return;
  const authorized = lists.find((list) => list.id === campaign.list_id)?.opted_in_count || 0;
  const content = `<div class="detail-bar"><div><span>Status</span><strong>${badge(campaign.status)}</strong></div><div><span>Destinatários</span><strong>${number(campaign.status === 'draft' ? authorized : campaign.deliveries.length)}</strong></div><div><span>Lista</span><strong>${escape(campaign.list_name)}</strong></div><div><span>Template</span><strong>${escape(campaign.template_name)}</strong></div></div><div class="template-preview"><div class="message-preview">${escape(templateText(campaign.template_text, JSON.parse(campaign.parameters)))}</div></div><div class="review-variables">${Object.entries(
    JSON.parse(campaign.parameters),
  )
    .map(
      ([key, value]) =>
        `<div><span>${escape(friendlyVariable(key))}</span><strong>${escape(value)}</strong></div>`,
    )
    .join(
      '',
    )}</div><p class="field-hint">As entregas são atualizadas automaticamente enquanto esta janela estiver aberta. “Processada” indica que a fila local terminou. Um envio em andamento pode terminar após pausar ou cancelar.</p>
    <p class="field-hint" role="status" id="delivery-sync-note" hidden></p><div id="campaign-deliveries">${deliveryTable(campaign.deliveries)}</div>`;
  showModal(
    escape(campaign.name),
    campaign.status === 'draft'
      ? 'Confira a mensagem, as variáveis e os destinatários antes de confirmar.'
      : 'Acompanhe o resultado de cada destinatário.',
    content,
    campaignActions(campaign),
    true,
  );
  campaignWatch = { campaign, authorized, nextSync: 0, nextRead: 0 };
  void syncCampaignDeliveries(campaignWatch);
}

function watching(watch) {
  return watch && watch === campaignWatch && modal.open && !document.hidden;
}
function deliveryNotice(watch) {
  const note = $('#delivery-sync-note');
  note.textContent = watch.readError || watch.syncError || '';
  note.hidden = !note.textContent;
}
async function readCampaignDeliveries(watch) {
  if (!watching(watch) || watch.reading || Date.now() < watch.nextRead) return;
  watch.reading = true;
  try {
    const previous = watch.campaign;
    const campaign = await api(`/campaigns/${previous.id}?since=${encodeURIComponent(previous.revision)}`);
    if (!watching(watch)) return;
    watch.readError = '';
    if (campaign.unchanged) return;
    const table = $('#campaign-deliveries');
    const rows = $('tbody', table)?.rows;
    if (previous.deliveries.length !== campaign.deliveries.length ||
        campaign.deliveries.some((d, i) => d.id !== previous.deliveries[i].id)) {
      table.innerHTML = deliveryTable(campaign.deliveries);
    } else {
      campaign.deliveries.forEach((d, i) => {
        if (d.status !== previous.deliveries[i].status) rows[i].cells[2].innerHTML = badge(d.status);
        if (d.error !== previous.deliveries[i].error) rows[i].cells[3].textContent = d.error || '—';
      });
    }
    if (campaign.status !== previous.status || campaign.deliveries.length !== previous.deliveries.length) {
      const fields = $('.detail-bar', modal).querySelectorAll('strong');
      fields[0].innerHTML = badge(campaign.status);
      fields[1].textContent = number(campaign.status === 'draft' ? watch.authorized : campaign.deliveries.length);
      $('.modal-header p', modal).textContent = 'Acompanhe o resultado de cada destinatário.';
    }
    const actions = campaignActions(campaign);
    if (actions !== campaignActions(previous)) {
      const footer = $('.modal-footer', modal);
      if (footer) footer.innerHTML = actions;
      else if (actions) $('#modal-content').insertAdjacentHTML('beforeend', `<div class="modal-footer">${actions}</div>`);
      icons();
    }
    watch.campaign = campaign;
  } catch {
    watch.readError = 'Não foi possível atualizar a lista. Nova tentativa automática em instantes.';
    watch.nextRead = Date.now() + 15000;
  } finally {
    watch.reading = false;
    if (watching(watch)) deliveryNotice(watch);
  }
}
function awaitingConfirmation(campaign) {
  return campaign.deliveries.some(d => d.provider_id && !['read', 'failed', 'deleted'].includes(d.status));
}
async function syncCampaignDeliveries(watch, manual = false) {
  if (!watching(watch) || watch.syncing) return;
  if (!manual && (Date.now() < watch.nextSync || !awaitingConfirmation(watch.campaign))) return;
  watch.syncing = true;
  try {
    await api(`/campaigns/${watch.campaign.id}/sync${manual ? '' : '?auto=1'}`, { method: 'POST' });
    watch.syncError = '';
    watch.nextSync = Date.now() + 20000;
  } catch (error) {
    watch.syncError = `${error.message} Nova tentativa automática em instantes.`;
    watch.nextSync = Date.now() + 60000;
  } finally {
    watch.syncing = false;
    if (watching(watch)) {
      deliveryNotice(watch);
      await readCampaignDeliveries(watch);
    }
  }
}
function refreshOpenCampaign() {
  const watch = campaignWatch;
  if (!watching(watch)) return;
  if (['completed', 'cancelled'].includes(watch.campaign.status) && !awaitingConfirmation(watch.campaign) &&
      !watch.campaign.deliveries.some(d => d.status === 'sending')) return;
  void readCampaignDeliveries(watch);
  void syncCampaignDeliveries(watch);
}
setInterval(refreshOpenCampaign, 8000);
document.addEventListener('visibilitychange', refreshOpenCampaign);
modal.addEventListener('close', () => { if (!modal.open) campaignWatch = null; });

const replyDrafts = new Map();
const pendingReplies = new Set();
const draftKey = (id) => {
  const row = state.conversations.find(c => c.id === id) || (state.selectedConversation?.id === id ? state.selectedConversation : null);
  return state.conversationChannel + '/' + (row?.peerKey || id);
};
let inboxStream;
function updateChatSelection() {
  const bar = $('.chat-selection-bar');
  if (!bar) return;
  const selection = inboxStream.selection;
  $('#conversation-rows').classList.toggle('selecting-chats', Boolean(selection));
  bar.hidden = !selection;
  $('.inbox-list-title').hidden = Boolean(selection);
  const count = selection?.size || 0;
  $('#chat-selection-count').textContent = count === 1 ? '1 selecionada' : `${number(count)} selecionadas`;
  $('[data-action="delete-chat-selection"]', bar).disabled = !count;
  for (const row of document.querySelectorAll('#conversation-rows .conversation-item')) {
    const checked = selection?.has(row.dataset.peer) || false;
    row.classList.toggle('batch-checked', checked);
    row.setAttribute('aria-pressed', String(selection ? checked : state.selectedConversation?.id === row.dataset.id));
  }
}
function toggleChatSelection(peer) {
  const selection = inboxStream.selection ??= new Set();
  if (selection.has(peer)) selection.delete(peer);
  else selection.add(peer);
  updateChatSelection();
}
function enableConversationHold(list) {
  let press;
  let suppressClick = false;
  function cancelHold() {
    clearTimeout(press?.timer);
    press = null;
  }
  list.addEventListener('pointerdown', event => {
    cancelHold();
    suppressClick = false;
    const row = event.target.closest('.conversation-item');
    if (!row || !event.isPrimary || event.button !== 0) return;
    const peer = row.dataset.peer;
    press = { id: event.pointerId, x: event.clientX, y: event.clientY, timer: setTimeout(() => {
      if (!list.isConnected || document.hidden || modal.open || !press) return;
      const underFinger = document.elementFromPoint(press.x, press.y)?.closest('.conversation-item');
      if (underFinger?.dataset.peer !== peer) return;
      suppressClick = true;
      toggleChatSelection(peer);
    }, 500) };
  });
  list.addEventListener('pointermove', event => {
    if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 9) cancelHold();
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave', 'scroll']) list.addEventListener(type, cancelHold, { passive: true });
  list.addEventListener('contextmenu', event => {
    if (event.target.closest('.conversation-item') && (press || suppressClick)) event.preventDefault();
  });
  list.addEventListener('click', event => {
    if (suppressClick && event.detail !== 0) {
      event.preventDefault();
      event.stopPropagation();
      suppressClick = false;
    }
  }, true);
}
function inboxPage(depth = 1) {
  const query = new URLSearchParams({ page: depth, days: state.conversationDays, continuous: '1' });
  if (state.conversationChannel) query.set('channelId', state.conversationChannel);
  return api(`/conversations?${query}`);
}
function showInboxLoadState() {
  const footer = $('#conversation-more');
  if (!footer) return;
  let html = '';
  if (inboxStream.loading) html = '<span role="status">Carregando conversas…</span>';
  else if (inboxStream.error) html = '<button type="button" class="button ghost" data-action="more-conversations">Falha ao carregar · Tentar novamente</button>';
  else if (inboxStream.more && (state.unreadOnly || state.conversationSearch.trim())) {
    html = '<button type="button" class="button ghost" data-action="more-conversations">Buscar em mais conversas</button>';
  }
  if (footer.innerHTML !== html) footer.innerHTML = html;
}
function checkInboxScroll(list) {
  if (!list.isConnected || !list.clientHeight || !inboxStream?.more || inboxStream.loading || inboxStream.error) return;
  if ((state.unreadOnly || state.conversationSearch.trim()) && !list.scrollTop) return;
  if (list.scrollHeight - list.scrollTop - list.clientHeight < 140) void loadMoreConversations();
}
async function loadMoreConversations() {
  const stream = inboxStream;
  if (!stream?.more || stream.loading || stream.navigation !== navigation) return;
  const current = navigation;
  stream.loading = true;
  stream.error = false;
  showInboxLoadState();
  try {
    const data = await inboxPage(stream.depth + 1);
    if (current !== navigation || stream !== inboxStream) return;
    const previous = state.conversations;
    state.conversations = data.items || [];
    stream.depth++;
    stream.more = data.hasMorePages;
    stream.checkedAt = Date.now();
    if (previous.length && !state.unreadOnly && !state.conversationSearch.trim() && state.conversations.length > previous.length &&
        JSON.stringify(previous) === JSON.stringify(state.conversations.slice(0, previous.length))) {
      $('#conversation-rows').insertAdjacentHTML('beforeend', conversationItems(state.conversations.slice(previous.length)));
      updateUnreadBadge();
    } else updateInboxRows();
  } catch {
    stream.error = true;
  } finally {
    stream.loading = false;
    if (current === navigation && stream === inboxStream) {
      showInboxLoadState();
      const list = $('#conversation-items');
      if (list) requestAnimationFrame(() => checkInboxScroll(list));
    }
  }
}
function updateInboxRows() {
  const list = $('#conversation-items');
  const rows = $('#conversation-rows');
  if (!rows || !list) return;
  const rect = list.getBoundingClientRect();
  const anchor = list.scrollTop && document.elementFromPoint(rect.left + 12, Math.max(0, rect.top) + 2)?.closest('.conversation-item');
  const offset = anchor && anchor.getBoundingClientRect().top;
  const focused = document.activeElement.closest('.conversation-item')?.dataset.peer;
  rows.innerHTML = conversationItems();
  if (anchor) {
    const replacement = rows.querySelector(`[data-peer="${CSS.escape(anchor.dataset.peer)}"]`);
    if (replacement) list.scrollTop += replacement.getBoundingClientRect().top - offset;
  }
  if (focused) rows.querySelector(`[data-peer="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  updateUnreadBadge();
  if (!state.selectedConversation) $('#conversation-thread').innerHTML = idleThread();
  showInboxLoadState();
  icons();
}
function updateUnreadBadge() {
  const badge = $('.inbox-segments [data-mode="unread"] b');
  if (badge) badge.textContent = number(state.conversations.filter(c => c.unreadCount > 0).length);
}

function visibleConversations() {
  const query = state.conversationSearch.trim().toLocaleLowerCase('pt-BR');
  const digits = query.replace(/\D/g, '');
  const phoneQuery = digits && /^[+\d\s().-]+$/.test(query);
  return state.conversations.filter((c) => (!state.unreadOnly || c.unreadCount > 0) && (
    phoneQuery
      ? String(c.contactDetails?.phonenumber || '').replace(/\D/g, '').includes(digits)
      : (c.contactDetails?.name || c.title || '').toLocaleLowerCase('pt-BR').includes(query)
  ));
}

function idleThread() {
  const rows = visibleConversations();
  const next = rows.find(c => c.unreadCount > 0) || rows[0];
  const action = next ? `<button class="button primary" data-action="open-conversation" data-id="${escape(next.id)}">${icon('message-square')}${next.unreadCount > 0 ? 'Abrir primeira não lida' : 'Abrir conversa mais recente'}</button>` : '';
  return `<div class="thread-empty">${empty('Selecione uma conversa', 'Escolha um contato na lista para consultar o histórico e responder.', action, 'messages-square')}</div>`;
}

function conversationItems(rows = visibleConversations()) {
  const query = state.conversationSearch.trim();
  if (!rows.length)
    return empty(
      query ? 'Nenhum resultado nas conversas carregadas' : state.unreadOnly ? 'Nenhuma conversa não lida entre as carregadas' : 'Nenhuma conversa no período',
      query ? 'Tente outro nome ou número.' : state.unreadOnly ? 'Use Todas para ver as conversas lidas.' : 'Abra os filtros para selecionar um período maior.',
      '',
      'messages-square',
      true,
    );
  return rows
    .map(
      (c) => {
        const selected = state.selectedConversation?.id === c.id;
        const checked = inboxStream.selection?.has(c.peerKey) || false;
        const updated = c.lastInteractionDate || c.createdAt;
        const today = updated && new Date(updated).toDateString() === new Date().toDateString();
        const draft = replyDrafts.get(state.conversationChannel + '/' + (c.peerKey || c.id));
        return `<button type="button" class="conversation-item ${selected ? 'active' : ''} ${checked ? 'batch-checked' : ''}" aria-pressed="${inboxStream.selection ? checked : selected}" data-action="open-conversation" data-id="${escape(c.id)}" data-peer="${escape(c.peerKey)}"><span class="avatar ${c.unreadCount ? 'mint' : ''}">${escape(initials(c.contactDetails?.name || c.title))}</span><span class="conversation-item-content"><strong>${escape(c.contactDetails?.name || c.title || c.number || 'Contato')}</strong><span class="conversation-snippet">${draft ? '<b>Rascunho</b> ' + escape(draft) : escape(c.lastMessageText || 'Ver conversa')}</span></span><span class="conversation-meta"><small>${today ? time(updated) : date(updated)}</small>${c.unreadCount ? `<span class="badge blue" aria-label="${number(c.unreadCount)} não lidas">${number(c.unreadCount)}</span>` : ''}</span></button>`;
      },
    )
    .join('');
}
let conversationRequest = 0;
let syncVisibleThread;
let threadSyncBusy = false;
let inboxRetryAt = 0;
let inboxWakePending = false;
let inboxEvents;
function watchInbox(channel) {
  const url = channel && new URL('/api/conversations/events?channelId=' + encodeURIComponent(channel), location.origin).href;
  if (url && inboxEvents?.url === url) return;
  inboxEvents?.close();
  inboxEvents = null;
  if (url && 'EventSource' in window && !document.hidden) {
    inboxEvents = new EventSource(url);
    inboxEvents.onmessage = () => syncInbox(true);
  }
}
async function syncInbox(full = false) {
  if (state.page !== 'conversations' || !state.conversationChannel || !$('#conversation-more') || document.hidden || modal.open || (!full && Date.now() < inboxRetryAt)) return;
  if (inboxStream?.navigation !== navigation || inboxStream.loading) return;
  if (threadSyncBusy) { inboxWakePending = true; return; }
  threadSyncBusy = true;
  const current = navigation;
  const stream = inboxStream;
  const depth = stream.depth;
  const outdated = () => current !== navigation || stream !== inboxStream || stream.depth !== depth || stream.loading;
  try {
    let entire = full || depth === 1 || Date.now() - (stream.checkedAt || 0) > 60000;
    let data = await inboxPage(entire ? depth : 1);
    if (outdated() || data.channelId !== state.conversationChannel) return;
    const head = data.items || [];
    if (!entire && data.hasMorePages && head.some((row, index) => row.peerKey !== state.conversations[index]?.peerKey)) {
      data = await inboxPage(depth);
      if (outdated()) return;
      entire = true;
    }
    const replaceAll = entire || !data.hasMorePages;
    const incoming = data.items || [];
    const changed = JSON.stringify(incoming) !== JSON.stringify(replaceAll ? state.conversations : state.conversations.slice(0, incoming.length));
    if (changed) state.conversations = replaceAll ? incoming : [...head, ...state.conversations.slice(head.length)];
    if (entire || !data.hasMorePages) {
      stream.more = data.hasMorePages;
      stream.checkedAt = Date.now();
    }
    const selected = state.selectedConversation;
    const latest = selected && state.conversations.find(c => c.peerKey === selected.peerKey);
    const voice = $('#voice-recorder');
    if (latest && latest.id !== selected.id && !pendingReplies.size && (!voice || voice.hidden)) {
      await openConversation(latest.id, false);
    } else if (syncVisibleThread) {
      await syncVisibleThread();
    }
    if (current !== navigation || !$('#conversation-items')) return;
    if (changed) updateInboxRows();
    else showInboxLoadState();
  } catch {
    inboxRetryAt = Date.now() + 15000;
  } finally {
    threadSyncBusy = false;
    if (inboxWakePending) { inboxWakePending = false; void syncInbox(true); }
  }
}
setInterval(syncInbox, 5000);
document.addEventListener('visibilitychange', () => {
  watchInbox(!document.hidden && state.page === 'conversations' && state.conversationChannel);
  if (!document.hidden) void syncInbox();
});
navigator.serviceWorker?.addEventListener('message', event => {
  if (event.data?.type === 'inbox-changed') void syncInbox();
});
function conversationPath(id, route, page) {
  const query = new URLSearchParams({ channelId: state.conversationChannel });
  if (page) query.set('page', page);
  return `/conversations/${encodeURIComponent(id)}${route ? '/' + route : ''}?${query}`;
}

let disposeVoiceRecorder;

function clearRemovedConversation(conversation) {
  disposeVoiceRecorder?.();
  replyDrafts.delete(draftKey(conversation.id));
  state.conversations = state.conversations.filter(row => row.peerKey !== conversation.peerKey);
  state.selectedConversation = null;
  syncVisibleThread = null;
  conversationRequest++;
  $('#inbox')?.classList.remove('thread-open');
  updateInboxRows();
}

async function openConversation(id, reset = true) {
  const conversation = state.conversations.find((c) => c.id === id)
    || (state.selectedConversation?.id === id ? state.selectedConversation : null);
  if (!conversation) return;
  disposeVoiceRecorder?.();
  state.selectedConversation = conversation;
  const request = ++conversationRequest;
  syncVisibleThread = null;
  const thread = $('#conversation-thread');
  if (!thread) return;
  $('#inbox').classList.add('thread-open');
  document
    .querySelectorAll('.conversation-item')
    .forEach((row) => {
      row.classList.toggle('active', row.dataset.id === id);
      row.setAttribute('aria-pressed', String(inboxStream.selection ? inboxStream.selection.has(row.dataset.peer) : row.dataset.id === id));
    });
  const name = conversation.contactDetails?.name || conversation.title || 'Contato';
  const threadHeader = (status = '') => `<header class="thread-head">
    <button type="button" class="icon-button thread-back hidden" data-action="back-conversations" aria-label="Voltar às conversas">${icon('chevron-left')}</button>
    <span class="avatar">${escape(initials(name))}</span>
    <div class="thread-contact"><strong>${escape(name)}</strong>${conversation.contactDetails?.phonenumber ? `<small>${escape(phone(conversation.contactDetails.phonenumber))}</small>` : ''}</div>
    ${status ? `<span class="badge ${status === 'ACTIVE' ? 'green' : 'orange'}">${status === 'ACTIVE' ? 'Janela aberta' : status === 'NOT_STARTED' ? 'Aguardando resposta' : status === 'EXPIRED' ? 'Janela encerrada' : 'Janela a confirmar'}</span>
      <button type="button" class="icon-button" data-action="reload-conversation" aria-label="Atualizar mensagens" title="Atualizar mensagens">${icon('refresh-cw')}</button>` : ''}
    ${canRemoveChats ? `<button type="button" class="icon-button thread-delete" data-action="delete-conversation" aria-label="Apagar conversa" title="Apagar conversa">${icon('trash-2')}</button>` : ''}
  </header>`;
  thread.innerHTML = threadHeader() + loading();
  icons();
  try {
    const data = await api(conversationPath(id, 'messages', 1));
    if (request !== conversationRequest || !thread.isConnected) return;
    if (data.removed) return clearRemovedConversation(conversation);
    const active = data.windowStatus === 'ACTIVE';
    const key = draftKey(id);
    const draft = replyDrafts.get(key) || '';
    const sending = pendingReplies.has(key);
    thread.innerHTML = threadHeader(data.windowStatus || 'CLOSED') + `
      <div class="messages" id="messages" role="region" aria-label="Histórico de mensagens" tabindex="0">
        <button type="button" class="history-more" ${data.hasMorePages ? '' : 'hidden'}>Carregar mensagens anteriores</button>
        <div class="chat-history">${messageItems(data)}</div>
      </div>
      ${active ? `<div class="chat-composer">
        <form class="reply-form" id="reply-form">
          <button class="icon-button record-audio" id="record-audio" type="button" title="Gravar áudio" aria-label="Gravar áudio" ${sending ? 'disabled' : ''}>${icon('mic')}</button>
          <textarea id="reply-text" name="text" placeholder="Escreva uma mensagem…" aria-label="Responder a ${escape(name)}" rows="1" required maxlength="4096" ${sending ? 'readonly' : ''}>${escape(draft)}</textarea>
          <button class="button primary chat-send" type="submit" title="Enviar resposta (Ctrl ou ⌘ + Enter)" aria-label="Enviar resposta" ${sending || !draft.trim() ? 'disabled' : ''}>${icon('send')}<span>${sending ? 'Enviando…' : 'Enviar'}</span></button>
        </form>
        <div class="voice-recorder" id="voice-recorder" hidden>
          <button type="button" class="icon-button voice-discard" aria-label="Descartar gravação" title="Descartar gravação">${icon('trash-2')}</button>
          <div class="voice-content"><span class="voice-status" role="status"></span><span class="voice-timer" hidden>0:00</span>
            <audio controls hidden aria-label="Prévia do áudio"></audio></div>
          <button type="button" class="icon-button voice-stop" aria-label="Parar gravação" title="Parar gravação" hidden>${icon('square')}</button>
          <button type="button" class="button primary voice-send" aria-label="Enviar áudio" title="Enviar áudio" hidden>${icon('send')}<span>Enviar áudio</span></button>
        </div>
      </div>` : `<div class="closed-thread"><div><strong>${data.windowStatus === 'EXPIRED' ? 'O prazo de 24 horas para responder terminou' : data.windowStatus === 'NOT_STARTED' ? 'Aguardando a primeira mensagem do contato' : 'Texto livre indisponível no momento'}</strong><p>Cada mensagem do contato abre 24 horas para responder livremente.</p></div><button type="button" class="button" id="thread-template">Enviar modelo</button></div>`}`;
    icons();
    $('#messages').scrollTop = $('#messages').scrollHeight;
    const history = $('.chat-history', thread);
    const scrollArea = $('#messages', thread);
    const older = $('.history-more', thread);
    let loaded = data.items || [];
    let historyPage = 1;
    let revision = data.revision;
    let seenReply = data.replyVersion;
    let replySession = data.sessionId || id;
    let displayedAt = data.seenAt;
    let markedAt = 0;
    let marking = false;
    async function markVisible() {
      if (marking || !displayedAt || displayedAt <= markedAt || document.hidden || modal.open ||
          !history.isConnected || request !== conversationRequest || !scrollArea.getClientRects().length ||
          scrollArea.scrollHeight - scrollArea.clientHeight - scrollArea.scrollTop > 64) return;
      marking = true;
      const until = displayedAt;
      try {
        const result = await api(conversationPath(id, 'read'), { method: 'POST', body: { seenAt: until } });
        markedAt = result.seenAt;
        if (request !== conversationRequest || !history.isConnected) return;
        const row = state.conversations.find(c => c.peerKey === conversation.peerKey);
        if (row && row.incomingAt <= markedAt && row.unreadCount) {
          row.unreadCount = 0;
          updateInboxRows();
        }
      } catch {
        // A próxima sincronização confirma a leitura se a conexão voltar.
      } finally {
        marking = false;
      }
    }
    scrollArea.addEventListener('scroll', markVisible, { passive: true });
    void markVisible();
    $('#thread-template', thread)?.addEventListener('click', () => {
      openThreadTemplate(name, conversationPath(replySession, 'templates'), conversationPath(replySession, 'reply'), seenReply,
        () => history.isConnected && openConversation(id, false));
    });
    let retryAt = 0;
    syncVisibleThread = async () => {
      if (!history.isConnected || older.disabled || pendingReplies.has(key) || Date.now() < retryAt) return;
      try {
        const fresh = await api(conversationPath(id, 'messages', 1) + '&since=' + encodeURIComponent(revision));
        if (!history.isConnected || older.disabled || request !== conversationRequest) return;
        if (fresh.removed) return clearRemovedConversation(conversation);
        if (fresh.unchanged) { void markVisible(); return; }
        revision = fresh.revision;
        seenReply = fresh.replyVersion;
        replySession = fresh.sessionId || id;
        displayedAt = fresh.seenAt;
        if (fresh.windowStatus !== data.windowStatus || fresh.removedAt !== data.removedAt) {
          await openConversation(id, false);
          return;
        }
        if (historyPage === 1) older.hidden = !fresh.hasMorePages;
        if (JSON.stringify(loaded) === JSON.stringify(fresh.items)) { void markVisible(); return; }
        const follow = scrollArea.scrollHeight - scrollArea.clientHeight - scrollArea.scrollTop < 64;
        loaded = historyPage === 1 ? fresh.items || [] :
          [...new Map([...loaded, ...(fresh.items || [])].map(m => [m.id, m])).values()];
        updateMessageHistory(history, loaded);
        if (follow) scrollArea.scrollTop = scrollArea.scrollHeight;
        void markVisible();
      } catch (error) {
        retryAt = Date.now() + 30000;
        if (history.isConnected) toast(error.message, true);
      }
    };
    older?.addEventListener('click', async () => {
      if (older.disabled) return;
      older.disabled = true;
      older.textContent = 'Carregando histórico…';
      try {
        const page = await api(conversationPath(id, 'messages', historyPage + 1));
        if (request !== conversationRequest || !history.isConnected) return;
        if (page.removed) return clearRemovedConversation(conversation);
        if (page.removedAt !== data.removedAt) return openConversation(id, false);
        historyPage++;
        const ids = new Set(loaded.map(message => message.id).filter(Boolean));
        loaded = [...(page.items || []).filter(message => !message.id || !ids.has(message.id)), ...loaded];
        const before = scrollArea.scrollHeight;
        const top = scrollArea.scrollTop;
        updateMessageHistory(history, loaded);
        if (!page.hasMorePages) {
          older.hidden = true;
          scrollArea.focus({ preventScroll: true });
        }
        scrollArea.scrollTop = top + scrollArea.scrollHeight - before;
      } catch (error) {
        if (history.isConnected) toast(error.message, true);
      } finally {
        older.disabled = false;
        older.textContent = 'Carregar mensagens anteriores';
      }
    });
    if (reset && window.matchMedia('(max-width: 760px)').matches) {
      $('.thread-back', thread)?.focus({ preventScroll: true });
    }
    const reply = $('#reply-form');
    if (reply) {
      disposeVoiceRecorder = bindVoiceRecorder(thread, async (audio) => {
        if (!history.isConnected || request !== conversationRequest) throw new Error('Abra a conversa antes de enviar.');
        if (pendingReplies.has(key)) throw new Error('Aguarde o envio em andamento.');
        const path = conversationPath(replySession, 'reply') + '&replyVersion=' + encodeURIComponent(seenReply);
        pendingReplies.add(key);
        try {
          await api(path, { method: 'POST', headers: { 'Content-Type': audio.type.split(';')[0] }, body: audio });
        } finally {
          pendingReplies.delete(key);
          if (history.isConnected && request === conversationRequest) void syncVisibleThread?.();
        }
      });
    }
    reply?.addEventListener('input', () => {
      const value = $('textarea', reply).value;
      if (value) replyDrafts.set(key, value);
      else replyDrafts.delete(key);
      $('button[type="submit"]', reply).disabled = !value.trim() || pendingReplies.has(key);
      const snippet = $('.conversation-item.active .conversation-snippet');
      if (snippet) snippet.textContent = value ? 'Rascunho · ' + value : conversation.lastMessageText || 'Ver conversa';
    });
    reply?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        if (!$('button[type="submit"]', reply).disabled) reply.requestSubmit();
      }
    });
    $('#reply-form')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const submit = $('button[type="submit"]', form);
      const field = $('textarea', form);
      const text = field.value.trim();
      if (!text || pendingReplies.has(key)) return;
      pendingReplies.add(key);
      $('#record-audio', form).disabled = true;
      submit.disabled = true;
      field.readOnly = true;
      $('span', submit).textContent = 'Enviando…';
      try {
        const result = await api(conversationPath(replySession, 'reply'), { method: 'POST', body: { text, replyVersion: seenReply } });
        replyDrafts.delete(key);
        toast(
          `Resposta recebida pela FLW. Status: ${statusMap[result.status?.toLowerCase()]?.[0] || result.status || 'na fila'}.`,
        );
      } catch (error) {
        toast(error.message, true);
        return;
      } finally {
        pendingReplies.delete(key);
        const currentForm = $('#reply-form');
        if (currentForm && draftKey(state.selectedConversation?.id) === key) {
          const currentField = $('textarea', currentForm);
          currentField.readOnly = false;
          $('#record-audio', currentForm).disabled = false;
          $('button[type="submit"]', currentForm).disabled = !currentField.value.trim();
          $('button[type="submit"] span', currentForm).textContent = 'Enviar';
        }
      }
      if ($('#conversation-rows')) updateInboxRows();
      if ($('#conversation-thread') && draftKey(state.selectedConversation?.id) === key) {
        await openConversation(id, false);
      }
    });
  } catch (error) {
    if (request === conversationRequest && thread.isConnected)
      thread.innerHTML = threadHeader() + empty(
        'Não foi possível carregar as mensagens',
        escape(error.message),
        button('Tentar novamente', 'reload-conversation', 'refresh-cw'),
        'cloud-off',
      );
    icons();
  }
}
function bindVoiceRecorder(thread, send) {
  const form = $('#reply-form', thread);
  const mic = $('#record-audio', thread);
  const panel = $('#voice-recorder', thread);
  const status = $('.voice-status', panel);
  const timer = $('.voice-timer', panel);
  const preview = $('audio', panel);
  const stop = $('.voice-stop', panel);
  const discard = $('.voice-discard', panel);
  const submit = $('.voice-send', panel);
  let recorder, stream, interval, url, audio;
  let generation = 0;
  let disposed = false;

  function releaseMicrophone() {
    clearInterval(interval);
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
  }

  function reset(focus = true) {
    generation++;
    if (recorder?.state === 'recording') recorder.stop();
    releaseMicrophone();
    recorder = null;
    audio = null;
    if (url) {
      preview.pause();
      preview.removeAttribute('src');
      preview.load();
      URL.revokeObjectURL(url);
      url = null;
    }
    panel.hidden = preview.hidden = timer.hidden = stop.hidden = submit.hidden = true;
    form.hidden = false;
    discard.disabled = submit.disabled = false;
    if (focus) mic.focus();
  }

  discard.addEventListener('click', () => reset());
  stop.addEventListener('click', () => {
    if (recorder?.state === 'recording') recorder.stop();
  });
  mic.addEventListener('click', async () => {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) {
      toast('Para gravar, abra o painel por HTTPS em um navegador com acesso ao microfone.', true);
      return;
    }
    const mimeType = ['audio/mp4;codecs=mp4a.40.2', 'audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4']
      .find(type => MediaRecorder.isTypeSupported(type));
    if (!mimeType) {
      toast('Este navegador não oferece um formato de gravação compatível.', true);
      return;
    }
    const attempt = ++generation;
    form.hidden = true;
    panel.hidden = false;
    discard.focus();
    status.textContent = 'Aguardando acesso ao microfone…';
    try {
      const input = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (attempt !== generation || !thread.isConnected) {
        input.getTracks().forEach(track => track.stop());
        return;
      }
      stream = input;
      recorder = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64000 });
      const parts = [];
      recorder.addEventListener('dataavailable', event => {
        if (event.data.size) parts.push(event.data);
      });
      recorder.addEventListener('stop', () => {
        if (attempt !== generation) return;
        releaseMicrophone();
        audio = new Blob(parts, { type: parts[0]?.type || mimeType });
        if (!audio.size || audio.size > 16 * 1024 * 1024) {
          reset();
          toast('Não foi possível salvar a gravação. Tente gravar um áudio mais curto.', true);
          return;
        }
        timer.hidden = stop.hidden = true;
        status.textContent = 'Prévia do áudio';
        preview.src = url = URL.createObjectURL(audio);
        preview.hidden = submit.hidden = false;
        submit.focus();
      });
      recorder.addEventListener('error', () => {
        if (attempt !== generation) return;
        reset();
        toast('A gravação foi interrompida. Tente novamente.', true);
      });
      recorder.start();
      const started = performance.now();
      status.textContent = 'Gravando';
      timer.textContent = '0:00';
      timer.hidden = stop.hidden = false;
      stop.focus();
      interval = setInterval(() => {
        const seconds = Math.floor((performance.now() - started) / 1000);
        timer.textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
        if (seconds >= 300 && recorder.state === 'recording') recorder.stop();
      }, 250);
    } catch (error) {
      if (attempt !== generation) return;
      reset();
      toast(error.name === 'NotAllowedError'
        ? 'Permita o acesso ao microfone nas configurações do navegador e tente novamente.'
        : 'Não foi possível iniciar o microfone. Confira o dispositivo e tente novamente.', true);
    }
  });

  submit.addEventListener('click', async () => {
    if (!audio || submit.disabled) return;
    submit.disabled = discard.disabled = true;
    preview.pause();
    status.textContent = 'Enviando áudio…';
    try {
      await send(audio);
      if (!disposed) reset();
      toast('Áudio recebido pela FLW para envio.');
    } catch (error) {
      if (disposed) return;
      status.textContent = 'Prévia do áudio';
      submit.disabled = discard.disabled = false;
      toast(error.message, true);
    }
  });

  return () => {
    disposed = true;
    reset(false);
    disposeVoiceRecorder = null;
  };
}
function mediaUrl(value) {
  if (typeof value !== 'string') return '';
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}
function chatMedia(message) {
  const sticker = message.type === 'STICKER';
  const label = sticker ? 'Figurinha' : 'Áudio';
  const details = message.details || {};
  const files = [details.file, ...(Array.isArray(details.files) ? details.files : []), details.fileAsLink?.file].filter(Boolean);
  const urls = new Set(files.map(f => mediaUrl(f.publicUrl) || mediaUrl(f.publicUrlDownload) ||
    (sticker && mediaUrl(f.thumbnail?.publicUrl))).filter(Boolean));
  if (!urls.size) return `<small>${label} indisponível na FLW.</small>`;
  return [...urls].map(url => sticker
    ? `<button type="button" class="chat-sticker" data-action="view-sticker" aria-label="Ampliar figurinha">
        <img src="${escape(url)}" alt="" width="128" height="128" loading="lazy" referrerpolicy="no-referrer">
      </button>`
    : `<div class="chat-media"><audio controls preload="none" aria-label="Ouvir áudio da conversa" src="${escape(url)}"></audio></div>`).join('');
}
function updateMessageHistory(history, items) {
  const template = document.createElement('template');
  template.innerHTML = messageItems({ items });
  // Conservar os players conectados ao DOM mantém a reprodução durante a sincronização.
  const existing = new Map([...history.querySelectorAll('[data-audio-id]')].map(node => [node.dataset.audioId, node]));
  const retained = new Set();
  for (const node of template.content.querySelectorAll('[data-audio-id]')) {
    const old = existing.get(node.dataset.audioId);
    if (old && (old.querySelector('audio')?.paused === false || old.innerHTML === node.innerHTML)) retained.add(old);
  }
  for (const node of [...history.childNodes]) if (!retained.has(node)) node.remove();
  let cursor = history.firstChild;
  for (const node of [...template.content.childNodes]) {
    const old = existing.get(node.dataset?.audioId);
    if (retained.has(old)) {
      if (old !== cursor) history.insertBefore(old, cursor);
      cursor = old.nextSibling;
      $('.message-time', old).textContent = $('.message-time', node).textContent;
    } else history.insertBefore(node, cursor);
  }
}
function messageItems(data) {
  const messages = [...(data.items || [])].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  let previousDay;
  return messages.length
    ? messages
        .map((m, index) => {
          const day = m.createdAt ? new Date(m.createdAt).toLocaleDateString('pt-BR', { dateStyle: 'long' }) : '';
          const separator = day && day !== previousDay ? `<span class="message-day">${escape(day)}</span>` : '';
          previousDay = day;
          const outgoing = m.direction === 'TO_HUB';
          if (outgoing && String(m.status).toUpperCase() === 'FAILED') {
            return `${separator}<details class="failed-message"><summary>Envio falhou · ${time(m.createdAt)}</summary>
              <p>${escape(m.text || m.type || 'Mensagem')}</p>${m.failedReason ? `<small>${escape(m.failedReason)}</small>` : ''}</details>`;
          }
          const status = outgoing && m.status ? ` · ${escape(statusMap[m.status.toLowerCase()]?.[0] || m.status)}` : '';
          const startsGroup = separator || index === 0 || messages[index - 1].direction !== m.direction;
          const author = outgoing ? 'Equipe' : (state.selectedConversation?.contactDetails?.name || state.selectedConversation?.title || 'Contato');
          const media = ['AUDIO', 'STICKER'].includes(m.type);
          const body = media ? chatMedia(m) + (m.text ? escape(m.text) : '') : escape(m.text || `[${m.type || 'Mídia'} — consulte o arquivo na FLW]`);
          const stickerOnly = m.type === 'STICKER' && !m.text;
          return `${separator}${startsGroup ? `<span class="message-author ${outgoing ? 'from-team' : ''}">${escape(author)}</span>` : ''}<div class="message ${outgoing ? 'outgoing' : ''} ${stickerOnly ? 'message-sticker' : ''}"${m.type === 'AUDIO' && m.id ? ` data-audio-id="${escape(m.id)}"` : ''}>${body}<span class="message-time">${time(m.createdAt)}${status}</span></div>`;
        })
        .join('')
    : empty(
        'Ainda sem mensagens',
        'As mensagens desta conversa aparecerão aqui.',
        '',
        'message-circle',
        true,
      );
}

const actions = {
  'view-sticker': element => {
    const src = mediaUrl($('img', element)?.src);
    if (!src) return;
    showModal('Figurinha', '', `<img src="${escape(src)}" alt="Figurinha ampliada" referrerpolicy="no-referrer">`);
    modal.classList.add('sticker-modal');
  },
  'new-user': () => staffModal(),
  'edit-user': element => staffModal(state.users.find(user => user.id === element.dataset.id)),
  refresh: () => renderPage(true),
  'close-modal': () => modal.close(),
  'go-settings': () => {
    modal.close();
    window.location.hash = 'settings';
  },
  'new-list': () => listModal(),
  'split-list': (element) => splitListModal(state.lists.find(list => list.id === element.dataset.id)),
  'edit-list': (element) => listModal(state.lists.find((l) => l.id === element.dataset.id)),
  'delete-list': (element) =>
    confirmDialog({
      title: 'Excluir esta lista?',
      text: 'Os contatos serão preservados. Apenas a lista e seus vínculos serão removidos.',
      label: 'Excluir lista',
      danger: true,
      action: () => api(`/lists/${element.dataset.id}`, { method: 'DELETE' }),
    }),
  'list-contacts': (element) => {
    state.contactList = element.dataset.id;
    state.search = '';
    window.location.hash = 'contacts';
  },
  'new-contact': () => contactModal(),
  'edit-contact': (element) => contactModal(state.contacts.find((c) => c.id === element.dataset.id)),
  'delete-contact': (element) =>
    confirmDialog({
      title: 'Excluir este contato?',
      text: 'O contato será removido de todas as listas. O histórico de campanhas será preservado e os envios pendentes para ele serão ignorados.',
      label: 'Excluir contato',
      danger: true,
      action: () => api(`/contacts/${element.dataset.id}`, { method: 'DELETE' }),
    }),
  'import-contacts': () => importModal(),
  'download-csv': () => {
    const url = URL.createObjectURL(
      new Blob(['\uFEFFnome,telefone,email\r\n'], { type: 'text/csv;charset=utf-8;' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = 'modelo-contatos.csv';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
  'filter-campaigns': (element) => {
    state.campaignFilter = element.dataset.filter;
    document.querySelectorAll('.tab').forEach((tab) => tab.classList.toggle('active', tab === element));
    $('#campaign-table').innerHTML = campaignTable(
      state.campaigns.filter((c) => state.campaignFilter === 'all' || c.status === state.campaignFilter),
    );
    icons();
  },
  'new-campaign': () => campaignModal(),
  'campaign-details': (element) => campaignDetails(element.dataset.id),
  'start-campaign': async (element) => {
    const campaign = await api(`/campaigns/${element.dataset.id}`);
    const lists = await api('/lists');
    const list = lists.find((l) => l.id === campaign.list_id);
    const total =
      campaign.status === 'paused'
        ? campaign.deliveries.filter((d) => d.status === 'pending').length
        : list?.opted_in_count || 0;
    if (!total) throw new Error('Não há contatos autorizados pendentes para enviar nesta campanha.');
    confirmDialog({
      title: `Enviar para ${number(total)} contato(s)?`,
      text: `A campanha <strong>${escape(campaign.name)}</strong> enviará o template <strong>${escape(campaign.template_name)}</strong> pelo número <strong>${escape(phone(campaign.sender))}</strong>. Os envios serão reais e poderão gerar cobrança na sua conta Meta/FLW.`,
      label: 'Confirmar disparo',
      action: async () => {
        await api(`/campaigns/${campaign.id}/start`, { method: 'POST', body: { confirmed: true } });
        toast('Campanha iniciada. Acompanhe os envios nos detalhes.');
      },
    });
  },
  'pause-campaign': async (element) => {
    await api(`/campaigns/${element.dataset.id}/pause`, { method: 'POST' });
    toast('Campanha pausada. O envio atual poderá terminar.');
    await campaignDetails(element.dataset.id);
  },
  'cancel-campaign': (element) =>
    confirmDialog({
      title: 'Cancelar campanha?',
      text: 'Os destinatários pendentes não receberão a mensagem. Um envio já em andamento poderá terminar.',
      label: 'Cancelar campanha',
      danger: true,
      action: () => api(`/campaigns/${element.dataset.id}/cancel`, { method: 'POST' }),
    }),
  'sync-campaign': () => syncCampaignDeliveries(campaignWatch, true),
  'test-connection': async () => {
    const data = await api('/connection/test', { method: 'POST' });
    updateConnection(true, true);
    $('#connection-result').innerHTML =
      `<div class="alert">${icon('circle-check')}${escape(data.message)}</div>`;
    icons();
    toast('Conexão validada com sucesso.');
  },
  'open-conversation': (element) => {
    if (element.dataset.peer && inboxStream.selection) return toggleChatSelection(element.dataset.peer);
    return openConversation(element.dataset.id);
  },
  'start-chat-selection': () => {
    inboxStream.selection = new Set();
    updateChatSelection();
    $('.conversation-item')?.focus({ preventScroll: true });
  },
  'cancel-chat-selection': () => {
    inboxStream.selection = null;
    updateChatSelection();
    $('[data-action="start-chat-selection"]')?.focus({ preventScroll: true });
  },
  'delete-chat-selection': () => {
    const selected = new Set(inboxStream.selection);
    if (!selected.size) return;
    const channel = state.conversationChannel;
    const current = navigation;
    const quantity = selected.size === 1 ? '1 conversa' : `${number(selected.size)} conversas`;
    confirmDialog({
      title: `Apagar ${quantity}?`,
      text: 'A exclusão remove o histórico selecionado da caixa de entrada de toda a equipe deste número.',
      danger: true,
      label: `Apagar ${quantity}`,
      action: async () => {
        await api(`/conversations?channelId=${encodeURIComponent(channel)}`, { method: 'DELETE', body: { peers: [...selected] } });
        for (const peer of selected) replyDrafts.delete(channel + '/' + peer);
        if (current !== navigation) return;
        // Descartar respostas iniciadas antes da exclusão e manter o trecho carregado da lista.
        inboxStream = { ...inboxStream, selection: null, loading: false, error: false };
        state.conversations = state.conversations.filter(row => !selected.has(row.peerKey));
        if (selected.has(state.selectedConversation?.peerKey)) clearRemovedConversation(state.selectedConversation);
        else updateInboxRows();
        updateChatSelection();
        toast(selected.size === 1 ? 'Conversa apagada.' : `${number(selected.size)} conversas apagadas.`);
      },
      refresh: () => current === navigation && syncInbox(true),
    });
  },
  'delete-conversation': () => {
    const conversation = state.selectedConversation;
    if (!conversation) return;
    const path = conversationPath(conversation.id);
    const name = conversation.contactDetails?.name || conversation.title || 'este contato';
    confirmDialog({
      title: 'Apagar conversa?',
      text: `O histórico de <strong>${escape(name)}</strong> será removido da caixa de entrada de toda a equipe deste número. Uma nova mensagem poderá iniciar outro histórico no painel.`,
      label: 'Apagar conversa',
      danger: true,
      action: async () => {
        await api(path, { method: 'DELETE' });
        clearRemovedConversation(conversation);
        toast('Conversa apagada da caixa de entrada.');
      },
    });
  },
  'reload-conversation': () => openConversation(state.selectedConversation.id, false),
  'toggle-inbox-filters': (element) => {
    const filters = $('#inbox-filters');
    filters.hidden = !filters.hidden;
    state.inboxFiltersOpen = !filters.hidden;
    element.setAttribute('aria-expanded', String(!filters.hidden));
  },
  'filter-inbox-rows': (element) => {
    state.unreadOnly = element.dataset.mode === 'unread';
    document.querySelectorAll('.inbox-segments button').forEach(button => {
      button.setAttribute('aria-pressed', String(button === element));
    });
    $('#conversation-items').scrollTop = 0;
    updateInboxRows();
  },
  'back-conversations': () => {
    disposeVoiceRecorder?.();
    syncVisibleThread = null;
    conversationRequest++;
    const previous = state.selectedConversation?.id;
    state.selectedConversation = null;
    $('#inbox').classList.remove('thread-open');
    updateInboxRows();
    const row = [...document.querySelectorAll('.conversation-item')].find(item => item.dataset.id === previous);
    (row || $('#conversation-search'))?.focus({ preventScroll: true });
  },
  'conversation-refresh': () => state.conversationChannel ? syncInbox(true) : renderPage(true),
  'more-conversations': loadMoreConversations,
};

document.addEventListener('click', async (event) => {
  const element = event.target.closest('[data-action]');
  if (!element || element.disabled) return;
  const action = actions[element.dataset.action];
  if (!action) return;
  event.preventDefault();
  element.disabled = true;
  try {
    await action(element);
  } catch (error) {
    toast(error.message, true);
  } finally {
    element.disabled = false;
  }
});
document.addEventListener('submit', (event) => {
  if (event.target.id !== 'template-filter') return;
  event.preventDefault();
  state.templateChannel = $('#template-channel').value;
  renderPage();
});
document.addEventListener('input', (event) => {
  if (event.target.id === 'contact-search') {
    state.search = event.target.value;
    $('#contacts-table').innerHTML = contactsTable();
    icons();
  }
  if (event.target.id === 'conversation-search') {
    state.conversationSearch = event.target.value;
    $('#conversation-items').scrollTop = 0;
    updateInboxRows();
  }
});
document.addEventListener('change', (event) => {
  if (event.target.id === 'contact-list-filter') {
    state.contactList = event.target.value;
    $('#contacts-table').innerHTML = contactsTable();
    icons();
  }
  if (['conversation-channel', 'conversation-days'].includes(event.target.id)) {
    if (event.target.id === 'conversation-channel') state.conversationChannel = event.target.value;
    else state.conversationDays = event.target.value;
    state.conversationSearch = '';
    state.inboxFiltersOpen = false;
    state.selectedConversation = null;
    renderPage();
  }
});
function setMenuOpen(open) {
  $('#sidebar').classList.toggle('open', open);
  $('#menu-toggle').setAttribute('aria-expanded', String(open));
  $('.app-shell').inert = open;
  $('#skip-content').inert = open;
  if (open) $('#sidebar .active')?.focus();
}
$('#menu-toggle').addEventListener('click', () => setMenuOpen(!$('#sidebar').classList.contains('open')));
function closeMenu() {
  setMenuOpen(false);
  $('#menu-toggle').focus();
}
$('#menu-close').addEventListener('click', closeMenu);
$('#sidebar-overlay').addEventListener('click', closeMenu);
window.matchMedia('(max-width: 760px)').addEventListener('change', () => setMenuOpen(false));
$('#sidebar').addEventListener('click', (event) => {
  if (event.target.closest('a') && $('#sidebar').classList.contains('open')) closeMenu();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && $('#sidebar').classList.contains('open')) closeMenu();
  else if (event.key === 'Escape' && !modal.open && state.page === 'conversations' && inboxStream?.selection) actions['cancel-chat-selection']();
});
$('#skip-content').addEventListener('click', (event) => {
  event.preventDefault();
  main.focus();
});
window.addEventListener('hashchange', () => {
  watchInbox(null);
  syncVisibleThread = null;
  modal.close();
  state.selectedConversation = null;
  renderPage();
});
setInterval(async () => {
  if (document.hidden || modal.open || refreshBusy || !['dashboard', 'campaigns'].includes(state.page)) return;
  refreshBusy = true;
  try {
    const controlFocused = document.activeElement !== main && main.contains(document.activeElement);
    if (!controlFocused) await renderPage(true);
  } catch (error) {
    toast(error.message, true);
  } finally {
    refreshBusy = false;
  }
}, 15000);
updateConnection(state.configured);
renderPage();
