let token = localStorage.getItem('token');
let me = null;
let socket = null;
let pendingAvatar = undefined;

const $ = (id) => document.getElementById(id);

function show(id) {
  ['login', 'profile', 'chat'].forEach((s) => $(s).classList.toggle('hidden', s !== id));
}

async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(path, { ...opts, headers });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Xatolik yuz berdi');
  return data;
}

function avatarEl(user, cls) {
  const el = document.createElement('div');
  el.className = cls;
  if (user.avatar) {
    const img = document.createElement('img');
    img.src = user.avatar;
    el.appendChild(img);
  } else {
    el.textContent = (user.name || '?').charAt(0).toUpperCase();
  }
  return el;
}

function waitForGoogle() {
  if (window.google && google.accounts) init();
  else setTimeout(waitForGoogle, 100);
}

async function init() {
  try {
    const cfg = await api('/api/config');
    google.accounts.id.initialize({ client_id: cfg.googleClientId, callback: onGoogleSignIn });
    google.accounts.id.renderButton($('gbtn'), {
      theme: 'filled_blue', size: 'large', shape: 'pill', text: 'signin_with',
    });

    if (token) {
      try {
        me = (await api('/api/me')).user;
        return afterLogin();
      } catch {
        localStorage.removeItem('token');
        token = null;
      }
    }
    show('login');
  } catch (e) {
    alert('Ilovani yuklashda xato: ' + e.message);
  }
}

async function onGoogleSignIn(resp) {
  try {
    const d = await api('/api/auth/google', {
      method: 'POST',
      body: JSON.stringify({ credential: resp.credential }),
    });
    token = d.token;
    localStorage.setItem('token', token);
    me = d.user;
    afterLogin();
  } catch (e) {
    alert(e.message);
  }
}

function afterLogin() {
  if (me.profile_done) openChat();
  else openProfile(false);
}

function openProfile(allowCancel) {
  $('nameInput').value = me.name || '';
  $('nicknameInput').value = me.nickname || '';
  $('bioInput').value = me.bio || '';
  pendingAvatar = undefined;
  $('avatarPreview').replaceChildren(avatarEl(me, 'avatar big'));
  $('profileCancel').classList.toggle('hidden', !allowCancel);
  show('profile');
}

function resizeImage(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const size = 256;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      const m = Math.min(img.width, img.height);
      const sx = (img.width - m) / 2;
      const sy = (img.height - m) / 2;
      ctx.drawImage(img, sx, sy, m, m, 0, 0, size, size);
      resolve(canvas.toDataURL('image/jpeg', 0.85));
    };
    img.onerror = reject;
    img.src = URL.createObjectURL(file);
  });
}

$('avatarInput').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    pendingAvatar = await resizeImage(file);
    $('avatarPreview').replaceChildren(avatarEl({ avatar: pendingAvatar, name: me.name }, 'avatar big'));
  } catch {
    alert('Rasmni o\'qib bo\'lmadi');
  }
});

$('profileForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = {
    name: $('nameInput').value,
    nickname: $('nicknameInput').value,
    bio: $('bioInput').value,
  };
  if (pendingAvatar !== undefined) body.avatar = pendingAvatar;
  try {
    const d = await api('/api/profile', { method: 'PUT', body: JSON.stringify(body) });
    me = d.user;
    openChat();
  } catch (err) {
    alert(err.message);
  }
});

$('profileCancel').addEventListener('click', () => openChat());
$('profileBtn').addEventListener('click', () => openProfile(true));

$('logoutBtn').addEventListener('click', () => {
  localStorage.removeItem('token');
  token = null;
  me = null;
  if (socket) { socket.disconnect(); socket = null; }
  if (window.google && google.accounts) google.accounts.id.disableAutoSelect();
  $('messages').innerHTML = '';
  show('login');
});

async function openChat() {
  show('chat');
  $('messages').innerHTML = '';
  try {
    const { messages } = await api('/api/messages');
    messages.forEach(addMessage);
  } catch (e) {
    alert(e.message);
  }
  connectSocket();
}

function connectSocket() {
  if (socket) return;
  socket = io({ auth: { token } });
  socket.on('message', addMessage);
  socket.on('connect_error', (err) => console.error('Socket xato:', err.message));
}

function addMessage(m) {
  const mine = m.user.id === me.id;
  const row = document.createElement('div');
  row.className = 'row' + (mine ? ' mine' : '');

  const bubble = document.createElement('div');
  bubble.className = 'bubble';

  const head = document.createElement('div');
  head.className = 'head';
  head.textContent = m.user.name + (m.user.nickname ? ' · ' + m.user.nickname : '');

  const text = document.createElement('div');
  text.className = 'text';
  text.textContent = m.text;

  const time = document.createElement('div');
  time.className = 'time';
  time.textContent = new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  bubble.append(head, text, time);
  row.append(avatarEl(m.user, 'avatar small'), bubble);

  const box = $('messages');
  box.appendChild(row);
  box.scrollTop = box.scrollHeight;
}

$('sendForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const t = $('msgInput').value.trim();
  if (!t || !socket) return;
  socket.emit('message', t);
  $('msgInput').value = '';
});

waitForGoogle();
