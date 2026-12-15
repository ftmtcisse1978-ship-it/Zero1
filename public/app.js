// ============ IndexedDB pour mode offline ============
const IDB_NAME = 'socialmvp-db';
const IDB_VERSION = 1;

function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('pending')) {
        db.createObjectStore('pending', { keyPath: 'id', autoIncrement: true });
      }
      if (!db.objectStoreNames.contains('feed')) {
        db.createObjectStore('feed', { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbAdd(store, item) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    const r = tx.objectStore(store).add(item);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function idbGetAll(store) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const r = tx.objectStore(store).getAll();
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function idbDelete(store, id) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    const r = tx.objectStore(store).delete(id);
    r.onsuccess = () => resolve();
    r.onerror = () => reject(r.error);
  });
}

async function idbPut(store, item) {
  const db = await idbOpen();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    const r = tx.objectStore(store).put(item);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

// ============ État global ============
const state = {
  token: localStorage.getItem('token') || null,
  user: JSON.parse(localStorage.getItem('user') || 'null'),
  currentView: 'feed',
  feedPosts: [],
  profileUsername: null,
};

// ============ API helper ============
const API = {
  async request(path, opts = {}) {
    const headers = opts.headers ? { ...opts.headers } : {};
    if (state.token) headers['Authorization'] = 'Bearer ' + state.token;
    let body = opts.body;
    if (body && !(body instanceof FormData)) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(body);
    }
    const res = await fetch('/api' + path, {
      method: opts.method || 'GET',
      headers,
      body,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Erreur ' + res.status);
    return data;
  },
  get(p) { return this.request(p); },
  post(p, b) { return this.request(p, { method: 'POST', body: b }); },
  put(p, b) { return this.request(p, { method: 'PUT', body: b }); },
  del(p) { return this.request(p, { method: 'DELETE' }); },
};

// ============ Utils ============
function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function timeAgo(iso) {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return 'à l\'instant';
  if (diff < 3600) return Math.floor(diff / 60) + ' min';
  if (diff < 86400) return Math.floor(diff / 3600) + ' h';
  if (diff < 604800) return Math.floor(diff / 86400) + ' j';
  return new Date(iso).toLocaleDateString('fr-FR');
}

function showToast(msg, duration = 2500) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), duration);
}

function setAuth(token, user) {
  state.token = token;
  state.user = user;
  if (token) localStorage.setItem('token', token);
  else localStorage.removeItem('token');
  if (user) localStorage.setItem('user', JSON.stringify(user));
  else localStorage.removeItem('user');
  renderNav();
}

// ============ Navigation ============
function go(view) {
  state.currentView = view;
  document.querySelectorAll('.view').forEach(v => v.classList.add('hidden'));
  const el = document.getElementById('view-' + view);
  if (el) el.classList.remove('hidden');
  if (view === 'feed') renderFeed();
  if (view === 'create') renderCreate();
  if (view === 'verify') renderVerify();
  if (view === 'admin') renderAdmin();
  if (view === 'account') renderAccount();
  if (view === 'auth') renderAuth();
}

function renderNav() {
  const nav = document.getElementById('nav');
  if (!state.token) {
    nav.innerHTML = '';
    return;
  }
  const items = [
    `<button onclick="go('feed')" class="${state.currentView === 'feed' ? 'primary' : ''}">Accueil</button>`,
    `<button onclick="go('create')" class="${state.currentView === 'create' ? 'primary' : ''}">➕ Poster</button>`,
    `<button onclick="go('profile', { username: '${state.user.username}' })">Mon profil</button>`,
    `<button onclick="go('account')">Compte</button>`,
  ];
  if (state.user.is_verified) {
    items.push(`<button onclick="go('verify')">Vérification</button>`);
  }
  if (state.user.is_admin) {
    items.push(`<button onclick="go('admin')">Admin</button>`);
  }
  items.push(`<button onclick="logout()" class="danger">Déconnexion</button>`);
  nav.innerHTML = items.join('');
}

function logout() {
  setAuth(null, null);
  go('auth');
}

// ============ Auth view ============
function renderAuth() {
  const el = document.getElementById('view-auth');
  el.innerHTML = `
    <div class="card">
      <div class="tabs">
        <button id="tab-login" class="active" onclick="switchAuthTab('login')">Connexion</button>
        <button id="tab-register" onclick="switchAuthTab('register')">Inscription</button>
      </div>
      <form id="form-auth" onsubmit="submitAuth(event)">
        <div id="field-email">
          <input type="email" id="auth-email" placeholder="Email" required>
        </div>
        <div id="field-username" class="hidden">
          <input type="text" id="auth-username" placeholder="Nom d'utilisateur (3-30, a-z0-9_)">
        </div>
        <div>
          <input type="password" id="auth-password" placeholder="Mot de passe" required minlength="6">
        </div>
        <button type="submit" id="btn-auth">Se connecter</button>
        <div id="auth-error" class="error"></div>
      </form>
      <p style="margin-top:12px;font-size:12px;color:#65676b">
        Mode démo admin : <b>admin@example.com</b> / <b>admin123</b>
      </p>
    </div>
  `;
}

window.switchAuthTab = (tab) => {
  document.getElementById('tab-login').classList.toggle('active', tab === 'login');
  document.getElementById('tab-register').classList.toggle('active', tab === 'register');
  document.getElementById('field-username').classList.toggle('hidden', tab !== 'register');
  document.getElementById('btn-auth').textContent = tab === 'login' ? 'Se connecter' : 'S\'inscrire';
  document.getElementById('form-auth').dataset.mode = tab;
};

window.submitAuth = async (e) => {
  e.preventDefault();
  const mode = e.target.dataset.mode || 'login';
  const email = document.getElementById('auth-email').value.trim();
  const password = document.getElementById('auth-password').value;
  const username = document.getElementById('auth-username').value.trim();
  const errEl = document.getElementById('auth-error');
  errEl.textContent = '';
  try {
    const body = mode === 'register' ? { email, username, password } : { email, password };
    const data = await API.post(mode === 'register' ? '/auth/register' : '/auth/login', body);
    setAuth(data.token, data.user);
    showToast(mode === 'register' ? 'Inscription réussie !' : 'Connecté');
    go('feed');
  } catch (err) {
    errEl.textContent = err.message;
  }
};

// ============ Feed view ============
async function renderFeed() {
  const el = document.getElementById('view-feed');
  el.innerHTML = '<div class="card">Chargement...</div>';
  try {
    let posts;
    if (!navigator.onLine) {
      posts = await idbGetAll('feed');
      showToast('Mode hors ligne — fil en cache');
    } else {
      posts = await API.get('/posts');
      // Met en cache pour offline
      for (const p of posts) {
        try { await idbPut('feed', p); } catch (_) {}
      }
    }
    state.feedPosts = posts;
    renderFeedHTML(posts);
  } catch (e) {
    // fallback offline
    const cached = await idbGetAll('feed');
    if (cached.length) {
      state.feedPosts = cached;
      renderFeedHTML(cached);
      showToast('Fil en cache (hors ligne)');
    } else {
      el.innerHTML = `<div class="card error">Erreur: ${escapeHtml(e.message)}</div>`;
    }
  }
}

function renderFeedHTML(posts) {
  const el = document.getElementById('view-feed');
  if (!posts.length) {
    el.innerHTML = '<div class="card">Aucune publication pour le moment.</div>';
    return;
  }
  el.innerHTML = posts.map(renderPostCard).join('');
}

function renderPostCard(p) {
  const isLiked = p.liked_by_me ? 'liked' : '';
  const verifiedBadge = p.author_verified
    ? '<span class="verified-badge">✓ Vérifié</span>'
    : '';
  const flagged = p.is_flagged
    ? `<div class="alert-banner">⚠️ ${escapeHtml(p.alert_message || 'Contenu potentiellement trompeur / faux post détecté')}</div>`
    : '';
  const locked = p.locked
    ? `<div class="locked-banner">🔒 Contenu réservé aux abonnés — <a href="#" onclick="go('profile', { username: '${escapeHtml(p.username)}' }); return false;">Voir le profil</a></div>`
    : '';
  let mediaHtml = '';
  if (p.media_url) {
    if (p.media_type === 'video') {
      mediaHtml = `<video class="post-media" controls src="${escapeHtml(p.media_url)}"></video>`;
    } else {
      mediaHtml = `<img class="post-media" src="${escapeHtml(p.media_url)}" alt="media">`;
    }
  }
  return `
    <div class="post-card" data-post-id="${p.id}">
      <div class="post-header">
        <div class="avatar" onclick="go('profile', { username: '${escapeHtml(p.username)}' })" style="cursor:pointer">
          ${escapeHtml(p.username[0]?.toUpperCase() || '?')}
        </div>
        <div>
          <div class="author-name" onclick="go('profile', { username: '${escapeHtml(p.username)}' })" style="cursor:pointer">
            ${escapeHtml(p.username)} ${verifiedBadge}
          </div>
          <div style="font-size:12px;color:#65676b">${timeAgo(p.created_at)}</div>
        </div>
      </div>
      ${flagged}
      ${locked}
      ${!p.locked ? `<div class="post-content">${escapeHtml(p.content)}</div>` : ''}
      ${!p.locked ? mediaHtml : ''}
      <div class="post-actions">
        <button class="${isLiked}" onclick="likePost(${p.id})">
          ❤️ ${p.likes_count}
        </button>
        <button onclick="reportPost(${p.id})">🚩 Signaler</button>
      </div>
    </div>
  `;
}

window.likePost = async (postId) => {
  if (!state.token) return showToast('Connectez-vous pour liker');
  if (!navigator.onLine) {
    await idbAdd('pending', { type: 'like', postId, ts: Date.now() });
    showToast('Like enregistré (sync à la reconnexion)');
    return;
  }
  try {
    const res = await API.post(`/posts/${postId}/like`);
    // Met à jour l'UI localement
    const post = state.feedPosts.find(p => p.id === postId);
    if (post) {
      post.liked_by_me = res.liked;
      post.likes_count += res.liked ? 1 : -1;
    }
    renderFeedHTML(state.feedPosts);
  } catch (e) {
    showToast('Erreur: ' + e.message);
  }
};

window.reportPost = async (postId) => {
  if (!state.token) return showToast('Connectez-vous pour signaler');
  const reason = prompt('Raison du signalement:', 'Faux post');
  if (!reason) return;
  try {
    await API.post(`/posts/${postId}/report`, { reason });
    showToast('Signalement envoyé');
  } catch (e) {
    showToast('Erreur: ' + e.message);
  }
};

// ============ Create view ============
function renderCreate() {
  const el = document.getElementById('view-create');
  if (!state.token) {
    el.innerHTML = '<div class="card">Connectez-vous pour publier.</div>';
    return;
  }
  if (!state.user.is_verified) {
    el.innerHTML = `
      <div class="card">
        <h3>Compte non vérifié</h3>
        <p style="margin:8px 0">Vous devez être vérifié pour publier.</p>
        <button onclick="go('verify')">Demander la vérification</button>
      </div>
    `;
    return;
  }
  el.innerHTML = `
    <div class="card">
      <h3>Nouvelle publication</h3>
      <form id="form-post" onsubmit="submitPost(event)">
        <textarea id="post-content" placeholder="Que voulez-vous partager ?" maxlength="5000"></textarea>
        <input type="file" id="post-media" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm">
        <label class="row" style="font-size:14px">
          <input type="checkbox" id="post-subonly" style="width:auto">
          🔒 Réservé aux abonnés
        </label>
        <button type="submit" id="btn-post">Publier</button>
        <div id="post-error" class="error"></div>
      </form>
    </div>
  `;
}

window.submitPost = async (e) => {
  e.preventDefault();
  const content = document.getElementById('post-content').value.trim();
  const fileInput = document.getElementById('post-media');
  const file = fileInput.files[0];
  const subOnly = document.getElementById('post-subonly').checked;
  const errEl = document.getElementById('post-error');
  errEl.textContent = '';

  if (!content && !file) {
    errEl.textContent = 'Texte ou média requis';
    return;
  }

  if (!navigator.onLine) {
    // Offline: texte seulement
    if (file) {
      errEl.textContent = 'Upload média indisponible hors ligne';
      return;
    }
    await idbAdd('pending', {
      type: 'post',
      content,
      subscriber_only: subOnly,
      ts: Date.now(),
    });
    showToast('Post enregistré, sera publié à la reconnexion');
    go('feed');
    return;
  }

  try {
    const fd = new FormData();
    fd.append('content', content);
    fd.append('subscriber_only', subOnly ? 'true' : 'false');
    if (file) fd.append('media', file);
    await API.request('/posts', { method: 'POST', body: fd });
    showToast('Publié !');
    go('feed');
  } catch (err) {
    errEl.textContent = err.message;
  }
};

// ============ Profile view ============
window.go = async (view, params = {}) => {
  if (view === 'profile') {
    state.profileUsername = params.username;
    state.currentView = 'profile';
    document.querySelectorAll('.view').forEach(v => v.classList.add('hidden'));
    document.getElementById('view-profile').classList.remove('hidden');
    await renderProfile(params.username);
    return;
  }
  state.currentView = view;
  document.querySelectorAll('.view').forEach(v => v.classList.add('hidden'));
  document.getElementById('view-' + view)?.classList.remove('hidden');
  if (view === 'feed') renderFeed();
  if (view === 'create') renderCreate();
  if (view === 'verify') renderVerify();
  if (view === 'admin') renderAdmin();
  if (view === 'account') renderAccount();
  if (view === 'auth') renderAuth();
};

async function renderProfile(username) {
  const el = document.getElementById('view-profile');
  el.innerHTML = '<div class="card">Chargement...</div>';
  try {
    const data = await API.get(`/profile/${username}`);
    const u = data.user;
    const verified = u.is_verified ? '<span class="verified-badge">✓ Vérifié</span>' : '';
    const isOwn = state.user && state.user.username === u.username;
    const plan = data.plan;

    let subHtml = '';
    if (isOwn) {
      subHtml = `
        <div class="card">
          <h3>Mon offre d'abonnement</h3>
          <form onsubmit="saveSubscriptionPlan(event)">
            <input type="number" id="plan-price" step="0.01" min="0" placeholder="Prix mensuel (€)" value="${plan ? plan.price : ''}" required>
            <input type="text" id="plan-desc" placeholder="Description de l'offre" value="${plan ? escapeHtml(plan.description || '') : ''}">
            <button type="submit">Enregistrer l'offre</button>
          </form>
        </div>
      `;
    } else if (plan) {
      if (data.is_subscriber) {
        subHtml = `<div class="card"><div class="success">✓ Abonné actif à ${escapeHtml(u.username)}</div></div>`;
      } else {
        subHtml = `
          <div class="card">
            <h3>Abonnement mensuel</h3>
            <p><strong>${plan.price} €</strong> / mois</p>
            <p style="margin:8px 0;color:#65676b">${escapeHtml(plan.description || '')}</p>
            <button onclick="requestSubscription('${escapeHtml(u.username)}')">S'abonner</button>
          </div>
        `;
      }
    }

    el.innerHTML = `
      <div class="card">
        <div class="profile-header">
          <div class="profile-avatar">${escapeHtml(u.username[0].toUpperCase())}</div>
          <div class="profile-info">
            <h2>${escapeHtml(u.username)} ${verified}</h2>
            <div class="profile-bio">${escapeHtml(u.bio || 'Aucune bio')}</div>
            <div class="profile-stats">
              <div><strong>${data.followers}</strong>abonnés</div>
              <div><strong>${data.posts_count}</strong>publications</div>
            </div>
          </div>
        </div>
      </div>
      ${subHtml}
      <div id="profile-posts"></div>
    `;

    // Posts du profil
    const posts = await API.get(`/posts/user/${username}`);
    document.getElementById('profile-posts').innerHTML = posts.length
      ? posts.map(renderPostCard).join('')
      : '<div class="card">Aucune publication.</div>';
  } catch (e) {
    el.innerHTML = `<div class="card error">Erreur: ${escapeHtml(e.message)}</div>`;
  }
}

window.saveSubscriptionPlan = async (e) => {
  e.preventDefault();
  const price = parseFloat(document.getElementById('plan-price').value);
  const description = document.getElementById('plan-desc').value;
  try {
    await API.put('/subscription-plan', { price, description });
    showToast('Offre enregistrée');
    renderProfile(state.profileUsername);
  } catch (err) {
    showToast('Erreur: ' + err.message);
  }
};

window.requestSubscription = async (creatorUsername) => {
  try {
    const res = await API.post('/subscriptions/request', { creator_username: creatorUsername });
    showToast(`Référence: ${res.payment_ref}`);
    alert(`Référence de paiement: ${res.payment_ref}\n\nMontant: ${res.amount} €\n\nEffectuez le paiement Mobile Money vers le créateur et communiquez cette référence. Un administrateur confirmera sous peu.`);
  } catch (e) {
    showToast('Erreur: ' + e.message);
  }
};

// ============ Verify view ============
function renderVerify() {
  const el = document.getElementById('view-verify');
  if (!state.token) {
    el.innerHTML = '<div class="card">Connectez-vous.</div>';
    return;
  }
  if (state.user.is_verified) {
    el.innerHTML = '<div class="card"><div class="success">✓ Votre compte est déjà vérifié.</div></div>';
    return;
  }
  el.innerHTML = `
    <div class="card">
      <h3>Demande de vérification</h3>
      <p style="margin:8px 0;color:#65676b">
        Soumettez un justificatif (texte ou fichier) pour validation par un administrateur.
      </p>
      <form onsubmit="submitVerify(event)">
        <textarea id="verify-text" placeholder="Texte justificatif..."></textarea>
        <input type="file" id="verify-file" accept="image/jpeg,image/png,image/webp,application/pdf">
        <button type="submit">Soumettre</button>
        <div id="verify-error" class="error"></div>
      </form>
    </div>
  `;
  API.get('/verification/status').then(s => {
    if (s) {
      const el2 = document.getElementById('verify-error');
      if (el2) el2.textContent = `Statut de la dernière demande : ${s.status}`;
    }
  }).catch(() => {});
}

window.submitVerify = async (e) => {
  e.preventDefault();
  const text = document.getElementById('verify-text').value.trim();
  const file = document.g
