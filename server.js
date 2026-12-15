const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');
const r2 = require('./r2');
const moderation = require('./moderation');

const app = express();
const PORT = process.env.PORT || 10000;
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me-in-prod';

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

// =================== Helpers ===================

function signToken(user) {
  return jwt.sign(
    { id: user.id, username: user.username, is_admin: user.is_admin },
    JWT_SECRET,
    { expiresIn: '7d' }
  );
}

function auth(req, res, next) {
  const h = req.headers.authorization;
  if (!h) return res.status(401).json({ error: 'Token manquant' });
  try {
    req.user = jwt.verify(h.replace('Bearer ', ''), JWT_SECRET);
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Token invalide' });
  }
}

function optionalAuth(req, res, next) {
  const h = req.headers.authorization;
  if (h) {
    try { req.user = jwt.verify(h.replace('Bearer ', ''), JWT_SECRET); } catch (_) {}
  }
  next();
}

function adminOnly(req, res, next) {
  if (!req.user?.is_admin) return res.status(403).json({ error: 'Admin uniquement' });
  next();
}

async function isActiveSubscriber(subscriberId, creatorId) {
  if (!subscriberId) return false;
  if (subscriberId === creatorId) return true;
  const r = await db.pool.query(
    `SELECT 1 FROM subscriptions
     WHERE subscriber_id = $1 AND creator_id = $2
       AND status = 'active' AND ends_at > NOW()`,
    [subscriberId, creatorId]
  );
  return r.rowCount > 0;
}

async function formatPost(p, viewerId) {
  let canView = true;
  if (p.subscriber_only) {
    canView = await isActiveSubscriber(viewerId, p.user_id);
  }
  const media_url = (canView && p.media_url)
    ? await r2.getPresignedUrl(p.media_url)
    : null;
  return {
    id: p.id,
    user_id: p.user_id,
    username: p.username,
    author_verified: p.author_verified,
    author_avatar: p.author_avatar,
    content: canView ? p.content : '🔒 Contenu réservé aux abonnés',
    media_url,
    media_type: canView ? p.media_type : null,
    subscriber_only: p.subscriber_only,
    locked: !canView,
    is_flagged: p.is_flagged,
    alert_message: p.alert_message,
    likes_count: parseInt(p.likes_count, 10),
    reports_count: p.reports_count !== undefined ? parseInt(p.reports_count, 10) : 0,
    liked_by_me: parseInt(p.liked_by_me || 0, 10) > 0,
    created_at: p.created_at,
  };
}

// =================== Auth Routes ===================

app.post('/api/auth/register', async (req, res) => {
  try {
    const { email, username, password } = req.body || {};
    if (!email || !username || !password) {
      return res.status(400).json({ error: 'Champs manquants' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Mot de passe trop court (min 6)' });
    }
    if (!/^[a-z0-9_]{3,30}$/i.test(username)) {
      return res.status(400).json({ error: 'Username invalide (3-30, lettres/chiffres/_)' });
    }
    const hash = await bcrypt.hash(password, 10);
    const result = await db.pool.query(
      `INSERT INTO users (email, username, password_hash)
       VALUES ($1, $2, $3)
       RETURNING id, email, username, is_verified, is_admin, bio`,
      [email.toLowerCase().trim(), username.toLowerCase().trim(), hash]
    );
    const user = result.rows[0];
    const token = signToken(user);
    res.json({ token, user });
  } catch (e) {
    if (e.code === '23505') return res.status(400).json({ error: 'Email ou username déjà utilisé' });
    console.error('register error', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) return res.status(400).json({ error: 'Champs manquants' });
    const r = await db.pool.query(
      'SELECT * FROM users WHERE email = $1',
      [email.toLowerCase().trim()]
    );
    const user = r.rows[0];
    if (!user) return res.status(400).json({ error: 'Identifiants invalides' });
    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) return res.status(400).json({ error: 'Identifiants invalides' });
    const token = signToken(user);
    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        username: user.username,
        is_verified: user.is_verified,
        is_admin: user.is_admin,
        bio: user.bio,
      },
    });
  } catch (e) {
    console.error('login error', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

app.get('/api/auth/me', auth, async (req, res) => {
  const r = await db.pool.query(
    'SELECT id, email, username, bio, avatar_url, is_verified, is_admin FROM users WHERE id=$1',
    [req.user.id]
  );
  if (!r.rows[0]) return res.status(404).json({ error: 'Utilisateur introuvable' });
  res.json(r.rows[0]);
});

// =================== Verification ===================

app.post('/api/verification/request', auth, upload.single('file'), async (req, res) => {
  try {
    const userCheck = await db.pool.query('SELECT is_verified FROM users WHERE id=$1', [req.user.id]);
    if (userCheck.rows[0]?.is_verified) {
      return res.status(400).json({ error: 'Déjà vérifié' });
    }
    const pending = await db.pool.query(
      "SELECT id FROM verification_requests WHERE user_id=$1 AND status='pending'",
      [req.user.id]
    );
    if (pending.rowCount > 0) {
      return res.status(400).json({ error: 'Demande déjà en attente' });
    }
    const { text } = req.body || {};
    let fileKey = null;
    if (req.file) {
      const allowed = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
      if (!allowed.includes(req.file.mimetype)) {
        return res.status(400).json({ error: 'Type de fichier non autorisé' });
      }
      if (!process.env.R2_BUCKET) {
        return res.status(400).json({ error: 'Stockage R2 non configuré' });
      }
      fileKey = `verify/${req.user.id}/${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      await r2.uploadBuffer(fileKey, req.file.buffer, req.file.mimetype);
    }
    if (!text && !fileKey) {
      return res.status(400).json({ error: 'Fournir un texte ou un fichier' });
    }
    await db.pool.query(
      'INSERT INTO verification_requests (user_id, text, file_url) VALUES ($1, $2, $3)',
      [req.user.id, text || '', fileKey]
    );
    res.json({ ok: true });
  } catch (e) {
    console.error('verify error', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

app.get('/api/verification/status', auth, async (req, res) => {
  const r = await db.pool.query(
    `SELECT id, status, created_at FROM verification_requests
     WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1`,
    [req.user.id]
  );
  res.json(r.rows[0] || null);
});

// =================== Admin ===================

app.get('/api/admin/verification-requests', auth, adminOnly, async (req, res) => {
  const r = await db.pool.query(`
    SELECT vr.*, u.username, u.email
    FROM verification_requests vr
    JOIN users u ON u.id = vr.user_id
    WHERE vr.status = 'pending'
    ORDER BY vr.created_at ASC
  `);
  for (const row of r.rows) {
    if (row.file_url) row.file_url_signed = await r2.getPresignedUrl(row.file_url);
  }
  res.json(r.rows);
});

app.post('/api/admin/verification-requests/:id/review', auth, adminOnly, async (req, res) => {
  const { decision } = req.body || {};
  const id = parseInt(req.params.id, 10);
  if (!['approve', 'reject'].includes(decision)) {
    return res.status(400).json({ error: 'decision invalide' });
  }
  const r = await db.pool.query('SELECT * FROM verification_requests WHERE id=$1', [id]);
  const reqRow = r.rows[0];
  if (!reqRow) return res.status(404).json({ error: 'Demande introuvable' });
  if (reqRow.status !== 'pending') return res.status(400).json({ error: 'Déjà traitée' });

  const status = decision === 'approve' ? 'approved' : 'rejected';
  await db.pool.query(
    'UPDATE verification_requests SET status=$1, reviewed_at=NOW() WHERE id=$2',
    [status, id]
  );
  if (status === 'approved') {
    await db.pool.query('UPDATE users SET is_verified=true WHERE id=$1', [reqRow.user_id]);
  }
  res.json({ ok: true });
});

app.get('/api/admin/subscriptions', auth, adminOnly, async (req, res) => {
  const r = await db.pool.query(`
    SELECT s.*, sc.username AS subscriber_name, cr.username AS creator_name
    FROM subscriptions s
    JOIN users sc ON sc.id = s.subscriber_id
    JOIN users cr ON cr.id = s.creator_id
    WHERE s.status = 'pending'
    ORDER BY s.created_at DESC
  `);
  res.json(r.rows);
});

app.post('/api/admin/subscriptions/:id/confirm', auth, adminOnly, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const s = await db.pool.query('SELECT * FROM subscriptions WHERE id=$1', [id]);
  if (!s.rows[0]) return res.status(404).json({ error: 'Introuvable' });
  const startsAt = new Date();
  const endsAt = new Date(startsAt.getTime() + 30 * 24 * 60 * 60 * 1000);
  await db.pool.query(
    "UPDATE subscriptions SET status='active', starts_at=$1, ends_at=$2 WHERE id=$3",
    [startsAt, endsAt, id]
  );
  res.json({ ok: true });
});

app.get('/api/admin/flagged-posts', auth, adminOnly, async (req, res) => {
  const r = await db.pool.query(`
    SELECT p.*, u.username,
      (SELECT COUNT(*) FROM reports WHERE post_id=p.id) AS reports_count
    FROM posts p
    JOIN users u ON u.id = p.user_id
    WHERE p.is_flagged = true
    ORDER BY p.created_at DESC
    LIMIT 50
  `);
  const posts = [];
  for (const p of r.rows) {
    posts.push(await formatPost(p, req.user.id));
  }
  res.json(posts);
});

app.delete('/api/admin/posts/:id', auth, adminOnly, async (req, res) => {
  await db.pool.query('DELETE FROM posts WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
});

// =================== Profile ===================

app.get('/api/profile/:username', optionalAuth, async (req, res) => {
  const r = await db.pool.query(
    `SELECT id, username, bio, avatar_url, is_verified, is_admin, created_at
     FROM users WHERE username=$1`,
    [req.params.username.toLowerCase()]
  );
  const user = r.rows[0];
  if (!user) return res.status(404).json({ error: 'Profil introuvable' });

  const followers = await db.pool.query(
    "SELECT COUNT(*) FROM subscriptions WHERE creator_id=$1 AND status='active' AND ends_at > NOW()",
    [user.id]
  );
  const posts = await db.pool.query(
    'SELECT COUNT(*) FROM posts WHERE user_id=$1',
    [user.id]
  );
  const plan = await db.pool.query(
    'SELECT * FROM subscription_plans WHERE user_id=$1',
    [user.id]
  );
  const subStatus = req.user
    ? await isActiveSubscriber(req.user.id, user.id)
    : false;

  res.json({
    user,
    followers: parseInt(followers.rows[0].count, 10),
    posts_count: parseInt(posts.rows[0].count, 10),
    plan: plan.rows[0] || null,
    is_subscriber: subStatus,
  });
});

// =================== Posts ===================

app.post('/api/posts', auth, upload.single('media'), async (req, res) => {
  try {
    const u = await db.pool.query('SELECT is_verified FROM users WHERE id=$1', [req.user.id]);
    if (!u.rows[0]?.is_verified) {
      return res.status(403).json({ error: 'Compte non vérifié - publication impossible' });
    }

    const content = (req.body.content || '').trim();
    const subOnlyRaw = req.body.subscriber_only;
    const subscriber_only = subOnlyRaw === 'true' || subOnlyRaw === true;

    if (!content && !req.file) {
      return res.status(400).json({ error: 'Post vide' });
    }
    if (content.length > 5000) {
      return res.status(400).json({ error: 'Contenu trop long (5000 max)' });
    }

    let mediaKey = null;
    let mediaType = null;
    if (req.file) {
      const allowed = [
        'image/jpeg', 'image/png', 'image/webp',
        'video/mp4', 'video/webm',
      ];
      if (!allowed.includes(req.file.mimetype)) {
        return res.status(400).json({ error: 'Type média non autorisé' });
      }
      if (!process.env.R2_BUCKET) {
        return res.status(400).json({ error: 'Stockage R2 non configuré' });
      }
      mediaKey = `posts/${req.user.id}/${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
      await r2.uploadBuffer(mediaKey, req.file.buffer, req.file.mimetype);
      mediaType = req.file.mimetype.startsWith('video') ? 'video' : 'image';
    }

    // Modération automatique
    const modResult = await moderation.analyzePost(content, req.user.id, db.pool);

    const result = await db.pool.query(
      `INSERT INTO posts (user_id, content, media_url, media_type, subscriber_only, is_flagged, alert_message)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING *`,
      [req.user.id, content, mediaKey, mediaType, subscriber_only,
       modResult.is_flagged, modResult.alert_message]
    );

    const p = result.rows[0];
    const fresh = await db.pool.query(
      `SELECT p.*, u.username, u.is_verified AS author_verified, u.avatar_url AS author_avatar,
        0 AS likes_count, 0 AS liked_by_me, 0 AS reports_count
       FROM posts p JOIN users u ON u.id = p.user_id WHERE p.id=$1`,
      [p.id]
    );
    res.json(await formatPost(fresh.rows[0], req.user.id));
  } catch (e) {
    console.error('post create error', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

async function getPostsList(res, viewerId, filter, limit) {
  const params = [viewerId, limit];
  let where = '';
  if (filter.username) {
    const u = await db.pool.query(
      'SELECT id FROM users WHERE username=$1',
      [filter.username.toLowerCase()]
    );
    if (!u.rows[0]) return res.status(404).json({ error: 'Utilisateur introuvable' });
    where = 'WHERE p.user_id = ' + parseInt(u.rows[0].id, 10);
  }
  const r = await db.pool.query(
    `SELECT p.*, u.username, u.is_verified AS author_verified, u.avatar_url AS author_avatar,
      (SELECT COUNT(*) FROM likes WHERE post_id = p.id) AS likes_count,
      (SELECT COUNT(*) FROM reports WHERE post_id = p.id) AS reports_count,
      (SELECT COUNT(*) FROM likes WHERE post_id = p.id AND user_id = $1) AS liked_by_me
     FROM posts p JOIN users u ON u.id = p.user_id
     ${where}
     ORDER BY p.created_at DESC
     LIMIT $2`,
    params
  );
  const posts = [];
  for (const p of r.rows) {
    posts.push(await formatPost(p, viewerId));
  }
  res.json(posts);
}

app.get('/api/posts', optionalAuth, async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit || '50', 10), 100);
  await getPostsList(res, req.user?.id || null, {}, limit);
});

app.get('/api/posts/user/:username', optionalAuth, async (req, res) => {
  await getPostsList(res, req.user?.id || null, { username: req.params.username }, 50);
});

app.post('/api/posts/:id/like', auth, async (req, res) => {
  const postId = parseInt(req.params.id, 10);
  const existing = await db.pool.query(
    'SELECT id FROM likes WHERE post_id=$1 AND user_id=$2',
    [postId, req.user.id]
  );
  if (existing.rowCount > 0) {
    await db.pool.query('DELETE FROM likes WHERE id=$1', [existing.rows[0].id]);
    return res.json({ liked: false });
  }
  await db.pool.query(
    'INSERT INTO likes (post_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
    [postId, req.user.id]
  );
  res.json({ liked: true });
});

app.post('/api/posts/:id/report', auth, async (req, res) => {
  const postId = parseInt(req.params.id, 10);
  const { reason } = req.body || {};
  await db.pool.query(
    'INSERT INTO reports (post_id, reporter_id, reason) VALUES ($1, $2, $3)',
    [postId, req.user.id, reason || 'Signalement']
  );
  const count = await db.pool.query(
    'SELECT COUNT(*) FROM reports WHERE post_id=$1',
    [postId]
  );
  if (parseInt(count.rows[0].count, 10) >= 3) {
    await db.pool.query(
      `UPDATE posts SET is_flagged=true,
       alert_message='Contenu potentiellement trompeur / faux post détecté (signalements multiples)'
       WHERE id=$1`,
      [postId]
    );
  }
  res.json({ ok: true });
});

// =================== Subscription Plans ===================

app.put('/api/subscription-plan', auth, async (req, res) => {
  const { price, description } = req.body || {};
  const p = parseFloat(price);
  if (isNaN(p) || p < 0) return res.status(400).json({ error: 'Prix invalide' });
  const existing = await db.pool.query(
    'SELECT id FROM subscription_plans WHERE user_id=$1',
    [req.user.id]
  );
  if (existing.rowCount > 0) {
    await db.pool.query(
      'UPDATE subscription_plans SET price=$1, description=$2 WHERE user_id=$3',
      [p, description || '', req.user.id]
    );
  } else {
    await db.pool.query(
      'INSERT INTO subscription_plans (user_id, price, description) VALUES ($1, $2, $3)',
      [req.user.id, p, description || '']
    );
  }
  res.json({ ok: true });
});

app.post('/api/subscriptions/request', auth, async (req, res) => {
  try {
    const { creator_username } = req.body || {};
    if (!creator_username) return res.status(400).json({ error: 'creator_username requis' });
    const c = await db.pool.query(
      'SELECT id FROM users WHERE username=$1',
      [creator_username.toLowerCase()]
    );
    if (!c.rows[0]) return res.status(404).json({ error: 'Créateur introuvable' });
    const creatorId = c.rows[0].id;
    if (creatorId === req.user.id) {
      return res.status(400).json({ error: 'Impossible de s\'abonner à soi-même' });
    }
    const plan = await db.pool.query(
      'SELECT * FROM subscription_plans WHERE user_id=$1',
      [creatorId]
    );
    if (!plan.rows[0]) return res.status(400).json({ error: 'Pas d\'offre d\'abonnement' });

    const existing = await db.pool.query(
      "SELECT * FROM subscriptions WHERE subscriber_id=$1 AND creator_id=$2 AND status='pending'",
      [req.user.id, creatorId]
    );
    if (existing.rowCount > 0) {
      return res.json({
        payment_ref: existing.rows[0].payment_ref,
        amount: existing.rows[0].amount,
        already: true,
      });
    }
    const paymentRef = 'SUB-' + crypto.randomBytes(4).toString('hex').toUpperCase();
    await db.pool.query(
      `INSERT INTO subscriptions (subscriber_id, creator_id, payment_ref, amount, status)
       VALUES ($1, $2, $3, $4, 'pending')`,
      [req.user.id, creatorId, paymentRef, plan.rows[0].price]
    );
    res.json({ payment_ref: paymentRef, amount: plan.rows[0].price });
  } catch (e) {
    console.error('sub request error', e);
    res.status(500).json({ error: 'Erreur serveur' });
  }
});

app.get('/api/subscriptions/mine', auth, async (req, res) => {
  const r = await db.pool.query(`
    SELECT s.*, u.username AS creator_name
    FROM subscriptions s
    JOIN users u ON u.id = s.creator_id
    WHERE s.subscriber_id = $1
    ORDER BY s.created_at DESC
  `, [req.user.id]);
  res.json(r.rows);
});

// =================== SPA Fallback ===================

app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Not found' });
  }
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// =================== Startup ===================

(async () => {
  try {
    await db.init();
    console.log('✅ Tables prêtes');

    const adminEmail = process.env.ADMIN_EMAIL || 'admin@example.com';
    const adminPassword = process.env.ADMIN_PASSWORD || 'admin123';
    const exists = await db.pool.query(
      'SELECT id FROM users WHERE email=$1',
      [adminEmail.toLowerCase()]
    );
    if (exists.rowCount === 0) {
      const hash = await bcrypt.hash(adminPassword, 1
