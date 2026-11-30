import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { fixture, authenticate } from './helpers.js';
import { applyProviderStatus } from '../src/services/campaigns.js';
import { FlwClient } from '../src/services/flw.js';
import { customerMessage, recordPushEvent, incomingEventId, scanIncoming } from '../src/services/incoming-push.js';
import { randomUUID, createECDH, randomBytes } from 'node:crypto';

let f, agent, csrf;
beforeEach(async () => {
  f = fixture();
  agent = request.agent(f.app);
  csrf = await authenticate(agent);
});
afterEach(() => {
  f.campaigns.stop();
  f.db.close();
});
const post = (path, body = {}) => agent.post(`/api${path}`).set('x-csrf-token', csrf).send(body);

test('rolagem mantém as conversas anteriores e agrupa sessões do mesmo contato entre lotes', async () => {
  const rows = Array.from({ length: 43 }, (_, i) => ({
    ...f.conversations[0], id: randomUUID(), number: String(5583999990000 + i),
  }));
  const sessions = [...rows.slice(0, 20), { ...rows[0], id: randomUUID() }, ...rows.slice(20)];
  f.flw.sessions = async (_channel, _after, page) => ({
    items: sessions.slice((page - 1) * 20, page * 20), hasMorePages: sessions.length > page * 20,
  });
  for (const depth of [1, 2, 3]) {
    const response = await agent.get('/api/conversations?continuous=1&page=' + depth).expect(200);
    assert.deepEqual(response.body.items.map(c => c.number), rows.slice(0, depth * 20).map(c => c.number));
    assert.equal(response.body.hasMorePages, depth < 3);
  }
});

test('seleção múltipla valida o canal de todo o lote antes de apagar e preserva as outras conversas', async () => {
  const base = f.conversations[0];
  for (const number of ['5583999991001', '5583999991002']) {
    f.conversations.push({ ...base, id: randomUUID(), number });
  }
  const path = '/api/conversations';
  const rows = (await agent.get(path).expect(200)).body.items;
  const peers = rows.slice(0, 2).map(row => row.peerKey);
  const login = { username: 'atendente', password: 'senha-da-equipe', role: 'agent', channelId: f.channelId };
  await post('/users', login).expect(201);
  const staff = request.agent(f.app);
  const token = await authenticate(staff, login.username, login.password);
  const remove = (channel, keys) => staff.delete(path + '?channelId=' + channel).set('x-csrf-token', token).send({ peers: keys });
  await remove(randomUUID(), peers).expect(403);
  await remove(f.channelId, [...peers, 'session:' + randomUUID()]).expect(404);
  assert.equal((await agent.get(path).expect(200)).body.items.length, 3);
  await remove(f.channelId, [...peers, peers[0]]).expect(200, { removed: 2 });
  assert.deepEqual((await agent.get(path).expect(200)).body.items.map(row => row.peerKey), [rows[2].peerKey]);
});

test('exclusão pelo atendente limpa o histórico do canal também para o gerente e permite nova entrada', async () => {
  const login = { username: 'bia', password: 'senha-da-equipe', role: 'agent', channelId: f.channelId };
  await post('/users', login).expect(201);
  const staff = request.agent(f.app);
  const token = await authenticate(staff, login.username, login.password);
  const path = '/api/conversations/' + f.sessionId;
  await staff.delete(path + '?channelId=' + randomUUID()).set('x-csrf-token', token).expect(403);
  await staff.delete(path).set('x-csrf-token', token).expect(204);
  assert.deepEqual((await agent.get('/api/conversations').expect(200)).body.items, []);
  assert.equal((await agent.get(path + '/messages').expect(200)).body.removed, true);

  const { removed_at } = f.db.prepare('SELECT removed_at FROM inbox_removals').get();
  const old = { ...f.conversations[0] };
  const fresh = { ...old, id: randomUUID(), lastMessageIn: new Date(removed_at + 1000).toISOString() };
  f.conversations.unshift(fresh);
  f.flw.session = async id => f.conversations.find(s => s.id === id);
  f.flw.messages = async () => ({ items: [
    { id: 'nova', direction: 'FROM_HUB', createdAt: fresh.lastMessageIn },
    { id: 'antiga', direction: 'TO_HUB', createdAt: old.createdAt },
  ] });
  const inbox = (await agent.get('/api/conversations?days=30').expect(200)).body;
  assert.deepEqual(inbox.items.map(s => s.id), [fresh.id]);
  const chat = (await staff.get('/api/conversations/' + fresh.id + '/messages').expect(200)).body;
  assert.deepEqual(chat.items.map(m => m.id), ['nova']);
});

test('falha isolada sai da caixa e um atendimento com entrega anterior continua visível', async () => {
  const base = { ...f.conversations[0], unreadCount: 0, windowStatus: 'NOT_STARTED' };
  const mixed = { ...base, id: randomUUID(), number: '5591999990001' };
  f.conversations.splice(0, 1, base, mixed);
  const failed = { id: randomUUID(), direction: 'TO_HUB', status: 'FAILED' };
  const delivered = { ...failed, id: randomUUID(), status: 'DELIVERED' };
  f.flw.messages = async id => ({ items: id === base.id ? [failed] : [failed, delivered] });
  const inbox = (await agent.get('/api/conversations').expect(200)).body;
  assert.deepEqual(inbox.items.map(s => s.id), [mixed.id]);
});

test('continuação preserva o histórico e a leitura por usuário e canal', async () => {
  const first = f.conversations[0];
  const time = Date.now() - 5000;
  first.contactDetails.phonenumber = '55|91999999999';
  first.lastMessageIn = first.lastInteractionDate = new Date(time).toISOString();
  const second = { ...first, id: randomUUID(), lastMessageIn: new Date(time + 1000).toISOString() };
  second.lastInteractionDate = second.lastMessageIn;
  f.conversations.unshift(second);
  f.flw.session = async id => f.conversations.find(s => s.id === id);
  f.flw.messages = async id => ({ items: [{ id, createdAt: (await f.flw.session(id)).lastMessageIn, direction: 'FROM_HUB', text: id }] });
  const path = '/conversations/' + second.id;
  const list = async () => (await agent.get('/api/conversations').expect(200)).body.items;
  assert.equal((await list()).length, 1);
  const chat = (await agent.get('/api' + path + '/messages').expect(200)).body;
  assert.equal(chat.sessionId, second.id);
  assert.equal(chat.items.length, 2);
  await post(path + '/read', { seenAt: chat.seenAt }).expect(200);
  assert.equal((await list())[0].unreadCount, 0);
  second.lastMessageIn = second.lastInteractionDate = new Date(time + 2000).toISOString();
  assert.equal((await list())[0].unreadCount, 1);
  await post('/conversations/' + first.id + '/reply', { text: 'Oi' }).expect(409);
});

test('push agrupa mensagens novas do canal mesmo quando o painel confirma a leitura antes ou depois da fila', async () => {
  const time = Date.now() - 1000;
  const message = { id: randomUUID(), direction: 'FROM_HUB', type: 'TEXT', text: 'Oi' };
  f.flw.messages = async () => ({ items: [{ ...message, createdAt: new Date(time).toISOString() }] });
  assert.ok(customerMessage(message));
  for (const fields of [{ type: 'NOTE' }, { type: 'TRANSITION' }, { direction: 'TO_HUB' }, { origin: 'CAMPAIGN' }]) {
    assert.equal(customerMessage({ ...message, ...fields }), false);
  }
  f.db.prepare('INSERT INTO push_subscriptions(endpoint,keys_json,account_id,sid,channel,subscribed_at) VALUES (?,?,?,?,?,?)')
    .run('device', '{}', 'manager', 'session', f.channelId, time - 100000);
  const queue = () => f.db.prepare('SELECT event_id FROM push_deliveries').all();
  recordPushEvent(f.db, 'old', 'MESSAGE_RECEIVED', time - 95000, f.channelId, f.sessionId);
  recordPushEvent(f.db, 'other', 'MESSAGE_RECEIVED', time, randomUUID(), f.sessionId);
  assert.deepEqual(queue(), []);
  const latest = incomingEventId(message.id);
  for (const event of ['first', latest, latest]) recordPushEvent(f.db, event, 'MESSAGE_RECEIVED', time, f.channelId, f.sessionId);
  assert.deepEqual(queue(), [{ event_id: latest }]);
  await agent.get('/api/conversations/' + f.sessionId + '/messages').expect(200);
  await post('/conversations/' + f.sessionId + '/read', { seenAt: time }).expect(200);
  assert.deepEqual(queue(), [{ event_id: latest }]);
  f.db.prepare('DELETE FROM push_deliveries').run();
  await post('/conversations/' + f.sessionId + '/read', { seenAt: time + 1 }).expect(200);
  recordPushEvent(f.db, 'next', 'MESSAGE_RECEIVED', time + 1, f.channelId, f.sessionId);
  assert.deepEqual(queue(), [{ event_id: 'next' }]);
  f.db.prepare('DELETE FROM push_deliveries').run();
  recordPushEvent(f.db, 'next', 'MESSAGE_RECEIVED', time + 1, f.channelId, f.sessionId);
  assert.deepEqual(queue(), []);
});

test('monitor detecta entrada com userId no histórico mesmo com o painel fechado e compartilha a deduplicação com a caixa aberta', async () => {
  const received = { id: randomUUID(), sessionId: f.sessionId, userId: randomUUID(), text: 'Olá', type: 'TEXT',
    direction: 'FROM_HUB', origin: 'API', createdAt: new Date().toISOString() };
  f.flw.messages = async () => ({ items: [received, { ...received, id: randomUUID(), direction: 'TO_HUB' }] });
  const since = Date.now() - 60000;
  f.db.prepare('INSERT INTO push_subscriptions(endpoint,keys_json,account_id,sid,channel,subscribed_at) VALUES (?,?,?,?,?,?)')
    .run('device', '{}', 'manager', 'sid', f.channelId, since);
  const scan = () => scanIncoming(f.db, f.flw, { id: f.channelId }, since, () => false, () => {});
  const stats = await scan();
  assert.equal(stats.detected, 1);
  assert.equal(stats.filtered, 1);
  assert.equal(f.db.prepare('SELECT event_id FROM push_deliveries').get().event_id, incomingEventId(received.id));
  f.db.prepare('DELETE FROM push_deliveries').run();
  await agent.get('/api/conversations/' + f.sessionId + '/messages').expect(200);
  assert.equal((await scan()).duplicate, 1);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM push_deliveries').get().n, 0);
});

test('gerente cadastra equipe, permissões protegem a API e alterações revogam a sessão', async () => {
  const entry = { username: 'ana', password: 'senha-da-equipe', role: 'agent', channelId: f.channelId };
  const { body: { id } } = await post('/users', entry).expect(201);
  await post('/users', { ...entry, username: 'ANA' }).expect(409);
  await post('/users', { ...entry, username: 'admin' }).expect(409);
  await post('/users', { ...entry, role: 'manager' }).expect(400);
  const staff = request.agent(f.app);
  let token = await authenticate(staff, entry.username, entry.password);
  await staff.get('/api/conversations').expect(200);
  await staff.get('/api/contacts').expect(403);
  await staff.get('/api/users').expect(403);
  await staff.post('/api/users').set('x-csrf-token', token).send(entry).expect(403);
  await staff.post('/api/campaigns').set('x-csrf-token', token).send({}).expect(403);
  assert.doesNotMatch((await staff.get('/')).text, /data-page="(?:settings|campaigns|users)"/);
  const edit = (body) => agent.put('/api/users/' + id).set('x-csrf-token', csrf).send(body);
  await edit({ role: 'sender', active: true }).expect(200);
  await staff.get('/api/conversations').expect(401);
  token = await authenticate(staff, entry.username, entry.password);
  await staff.get('/api/campaigns').expect(200);
  await staff.get('/api/contacts').expect(200);
  await staff.get('/api/conversations').expect(200);
  await staff.post('/api/lists').set('x-csrf-token', token).send({ name: 'Lista do enviador' }).expect(201);
  await staff.get('/api/settings').expect(403);
  await staff.get('/api/users').expect(403);
  await edit({ role: 'sender', active: false }).expect(200);
  await staff.get('/api/conversations').expect(401);
});

test('atendente só atende e cadastra notificações no WhatsApp atribuído pelo gerente', async () => {
  const [primary] = await f.flw.channels();
  const other = { ...primary, id: randomUUID(), number: '5591888888899' };
  f.flw.channels = async () => [primary, other];
  const login = { username: 'bia', password: 'senha-da-equipe', role: 'agent' };
  await post('/users', login).expect(400);
  await post('/users', { ...login, channelId: randomUUID() }).expect(400);
  const { body: { id } } = await post('/users', { ...login, channelId: primary.id }).expect(201);
  const staff = request.agent(f.app);
  const token = await authenticate(staff, login.username, login.password);
  const inbox = (await staff.get('/api/conversations').expect(200)).body;
  assert.deepEqual(inbox.channels.map(c => c.id), [primary.id]);
  assert.equal(inbox.channelId, primary.id);
  await staff.get('/api/users/channels').expect(403);
  await staff.get('/api/conversations?channelId=' + other.id).expect(403);
  await staff.get('/api/conversations/' + f.sessionId + '/messages?channelId=' + other.id).expect(403);
  await staff.post('/api/conversations/' + f.sessionId + '/reply?channelId=' + other.id)
    .set('x-csrf-token', token).send({ text: 'Oi' }).expect(403);
  assert.deepEqual((await staff.get('/api/push').expect(200)).body.channels.map(c => c.id), [primary.id]);
  const sub = { endpoint: 'https://fcm.googleapis.com/device', keys: {
    auth: randomBytes(16).toString('base64url'), p256dh: createECDH('prime256v1').generateKeys().toString('base64url'),
  } };
  const subscribe = body => staff.put('/api/push').set('x-csrf-token', token).send(body);
  await subscribe({ ...sub, channelId: other.id }).expect(400);
  await subscribe(sub).expect(200);
  assert.equal(f.db.prepare('SELECT channel FROM push_subscriptions WHERE account_id=?').get(id).channel, primary.id);
  await agent.put('/api/users/' + id).set('x-csrf-token', csrf).send({ role: 'agent', active: true, channelId: primary.id }).expect(200);
  assert.equal(f.db.prepare('SELECT channel FROM push_subscriptions WHERE account_id=?').get(id).channel, primary.id);
  await agent.put('/api/users/' + id).set('x-csrf-token', csrf).send({ role: 'agent', active: true, channelId: other.id }).expect(200);
  assert.equal(f.db.prepare('SELECT 1 FROM push_subscriptions WHERE account_id=?').get(id), undefined);
  await staff.get('/api/conversations').expect(401);
  await authenticate(staff, login.username, login.password);
  assert.equal((await staff.get('/api/conversations').expect(200)).body.channelId, other.id);
});
test('leituras simultâneas compartilham resultado e uma resposta invalida o histórico', async () => {
  const messages = f.flw.messages;
  let reads = 0;
  f.flw.messages = async (...args) => {
    reads++;
    return messages(...args);
  };
  const path = '/conversations/' + f.sessionId;
  const read = () => agent.get('/api' + path + '/messages').expect(200);
  const [first] = await Promise.all([read(), read()]);
  assert.equal(reads, 1);
  await post(path + '/reply', { text: 'Recebido', replyVersion: first.body.replyVersion }).expect(200);
  await post(path + '/reply', { text: 'Repetido', replyVersion: first.body.replyVersion }).expect(409);
  const next = await read();
  assert.notEqual(next.body.replyVersion, first.body.replyVersion);
  assert.equal(reads, 2);
  assert.ok(next.body.items.some(m => m.text === 'Recebido'));
});
async function addAudience(optedIn = true) {
  const list = (await post('/lists', { name: 'Clientes VIP' }).expect(201)).body;
  const contact = (
    await post('/contacts', {
      name: 'Marina',
      phone: '+55 (91) 99999-9999',
      email: '',
      optedIn,
      listIds: [list.id],
    }).expect(201)
  ).body;
  return { list, contact };
}
async function addCampaign(listId) {
  return (
    await post('/campaigns', {
      name: 'Campanha teste',
      listId,
      channelId: f.channelId,
      templateId: f.templateId,
      parameters: { 1: '{{nome}}' },
    }).expect(201)
  ).body;
}

test('login, sessão protegida, CSRF e segredos fora do navegador', async () => {
  await request(f.app).get('/api/contacts').expect(401);
  await agent.post('/api/lists').send({ name: 'Sem CSRF' }).expect(403);
  const settings = await agent.get('/api/settings').expect(200);
  assert.ok(!settings.text.includes(f.config.apiToken));
  assert.ok(!settings.text.includes(f.config.sessionSecret));
  const login = await request.agent(f.app).get('/login');
  assert.match(login.headers['content-security-policy'], /script-src 'self'/);
  assert.match(login.headers['set-cookie'][0], /HttpOnly/);
  assert.match(login.headers['set-cookie'][0], /SameSite=Lax/);
  const home = await agent.get('/');
  assert.ok(!home.text.includes(f.config.password));
  await agent.post('/logout').set('x-csrf-token', csrf).expect(302);
  await agent.get('/api/contacts').expect(401);
});

test('CRUD de contatos normaliza telefone, associa listas e rejeita duplicatas', async () => {
  const { list, contact } = await addAudience();
  let rows = (await agent.get('/api/contacts')).body;
  assert.equal(rows[0].phone, '5591999999999');
  assert.equal(rows[0].lists[0].id, list.id);
  await post('/contacts', { name: 'Duplicado', phone: '5591999999999', optedIn: true }).expect(409);
  await agent
    .put(`/api/contacts/${contact.id}`)
    .set('x-csrf-token', csrf)
    .send({ name: 'Marina editada', phone: '5591999999999', optedIn: false, listIds: [] })
    .expect(200);
  rows = (await agent.get('/api/contacts')).body;
  assert.equal(rows[0].opted_in, 0);
  assert.deepEqual(rows[0].lists, []);
  await agent.delete(`/api/contacts/${contact.id}`).set('x-csrf-token', csrf).expect(200);
  assert.equal((await agent.get('/api/contacts')).body.length, 0);
});

test('CSV é atômico, aceita BOM e ponto e vírgula, não duplica nem reativa opt-out', async () => {
  const { list } = await addAudience(false);
  await post('/contacts/import', {
    listId: list.id,
    optedIn: true,
    csv: 'nome,telefone,email\nJoão,5591888888888,\nInválido,abc,',
  }).expect(400);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM contacts').get().n, 1);
  const result = await post('/contacts/import', {
    listId: list.id,
    optedIn: true,
    csv: '\uFEFFnome;telefone;email\nMarina;5591999999999;\nJoão;5591888888888;joao@example.com\nJoão;5591888888888;joao@example.com',
  }).expect(200);
  assert.equal(result.body.created, 1);
  assert.equal(f.db.prepare('SELECT opted_in FROM contacts WHERE phone=?').get('5591999999999').opted_in, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM list_contacts').get().n, 2);
});

test('campanha exige confirmação, só inclui autorizados e não repete disparo', async () => {
  const { list } = await addAudience();
  await post('/contacts', {
    name: 'Sem permissão',
    phone: '5591777777777',
    optedIn: false,
    listIds: [list.id],
  });
  const campaign = await addCampaign(list.id);
  await post(`/campaigns/${campaign.id}/start`).expect(400);
  await post(`/campaigns/${campaign.id}/start`, { confirmed: true }).expect(200);
  await post(`/campaigns/${campaign.id}/start`, { confirmed: true }).expect(409);
  await Promise.all([f.campaigns.tick(), f.campaigns.tick()]);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].parameters['1'], 'Marina');
  assert.equal(f.calls[0].to, '5591999999999');
  assert.equal(f.calls[0].from, '5591888888888');
  assert.ok(f.calls[0].callbackUrl.endsWith(f.config.webhookSecret));
  await f.campaigns.tick();
  assert.equal(f.db.prepare('SELECT status FROM campaigns').get().status, 'completed');
  await post(`/campaigns/${campaign.id}/sync`).expect(200);
  assert.equal(f.db.prepare('SELECT status FROM deliveries').get().status, 'delivered');
});

test('acompanhamento automático compartilha consultas e só altera a revisão se a entrega mudar', async () => {
  const { list } = await addAudience();
  const campaign = await addCampaign(list.id);
  const path = '/campaigns/' + campaign.id;
  await post(path + '/start', { confirmed: true }).expect(200);
  await f.campaigns.tick();
  const details = (await agent.get('/api' + path).expect(200)).body;
  assert.equal(details.deliveries[0].status, 'queued');
  let checks = 0;
  f.flw.messageStatus = async id => {
    checks++;
    return { id, status: 'QUEUED' };
  };
  await Promise.all([post(path + '/sync?auto=1').expect(200), post(path + '/sync?auto=1').expect(200)]);
  assert.equal(checks, 1);
  await agent.get('/api' + path + '?since=' + details.revision).expect(200, { unchanged: true });
  f.flw.messageStatus = async id => ({ id, status: 'READ' });
  await post(path + '/sync').expect(200);
  const refreshed = (await agent.get('/api' + path + '?since=' + details.revision).expect(200)).body;
  assert.equal(refreshed.deliveries[0].status, 'read');
  assert.notEqual(refreshed.revision, details.revision);
  assert.equal(f.calls.length, 1);
});

test('autorização revogada após confirmação impede o envio pendente', async () => {
  const { list, contact } = await addAudience();
  const campaign = await addCampaign(list.id);
  await post(`/campaigns/${campaign.id}/start`, { confirmed: true });
  f.db.prepare('UPDATE contacts SET opted_in=0 WHERE id=?').run(contact.id);
  await f.campaigns.tick();
  assert.equal(f.calls.length, 0);
  assert.equal(f.db.prepare('SELECT status FROM deliveries').get().status, 'skipped');
});

test('timeout fica indeterminado e nunca é repetido automaticamente', async () => {
  const { list } = await addAudience();
  const campaign = await addCampaign(list.id);
  let attempts = 0;
  f.flw.sendTemplate = async () => {
    attempts++;
    throw Object.assign(new Error('Tempo esgotado'), { uncertain: true });
  };
  await post(`/campaigns/${campaign.id}/start`, { confirmed: true });
  await f.campaigns.tick();
  await f.campaigns.tick();
  assert.equal(attempts, 1);
  assert.equal(f.db.prepare('SELECT status FROM deliveries').get().status, 'unknown');
});

test('limite 429 pausa a fila, mantendo o destinatário pendente', async () => {
  const { list } = await addAudience();
  const campaign = await addCampaign(list.id);
  f.flw.sendTemplate = async () => {
    throw Object.assign(new Error('Limite da API'), { status: 429 });
  };
  await post(`/campaigns/${campaign.id}/start`, { confirmed: true });
  await f.campaigns.tick();
  assert.equal(f.db.prepare('SELECT status FROM deliveries').get().status, 'pending');
  assert.equal(f.db.prepare('SELECT status FROM campaigns').get().status, 'paused');
});

test('webhook exige segredo e confirma status na API; leitura não retrocede', async () => {
  const { list } = await addAudience();
  const campaign = await addCampaign(list.id);
  await post(`/campaigns/${campaign.id}/start`, { confirmed: true });
  await f.campaigns.tick();
  const delivery = f.db.prepare('SELECT * FROM deliveries').get();
  await request(f.app).post('/webhooks/flw/errado').send({ id: delivery.provider_id }).expect(401);
  const body = { eventType: 'MESSAGE_UPDATE', content: { id: delivery.provider_id, status: 'READ' } };
  await request(f.app).post(`/webhooks/flw/${f.config.webhookSecret}`).send(body).expect(200);
  assert.equal(f.db.prepare('SELECT status FROM deliveries').get().status, 'delivered');
  await request(f.app).post(`/webhooks/flw/${f.config.webhookSecret}`).send(body).expect(200);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM webhook_events').get().n, 1);
  applyProviderStatus(f.db, delivery.id, { id: delivery.provider_id, status: 'READ' });
  applyProviderStatus(f.db, delivery.id, { id: delivery.provider_id, status: 'SENT' });
  assert.equal(f.db.prepare('SELECT status FROM deliveries').get().status, 'read');
});

test('áudio anexo exige canal e janela ativos e envia o ID do arquivo na sessão correta', async () => {
  const bytes = Buffer.from('OggS');
  const fileId = randomUUID();
  const steps = [];
  f.flw.uploadAudio = async (file, mime, ext) => {
    assert.deepEqual(file, bytes);
    assert.equal(mime, 'audio/ogg');
    assert.equal(ext, 'ogg');
    steps.push('upload');
    return fileId;
  };
  f.flw.sessionMessage = async (sessionId, body) => {
    assert.equal(sessionId, f.sessionId);
    assert.deepEqual(body, { fileId });
    steps.push('mensagem');
    return { id: randomUUID(), status: 'QUEUED' };
  };
  const send = (channel, mime = 'audio/ogg') => agent.post(`/api/conversations/${f.sessionId}/reply?channelId=${channel}`)
    .set('x-csrf-token', csrf).set('Content-Type', mime).send(bytes);
  await send(randomUUID()).expect(403);
  f.conversations[0].windowStatus = 'EXPIRED';
  await send(f.channelId).expect(400);
  f.conversations[0].windowStatus = 'ACTIVE';
  await send(f.channelId, 'audio/unknown').expect(400);
  assert.deepEqual(steps, []);
  await send(f.channelId).expect(200);
  assert.deepEqual(steps, ['upload', 'mensagem']);
});

test('resposta exige janela ativa e preserva o texto', async () => {
  f.conversations[0].windowStatus = 'EXPIRED';
  await post(`/conversations/${f.sessionId}/reply`, { text: 'Oi' }).expect(400);
  f.conversations[0].windowStatus = 'ACTIVE';
  const result = await post(`/conversations/${f.sessionId}/reply`, { text: 'Olá, Marina!' }).expect(200);
  assert.equal(result.body.text, 'Olá, Marina!');
  assert.equal(result.body.status, 'QUEUED');
});

test('conversa sem janela aceita modelo aprovado com os campos do canal', async () => {
  f.conversations[0].windowStatus = 'NOT_STARTED';
  const path = `/conversations/${f.sessionId}`;
  const templates = await agent.get(`/api${path}/templates`).expect(200);
  assert.equal(templates.body[0].id, f.templateId);
  const message = { templateId: f.templateId, parameters: { '1': 'Marina' } };
  const sent = [];
  f.flw.sessionMessage = async (sessionId, body) => {
    sent.push({ sessionId, body });
    return { status: 'QUEUED' };
  };
  await post(`${path}/reply`, { ...message, text: 'Outro texto' }).expect(400);
  await post(`${path}/reply`, { ...message, parameters: {} }).expect(400);
  await post(`${path}/reply`, message).expect(200);
  assert.deepEqual(sent, [{ sessionId: f.sessionId, body: message }]);
});

test('caixa de entrada exige canal e protege mensagens e respostas de outros canais', async () => {
  const otherChannelId = 'f57e2d3c-4579-431d-93d6-1c4852436558';
  const channels = await f.flw.channels();
  f.flw.channels = async () => [...channels, { id: otherChannelId }];
  let listCalls = 0;
  f.flw.sessions = async (channelId, after, page) => {
    listCalls++;
    assert.equal(channelId, f.channelId);
    assert.equal(page, 1);
    assert.ok(Math.abs(Date.now() - Date.parse(after) - 7 * 86400000) < 10000);
    return { items: [...f.conversations, { channelId: otherChannelId }] };
  };
  assert.equal((await agent.get('/api/conversations').expect(200)).body.channelId, '');
  assert.equal(listCalls, 0);
  const listed = await agent.get(`/api/conversations?channelId=${f.channelId}`).expect(200);
  assert.equal(listed.body.items.length, 1);
  assert.equal(listed.body.items[0].channelId, f.channelId);
  const path = `/conversations/${f.sessionId}`;
  await agent.get(`/api${path}/messages?channelId=${f.channelId}`).expect(200);
  await agent.get(`/api${path}/messages?channelId=${otherChannelId}`).expect(404);
  await post(`${path}/reply?channelId=${otherChannelId}`, { text: 'Oi' }).expect(404);
});

test('cliente FLW usa Bearer, parâmetros documentados e páginas completas', async () => {
  const previous = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options });
    const page = new URL(url).searchParams.get('PageNumber');
    return new Response(
      JSON.stringify({ items: [{ id: page }], totalPages: 2, hasMorePages: page === '1' }),
      { status: 200 },
    );
  };
  try {
    const client = new FlwClient(f.config);
    const items = await client.templates(f.channelId);
    assert.equal(items.length, 2);
    assert.match(calls[0].url, /ApprovedOnly=true/);
    assert.match(calls[0].url, /IncludeDetails=All/);
    assert.equal(calls[0].options.headers.Authorization, 'Bearer fake-test-token');
    await client.reply(f.sessionId, 'Texto');
    assert.deepEqual(JSON.parse(calls[2].options.body), { text: 'Texto' });
    const after = '2026-11-18T00:00:00.000Z';
    await client.sessions(f.channelId, after, 2);
    const query = new URL(calls[3].url).searchParams;
    assert.equal(query.get('ChannelsId'), f.channelId);
    assert.equal(query.get('LastInteractionAt.After'), after);
    assert.equal(query.get('PageSize'), '20');
  } finally {
    globalThis.fetch = previous;
  }
});

test('resposta inválida após POST é tratada como resultado indeterminado', async () => {
  const previous = globalThis.fetch;
  globalThis.fetch = async () => new Response('resposta inválida', { status: 200 });
  try {
    await assert.rejects(new FlwClient(f.config).sendTemplate({ to: '5591999999999' }), (error) => {
      assert.equal(error.uncertain, true);
      assert.equal(error.status, 502);
      return true;
    });
  } finally {
    globalThis.fetch = previous;
  }
});

test('prévia de números colados normaliza DDI, remove duplicados e não salva contatos', async () => {
  const result = await post('/contacts/preview', {
    format: 'paste',
    countryCode: '55',
    text: 'Provedor Alfa;91999999999\n5591999999999\ninválido',
  }).expect(200);
  assert.equal(result.body.unique, 1);
  assert.equal(result.body.duplicates, 1);
  assert.equal(result.body.errors.length, 1);
  assert.equal(result.body.contacts[0].phone, '5591999999999');
  assert.equal(result.body.contacts[0].name, 'Provedor Alfa');
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM contacts').get().n, 0);
});

test('TXT pode criar uma lista; importação preserva contato existente sem autorização', async () => {
  await addAudience(false);
  const result = await post('/contacts/import', {
    listName: 'Lista de arquivo',
    optedIn: true,
    audience: { format: 'txt', countryCode: '', text: '5591999999999\nProvedor Beta;5591888888888' },
  }).expect(200);
  assert.equal(result.body.created, 1);
  assert.equal(result.body.linked, 2);
  assert.equal(result.body.blocked, 1);
  assert.equal(
    f.db.prepare('SELECT name FROM lists WHERE id=?').get(result.body.listId).name,
    'Lista de arquivo',
  );
  assert.equal(f.db.prepare('SELECT opted_in FROM contacts WHERE phone=?').get('5591999999999').opted_in, 0);
});

test('prévia e importação aplicam a escolha sobre números fixos e 0800', async () => {
  const audience = {
    format: 'csv',
    countryCode: '55',
    text: 'nome;telefone\nFixo;(91) 3344-5566\nCentral;0800 123 4567\nCentral;558001234567\nMóvel;91999999999',
  };
  const original = await post('/contacts/preview', audience).expect(200);
  assert.deepEqual(original.body.phoneTypes, { fixed: 1, tollFree: 1 });
  assert.equal(original.body.duplicates, 1);
  assert.equal(original.body.eligible, 3);
  assert.deepEqual(original.body.contacts.map(contact => contact.phoneType), ['fixed', 'tollFree', null]);

  const filtered = { ...audience, excludeFixedOrTollFree: true };
  const preview = await post('/contacts/preview', filtered).expect(200);
  assert.equal(preview.body.excluded, 2);
  assert.equal(preview.body.eligible, 1);
  const imported = await post('/contacts/import', { audience: filtered, optedIn: true }).expect(200);
  assert.equal(imported.body.excluded, 2);
  assert.deepEqual(f.db.prepare('SELECT phone FROM contacts').all(), [{ phone: '5591999999999' }]);

  const kept = await post('/contacts/import', { audience, optedIn: true }).expect(200);
  assert.equal(kept.body.excluded, 0);
  assert.equal(kept.body.linked, 3);
});

test('campanha aceita APPROVED e parâmetros entre colchetes, criando audiência sem disparar', async () => {
  const originalTemplates = f.flw.templates;
  f.flw.templates = async () =>
    (await originalTemplates()).map((template) => ({
      ...template,
      status: 'APPROVED',
      text: 'Olá, [nome_provedor]! Somos da [nome_empresa].',
      params: [{ name: '[nome_provedor]' }, { name: '[nome_empresa]' }],
    }));
  const body = {
    name: 'Provedores',
    channelId: f.channelId,
    templateId: f.templateId,
    optedIn: true,
    parameters: { '[nome_provedor]': '{{nome}}', '[nome_empresa]': 'Totalk' },
    audience: {
      format: 'paste',
      countryCode: '55',
      text: 'Provedor Alfa;91999999999\nCentral;0800 123 4567',
      excludeFixedOrTollFree: true,
    },
  };
  await post('/campaigns', { ...body, parameters: {} }).expect(400);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM lists').get().n, 0);
  await post('/campaigns', { ...body, optedIn: false }).expect(400);
  const result = await post('/campaigns', body).expect(201);
  const campaign = f.db.prepare('SELECT * FROM campaigns WHERE id=?').get(result.body.id);
  assert.equal(campaign.status, 'draft');
  assert.equal(
    f.db.prepare('SELECT COUNT(*) n FROM list_contacts WHERE list_id=?').get(campaign.list_id).n,
    1,
  );
  assert.equal(f.calls.length, 0);
  assert.equal(f.db.prepare('SELECT COUNT(*) n FROM deliveries').get().n, 0);
});
