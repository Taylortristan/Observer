const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const nodemailer = require('nodemailer');

const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) fs.readFileSync(envPath, 'utf8').split('\n').forEach((line) => {
  const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
});

const port = Number(process.env.PORT || 4173);
const dataDirectory = path.join(__dirname, 'data');
const dataPath = path.join(dataDirectory, 'observer-data.json');
const legacyConfigPath = path.join(__dirname, '.observer-config.json');
const sessions = new Map();
const staticTypes = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
let store = loadStore();

function loadStore() {
  if (fs.existsSync(dataPath)) return JSON.parse(fs.readFileSync(dataPath, 'utf8'));
  if (fs.existsSync(legacyConfigPath)) return { config: JSON.parse(fs.readFileSync(legacyConfigPath, 'utf8')), auditLog: [], snapshots: [], preferences: {}, alertState: {} };
  if (process.env.MIKROTIK_URL && process.env.MIKROTIK_USER && process.env.MIKROTIK_PASSWORD) return { config: { email: process.env.OBSERVER_EMAIL || 'operator@local', passwordHash: null, routerUrl: process.env.MIKROTIK_URL, routerUser: process.env.MIKROTIK_USER, routerPassword: process.env.MIKROTIK_PASSWORD, routerLocation: process.env.ROUTER_LOCATION || 'Location not configured' }, auditLog: [], snapshots: [], preferences: {}, alertState: {} };
  return { config: null, auditLog: [], snapshots: [], preferences: {}, alertState: {} };
}
function saveStore() { fs.mkdirSync(dataDirectory, { recursive: true, mode: 0o700 }); fs.writeFileSync(dataPath, JSON.stringify(store, null, 2), { mode: 0o600 }); }
function saveConfig(next) { store.config = next; saveStore(); }
function addAudit(event, details = {}) { store.auditLog.push({ event, details, at: new Date().toISOString() }); store.auditLog = store.auditLog.slice(-200); saveStore(); }
function config() { return store.config; }
function mailTransport() {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASSWORD) return null;
  return nodemailer.createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT || 587), secure: process.env.SMTP_SECURE === 'true', auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } });
}
async function notifyAlerts(alerts, sessionAnalysis) {
  const recipient = config()?.email;
  const transport = mailTransport();
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify({ alerts, causes: sessionAnalysis.causes })).digest('hex');
  const previous = store.alertState || {};
  if (!transport || !recipient) { store.alertState = { ...previous, delivery: 'not-configured', fingerprint }; saveStore(); return; }
  if (previous.fingerprint === fingerprint) return;
  const recovering = alerts.length === 0 && Boolean(previous.fingerprint);
  const subject = recovering ? `Observer: network alerts cleared for ${config().networkName}` : `Observer alert: ${alerts.length} issue${alerts.length === 1 ? '' : 's'} on ${config().networkName}`;
  const lines = recovering ? ['All previously active Observer alerts have cleared.'] : alerts.map((alert) => `${alert.severity.toUpperCase()}: ${alert.title} - ${alert.detail}`);
  if (sessionAnalysis.observedEvents.length) lines.push('', `Session termination events: ${sessionAnalysis.observedEvents.length}`, `Timeouts: ${sessionAnalysis.causes.timeout}`, `Authentication failures: ${sessionAnalysis.causes.authentication}`, `Link events: ${sessionAnalysis.causes.link}`);
  await transport.sendMail({ from: process.env.SMTP_FROM || process.env.SMTP_USER, to: recipient, subject, text: ['Observer network alert', '', ...lines, '', 'Open Observer at http://localhost:4173'].join('\n') });
  store.alertState = { fingerprint, recovered: recovering, delivery: 'sent', sentAt: new Date().toISOString() }; saveStore();
  addAudit('alert_email_sent', { recipient, subject });
}
function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) { return `${salt}:${crypto.scryptSync(password, salt, 64).toString('hex')}`; }
function matchesPassword(password, stored) { if (!stored) return false; const [salt, expected] = stored.split(':'); const actual = crypto.scryptSync(password, salt, 64).toString('hex'); return crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(expected)); }
function sessionUser(request) { const token = (request.headers.cookie || '').match(/observer_session=([^;]+)/)?.[1]; return token && sessions.get(token); }
function body(request) { return new Promise((resolve, reject) => { let data = ''; request.on('data', (chunk) => { data += chunk; }); request.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (error) { reject(error); } }); }); }

async function routerRequest(endpoint, options = {}) {
  const currentConfig = config();
  const url = `${currentConfig.routerUrl.replace(/\/$/, '')}/rest/${endpoint.replace(/^\//, '')}`;
  const auth = Buffer.from(`${currentConfig.routerUser}:${currentConfig.routerPassword}`).toString('base64');
  const response = await fetch(url, { ...options, headers: { Authorization: `Basic ${auth}`, Accept: 'application/json', 'Content-Type': 'application/json', ...(options.headers || {}) } });
  if (!response.ok) throw new Error(`MikroTik returned HTTP ${response.status} for ${endpoint}`);
  const text = await response.text();
  return text ? JSON.parse(text) : {};
}
function analyzeTerminations(logs, clients) {
  const entries = Array.isArray(logs) ? logs : [];
  const events = entries.filter((entry) => /hotspot|disconnect|terminated|timeout|authentication|link down|link-loss/i.test(`${entry.message || ''} ${entry.topics || ''}`)).slice(-25).map((entry) => ({ at: entry.time || entry['.id'] || '--', message: entry.message || entry.topics || 'Router session event', address: (entry.message || '').match(/(?:address|mac|client)[ =:]?\s*([0-9a-f:.]{11,})/i)?.[1] || null }));
  const idleClients = clients.filter((client) => /^(?:[1-9]\d*|[0-9]+[smhd])/.test(client['idle-time'] || '')).slice(0, 10).map((client) => ({ address: client.address || '--', name: client.user || client.name || 'Unknown client', idle: client['idle-time'] }));
  const causes = { timeout: events.filter((event) => /timeout|terminated/i.test(event.message)).length, authentication: events.filter((event) => /authentication/i.test(event.message)).length, link: events.filter((event) => /link|disconnect/i.test(event.message)).length };
  return { observedEvents: events, idleClients, causes, note: events.length ? 'Based on recent RouterOS log entries.' : 'No matching termination events were reported by RouterOS.' };
}
async function overview() {
  const currentConfig = config();
  if (!currentConfig?.routerUrl || !currentConfig?.routerUser || !currentConfig?.routerPassword) throw new Error('Network connection has not been set up');
  const [resource, interfaces, clients, neighbors, logs] = await Promise.all([routerRequest('system/resource'), routerRequest('interface'), routerRequest('ip/hotspot/active').catch(() => []), routerRequest('ip/neighbor').catch(() => []), routerRequest('log').catch(() => [])]);
  const sessionAnalysis = analyzeTerminations(logs, clients);
  const alerts = [];
  if (interfaces.some((item) => item.disabled === 'true')) alerts.push({ severity: 'warning', title: 'Disabled interface detected', detail: 'One or more router interfaces are disabled.' });
  if (!clients.length) alerts.push({ severity: 'info', title: 'No active hotspot clients', detail: 'The router currently reports no active public Wi-Fi sessions.' });
  if (sessionAnalysis.observedEvents.length) alerts.push({ severity: 'warning', title: `${sessionAnalysis.observedEvents.length} session termination events`, detail: 'Review the session analysis for likely client or link issues.' });
  notifyAlerts(alerts, sessionAnalysis).catch((error) => addAudit('alert_email_failed', { error: error.message }));
  const topology = { root: { id: 'router', label: currentConfig.networkName || 'MikroTik router', location: currentConfig.routerLocation, status: 'online' }, nodes: interfaces.filter((item) => item.type !== 'loopback').map((item) => ({ id: item['.id'] || item.name, parentId: 'router', label: item.name, type: item.type || 'interface', status: item.running === 'false' ? 'offline' : 'online', clients: clients.filter((client) => client.interface === item.name).length })), neighbors: neighbors.map((item) => ({ id: item['.id'] || item['mac-address'] || item.identity, parentId: item.interface || 'router', label: item.identity || item['mac-address'] || 'Neighbor', protocol: item['discovery-protocol'] || 'LLDP', address: item.address || item['mac-address'] || '--', platform: item.platform || item.version || '--' })) };
  const snapshot = { at: new Date().toISOString(), clientCount: clients.length, interfaceCount: interfaces.length, uptime: resource.uptime };
  store.snapshots.push(snapshot); store.snapshots = store.snapshots.slice(-288); saveStore();
  return { resource, interfaces, clients, neighbors, logs: undefined, sessionAnalysis, alerts, topology, location: currentConfig.routerLocation, networkName: currentConfig.networkName, fetchedAt: snapshot.at };
}
function json(response, status, data, extra = {}) { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra }); response.end(JSON.stringify(data)); }
function fail(response, status, error) { return json(response, status, { error }); }

const server = http.createServer(async (request, response) => {
  try {
    if (request.url === '/api/session' && request.method === 'GET') return json(response, 200, { configured: Boolean(config()), authenticated: Boolean(sessionUser(request)), email: config()?.email || null, networkName: config()?.networkName || null });
    if (request.url === '/api/setup' && request.method === 'POST') {
      const input = await body(request);
      if (!input.email || !input.password || input.password.length < 10 || !input.routerUrl || !input.routerUser || !input.routerPassword) return fail(response, 400, 'Enter all fields. Your Observer password must be at least 10 characters.');
      saveConfig({ email: input.email.trim(), passwordHash: hashPassword(input.password), routerUrl: input.routerUrl.trim(), routerUser: input.routerUser.trim(), routerPassword: input.routerPassword, routerLocation: input.routerLocation?.trim() || 'Location not configured', networkName: input.networkName?.trim() || 'My public Wi-Fi' });
      addAudit('setup_completed', { networkName: input.networkName?.trim() || 'My public Wi-Fi' });
      return json(response, 201, { ok: true });
    }
    if (request.url === '/api/login' && request.method === 'POST') {
      const input = await body(request);
      if (!config() || config().email !== input.email || !matchesPassword(input.password, config().passwordHash)) return fail(response, 401, 'Email or password is incorrect.');
      const token = crypto.randomBytes(32).toString('hex'); sessions.set(token, { email: config().email, createdAt: Date.now() }); addAudit('login', { email: config().email });
      return json(response, 200, { ok: true }, { 'Set-Cookie': `observer_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800` });
    }
    if (request.url === '/api/logout' && request.method === 'POST') { const token = request.headers.cookie?.match(/observer_session=([^;]+)/)?.[1]; if (token) sessions.delete(token); return json(response, 200, { ok: true }, { 'Set-Cookie': 'observer_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' }); }
    if (request.url === '/api/overview' && request.method === 'GET') {
      if (!sessionUser(request)) return fail(response, 401, 'Sign in to view your network.');
      try { return json(response, 200, await overview()); } catch (error) { return fail(response, 502, error.message); }
    }
    if (request.url === '/api/client-action' && request.method === 'POST') {
      if (!sessionUser(request)) return fail(response, 401, 'Sign in to manage clients.');
      const input = await body(request);
      if (!input.address || !['disconnect', 'block', 'limit'].includes(input.action)) return fail(response, 400, 'Choose a client and a supported action.');
      if (input.action === 'disconnect') await routerRequest(`ip/hotspot/active/${encodeURIComponent(input.id)}`, { method: 'DELETE' });
      if (input.action === 'block') await routerRequest('ip/firewall/address-list', { method: 'POST', body: JSON.stringify({ list: 'observer-blocked', address: input.address, comment: 'Blocked by Observer' }) });
      if (input.action === 'limit') {
        const rate = Number(input.rateMbps);
        if (!Number.isFinite(rate) || rate <= 0 || rate > 1000) return fail(response, 400, 'Speed limit must be between 1 and 1000 Mbps.');
        await routerRequest('queue/simple', { method: 'POST', body: JSON.stringify({ name: `observer-${input.address}`, target: input.address, 'max-limit': `${rate}M/${rate}M`, comment: 'Managed by Observer' }) });
      }
      addAudit(`client_${input.action}`, { address: input.address, id: input.id, rateMbps: input.rateMbps || null });
      return json(response, 200, { ok: true });
    }
    if (request.url === '/api/data' && request.method === 'GET') { if (!sessionUser(request)) return fail(response, 401, 'Sign in to view stored app data.'); return json(response, 200, { preferences: store.preferences, snapshots: store.snapshots, auditLog: store.auditLog }); }
    if (request.url === '/api/health' && request.method === 'GET') return json(response, 200, { service: 'observer', configured: Boolean(config()), storage: 'local-server', emailAlerts: Boolean(mailTransport() && config()?.email), dataPath: 'data/observer-data.json' });
    const requestedPath = request.url.split('?')[0] === '/' ? '/index.html' : request.url.split('?')[0];
    const filePath = path.join(__dirname, requestedPath);
    if (!filePath.startsWith(__dirname) || !fs.existsSync(filePath) || !staticTypes[path.extname(filePath)]) { response.writeHead(404); return response.end('Not found'); }
    response.writeHead(200, { 'Content-Type': staticTypes[path.extname(filePath)] }); return fs.createReadStream(filePath).pipe(response);
  } catch (error) { return fail(response, 500, error.message); }
});
server.listen(port, () => console.log(`Observer listening on http://localhost:${port}`));
