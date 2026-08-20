const state = { refreshing: false };
const refreshButton = document.querySelector('#refreshButton');
const lastChecked = document.querySelector('#lastChecked');
const connectionBanner = document.querySelector('#connectionBanner');
const healthPill = document.querySelector('.status-pill');
const metricCards = [...document.querySelectorAll('.metric-card')];
const userList = document.querySelector('.user-list');
const deviceList = document.querySelector('.device-list');
const authScreen = document.querySelector('#authScreen');
const loginCard = document.querySelector('#loginCard');
const setupCard = document.querySelector('#setupCard');
let currentUsers = [];

function showAuth(mode) {
  authScreen.hidden = false;
  loginCard.hidden = mode !== 'login';
  setupCard.hidden = mode !== 'setup';
}

function hideAuth() { authScreen.hidden = true; }

function showFormMessage(id, message, error = true) {
  const node = document.querySelector(`#${id}`);
  node.textContent = message;
  node.className = `form-message ${error ? 'error' : 'success'}`;
}

function setConnectionState(status, message) {
  connectionBanner.className = `connection-banner ${status}`;
  connectionBanner.querySelector('strong').textContent = message;
  connectionBanner.hidden = false;
  healthPill.textContent = status === 'connected' ? 'Healthy' : status === 'unconfigured' ? 'Setup needed' : 'Offline';
  healthPill.className = `status-pill ${status === 'connected' ? 'healthy' : 'warning'}`;
}

function setMetric(cardIndex, value, unit = '') {
  const valueNode = metricCards[cardIndex]?.querySelector('.metric-value');
  if (valueNode) valueNode.textContent = value === null || value === undefined ? '--' : `${value}${unit}`;
}

function formatMbps(value) {
  if (value === null || value === undefined || Number.isNaN(Number(value))) return '--';
  return `${(Number(value) / 1000000).toFixed(1)} Mbps`;
}

function renderUsers(users = []) {
  currentUsers = users;
  if (!users.length) { userList.innerHTML = '<p class="empty-state">No active hotspot clients reported by the router.</p>'; return; }
  const query = document.querySelector('#userSearch')?.value.toLowerCase() || '';
  const filter = document.querySelector('#userFilter')?.value || 'all';
  const visible = users.filter((user) => `${user.name || ''} ${user.address || ''} ${user.interface || ''}`.toLowerCase().includes(query)).filter((user) => filter !== 'fast' || Number(user.rx || 0) + Number(user.tx || 0) > 10000000);
  userList.innerHTML = visible.length ? visible.map((user) => `<div class="user-row"><span class="user-avatar">${(user.name || user.address || '??').slice(0, 2).toUpperCase()}</span><div><strong>${user.name || 'Unknown client'}</strong><small>${user.address || '--'} · ${user.interface || 'interface unknown'}</small></div><span class="user-usage">${formatMbps(Number(user.rx || 0) + Number(user.tx || 0))}</span><button class="client-action" data-action="limit" data-address="${user.address || ''}">Limit</button><button class="client-action" data-action="disconnect" data-id="${user['.id'] || ''}" data-address="${user.address || ''}">Disconnect</button><button class="client-action danger" data-action="block" data-address="${user.address || ''}">Block</button><span class="online-dot"></span></div>`).join('') : '<p class="empty-state">No clients match this filter.</p>';
  document.querySelectorAll('.client-action').forEach((button) => button.addEventListener('click', () => clientAction(button.dataset)));
}

function renderDevices(devices = []) {
  if (!devices.length) { deviceList.innerHTML = '<p class="empty-state">No device telemetry reported by the router.</p>'; return; }
  document.querySelector('#deviceCount').textContent = `${devices.length} interfaces`;
  deviceList.innerHTML = devices.slice(0, 12).map((device) => `<div class="device-row"><span class="device-symbol">${device.running ? '◉' : '○'}</span><div><strong>${device.name || 'Unnamed interface'}</strong><small>${device.interface || '--'} · ${device.address || 'No comment'}</small></div><span class="device-speed"><b>${formatMbps(device.rate)}</b></span><div class="usage-bar"><span style="width:${Math.min(100, Number(device.rate) / 1000000 / 2)}%"></span></div></div>`).join('');
}

function renderAlerts(alerts = []) {
  document.querySelector('#alertCount').textContent = `${alerts.length} active`;
  document.querySelector('#alertList').innerHTML = alerts.length ? alerts.map((alert) => `<div class="alert-row ${alert.severity}"><span class="alert-mark">!</span><div><strong>${alert.title}</strong><small>${alert.detail}</small></div></div>`).join('') : '<p class="empty-state">No active alerts. Your network looks clear.</p>';
}

function renderSessionAnalysis(analysis = {}) {
  const causes = analysis.causes || {};
  const events = analysis.observedEvents || [];
  const idleClients = analysis.idleClients || [];
  const container = document.querySelector('#sessionAnalysis');
  container.innerHTML = `<div class="analysis-heading"><strong>Session termination analysis</strong><small>${analysis.note || 'Waiting for RouterOS logs...'}</small></div><div class="analysis-stats"><span><b>${events.length}</b> events</span><span><b>${causes.timeout || 0}</b> timeouts</span><span><b>${causes.authentication || 0}</b> auth failures</span><span><b>${causes.link || 0}</b> link events</span></div>${idleClients.length ? `<div class="idle-warning"><strong>${idleClients.length} potentially idle clients</strong><small>${idleClients.map((client) => `${client.name} (${client.address}) idle ${client.idle}`).join(' · ')}</small></div>` : ''}${events.slice(-3).map((event) => `<div class="termination-event"><span>↘</span><div><strong>${event.message}</strong><small>${event.at}${event.address ? ` · ${event.address}` : ''}</small></div></div>`).join('')}`;
}

function renderTopology(topology = {}) {
  const root = topology.root;
  const nodes = topology.nodes || [];
  const neighbors = topology.neighbors || [];
  const container = document.querySelector('#topologyNodes');
  if (!root) { container.innerHTML = '<span class="empty-state">No topology data reported.</span>'; return; }
  container.innerHTML = `<span class="topology-root"><i></i>${root.label}<small>${root.location}</small></span>${nodes.map((node) => `<span class="topology-link">→</span><span class="topology-node ${node.status === 'offline' ? 'offline' : ''}"><i></i>${node.label}<small>${node.type} · ${node.clients} clients</small></span>`).join('')}${neighbors.map((node) => `<span class="topology-link neighbor-link">→</span><span class="topology-node neighbor"><i></i>${node.label}<small>${node.protocol} · ${node.parentId} · ${node.address}</small></span>`).join('')}`;
}

async function clientAction(data) {
  const action = data.action;
  if (action === 'limit') { const rate = window.prompt(`Set Mbps limit for ${data.address || 'this client'}`, '10'); if (!rate) return; data.rateMbps = rate; }
  else if (!window.confirm(`${action === 'block' ? 'Block' : 'Disconnect'} ${data.address || 'this client'}?`)) return;
  const response = await fetch('/api/client-action', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...data, action }) });
  const result = await response.json();
  if (!response.ok) return window.alert(result.error || 'The router rejected this action.');
  loadNetwork();
}

function renderNetwork(data) {
  const resource = data.resource || {};
  const interfaces = data.interfaces || [];
  const clients = data.clients || [];
  const totalRate = interfaces.filter((item) => item.running !== 'false').reduce((sum, item) => sum + Number(item['tx-bit-rate'] || 0) + Number(item['rx-bit-rate'] || 0), 0);
  setMetric(0, resource.uptime ? 'online' : '--');
  setMetric(1, clients.length);
  setMetric(2, formatMbps(totalRate));
  setMetric(3, resource.uptime || '--');
  document.querySelector('.subtitle').textContent = `${resource['board-name'] || 'RouterOS gateway'} · ${interfaces.length} interfaces · ${clients.length} active clients`;
  document.querySelector('.sync').innerHTML = '<span class="pulse"></span>Live from MikroTik';
  document.querySelector('.router-node strong').textContent = resource['identity'] || 'MikroTik router';
  document.querySelector('.router-node small').textContent = `${resource.version || 'RouterOS'} · Online`;
  document.querySelector('.router-node label').textContent = data.location || 'Location not configured';
  renderUsers(clients);
  renderAlerts(data.alerts || []);
  renderSessionAnalysis(data.sessionAnalysis || {});
  renderTopology(data.topology || {});
  renderDevices(interfaces.filter((item) => item.type !== 'loopback').map((item) => ({ name: item.name, interface: item.type, address: item.comment, rate: Number(item['tx-bit-rate'] || 0) + Number(item['rx-bit-rate'] || 0) })));
}

async function loadNetwork() {
  if (state.refreshing) return;
  state.refreshing = true;
  refreshButton.classList.add('is-refreshing');
  lastChecked.textContent = 'updating...';
  try {
    const response = await fetch('/api/overview', { headers: { Accept: 'application/json' } });
    const payload = await response.json();
    if (response.status === 401) { showAuth('login'); return; }
    if (!response.ok) throw new Error(payload.error || 'Network gateway returned an error');
    hideAuth();
    document.querySelector('#networkName').textContent = payload.networkName || 'Your network';
    setConnectionState('connected', 'Connected to your MikroTik gateway');
    renderNetwork(payload);
  } catch (error) {
    const configured = error.message !== 'Observer is not configured';
    setConnectionState(configured ? 'offline' : 'unconfigured', configured ? 'Router unavailable' : 'Connect Observer to your MikroTik gateway');
    setMetric(0, '--'); setMetric(1, '--'); setMetric(2, '--'); setMetric(3, '--');
    renderUsers(); renderDevices(); renderAlerts(); renderSessionAnalysis(); renderTopology();
    document.querySelector('.subtitle').textContent = error.message;
  } finally {
    lastChecked.textContent = 'just now';
    refreshButton.classList.remove('is-refreshing');
    state.refreshing = false;
  }
}

refreshButton.addEventListener('click', loadNetwork);
document.querySelector('#loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const response = await fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.fromEntries(form)) });
  const result = await response.json();
  if (!response.ok) return showFormMessage('loginMessage', result.error);
  showFormMessage('loginMessage', 'Signed in. Loading your network...', false);
  document.querySelector('#profileEmail').textContent = form.get('email');
  loadNetwork();
});

document.querySelector('#setupForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const response = await fetch('/api/setup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.fromEntries(form)) });
  const result = await response.json();
  if (!response.ok) return showFormMessage('setupMessage', result.error);
  document.querySelector('#setupForm').hidden = true;
  document.querySelector('#setupConfirmation').hidden = false;
});

document.querySelector('#continueToLogin').addEventListener('click', () => {
  document.querySelector('#setupForm').hidden = false;
  document.querySelector('#setupConfirmation').hidden = true;
  showAuth('login');
  showFormMessage('loginMessage', 'Setup saved. Sign in to connect to your network.', false);
});

document.querySelector('#logoutButton').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST' });
  showAuth('login');
});
document.querySelector('#userSearch').addEventListener('input', () => renderUsers(currentUsers));
document.querySelector('#userFilter').addEventListener('change', () => renderUsers(currentUsers));

document.querySelectorAll('.nav-item').forEach((item) => item.addEventListener('click', () => {
  document.querySelectorAll('.nav-item').forEach((navItem) => navItem.classList.remove('active'));
  item.classList.add('active');
}));
document.querySelectorAll('.zoom').forEach((button) => button.addEventListener('click', () => {
  document.querySelectorAll('.zoom').forEach((item) => item.classList.remove('active'));
  button.classList.add('active');
}));
fetch('/api/session').then((response) => response.json()).then((session) => {
  if (!session.configured) showAuth('setup');
  else if (!session.authenticated) showAuth('login');
  else { document.querySelector('#networkName').textContent = session.networkName || 'Your network'; document.querySelector('#profileEmail').textContent = session.email || 'Operator'; loadNetwork(); }
});
window.setInterval(loadNetwork, 30000);