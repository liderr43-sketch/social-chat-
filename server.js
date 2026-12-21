
const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');
const { Pool } = require('pg');
const { OAuth2Client } = require('google-auth-library');
const jwt = require('jsonwebtoken');

const PORT = process.env.PORT || 3000;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const JWT_SECRET = process.env.JWT_SECRET || 'change-me-please';

if (!GOOGLE_CLIENT_ID) console.warn("GOOGLE_CLIENT_ID o'rnatilmagan!");

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL && process.env.DATABASE_URL.includes('railway.internal')
    ? false
    : { rejectUnauthorized: false },
});

const oauth = new OAuth2Client(GOOGLE_CLIENT_ID);

async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      google_sub TEXT UNIQUE NOT NULL,
      email TEXT,
      name TEXT DEFAULT '',
      nickname TEXT DEFAULT '',
      bio TEXT DEFAULT '',
      avatar TEXT,
      profile_done BOOLEAN DEFAULT FALSE,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS messages (
      id SERIAL PRIMARY KEY,
      user_id INT REFERENCES users(id),
      text TEXT NOT NULL,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
}

function publicUser(u) {
  return {
    id: u.id,
    name: u.name,
    nickname: u.nickname,
    bio: u.bio,
    avatar: u.avatar,
    profile_done: u.profile_done,
  };
}

function auth(req, res, next) {
  const h = req.headers.authorization || '';
  const token = h.startsWith('Bearer ') ? h.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Kirish kerak' });
  try {
    req.userId = jwt.verify(token, JWT_SECRET).id;
    next();
  } catch {
    res.status(401).json({ error: 'Sessiya tugagan, qayta kiring' });
  }
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/config', (req, res) => {
  res.json({ googleClientId: GOOGLE_CLIENT_ID });
});

// Gmail orqali kirish: Google'dan kelgan tokenni tekshiramiz
app.post('/api/auth/google', wrap(async (req, res) => {
  let payload;
  try {
    const ticket = await oauth.verifyIdToken({
      idToken: req.body.credential,
      audience: GOOGLE_CLIENT_ID,
    });
    payload = ticket.getPayload();
  } catch {
    return res.status(401).json({ error: 'Google kirish xatosi' });
  }

  const r = await pool.query(
    `INSERT INTO users (google_sub, email, name)
     VALUES ($1, $2, $3)
     ON CONFLICT (google_sub) DO UPDATE SET email = EXCLUDED.email
     RETURNING *`,
    [payload.sub, payload.email || '', payload.name || '']
  );
  const u = r.rows[0];
  const token = jwt.sign({ id: u.id }, JWT_SECRET, { expiresIn: '30d' });
  res.json({ token, user: publicUser(u) });
}));

app.get('/api/me', auth, wrap(async (req, res) => {
  const r = await pool.query('SELECT * FROM users WHERE id = $1', [req.userId]);
  if (!r.rows[0]) return res.status(404).json({ error: 'Foydalanuvchi topilmadi' });
  res.json({ user: publicUser(r.rows[0]) });
}));

app.put('/api/profile', auth, wrap(async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim().slice(0, 40);
  if (!name) return res.status(400).json({ error: 'Ism kiritilishi shart' });
  const nickname = String(b.nickname || '').trim().slice(0, 30);
  const bio = String(b.bio || '').trim().slice(0, 200);

  const cur = await pool.query('SELECT avatar FROM users WHERE id = $1', [req.userId]);
  let avatar = cur.rows[0] ? cur.rows[0].avatar : null;
  if (b.avatar !== undefined) {
    avatar = typeof b.avatar === 'string' && b.avatar.startsWith('data:image/') && b.avatar.length <= 400000
      ? b.avatar
      : null;
  }

  const r = await pool.query(
    `UPDATE users SET name = $1, nickname = $2, bio = $3, avatar = $4, profile_done = TRUE
     WHERE id = $5 RETURNING *`,
    [name, nickname, bio, avatar, req.userId]
  );
  res.json({ user: publicUser(r.rows[0]) });
}));

app.get('/api/messages', auth, wrap(async (req, res) => {
  const r = await pool.query(
    `SELECT m.id, m.text, m.created_at,
            u.id AS uid, u.name, u.nickname, u.bio, u.avatar, u.profile_done
     FROM messages m JOIN users u ON u.id = m.user_id
     ORDER BY m.id DESC LIMIT 100`
  );
  const messages = r.rows.reverse().map((row) => ({
    id: row.id,
    text: row.text,
    created_at: row.created_at,
    user: {
      id: row.uid, name: row.name, nickname: row.nickname,
      bio: row.bio, avatar: row.avatar, profile_done: row.profile_done,
    },
  }));
  res.json({ messages });
}));

app.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ error: 'Server xatosi' });
});

const server = http.createServer(app);
const io = new Server(server);

io.use((socket, next) => {
  try {
    socket.userId = jwt.verify(socket.handshake.auth.token, JWT_SECRET).id;
    next();
  } catch {
    next(new Error('auth'));
  }
});

io.on('connection', (socket) => {
  socket.on('message', async (text) => {
    try {
      const clean = String(text || '').trim().slice(0, 2000);
      if (!clean) return;

      const u = await pool.query('SELECT * FROM users WHERE id = $1', [socket.userId]);
      if (!u.rows[0] || !u.rows[0].profile_done) return;

      const ins = await pool.query(
        'INSERT INTO messages (user_id, text) VALUES ($1, $2) RETURNING id, text, created_at',
        [socket.userId, clean]
      );
      io.emit('message', {
        id: ins.rows[0].id,
        text: ins.rows[0].text,
        created_at: ins.rows[0].created_at,
        user: publicUser(u.rows[0]),
      });
    } catch (e) {
      console.error(e);
    }
  });
});

initDb()
  .then(() => server.listen(PORT, () => console.log('Server ishga tushdi: ' + PORT)))
  .catch((e) => {
    console.error('Bazaga ulanishda xato:', e);
    process.exit(1);
  });
