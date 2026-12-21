// Public reviews: anyone (players, parents, teachers) can leave a star rating and a short review.
// Reviews go public straight away. Text with links, emails, phone numbers or swear words is refused,
// and the owner can hide a review afterwards on #/reviews/admin.
window.MQ = window.MQ || {};

(function (MQ) {
  const { $, $$, esc, toast, sound } = MQ.ui;
  const ST = MQ.state;
  const ROLES = [['student', '🎒 Student'], ['parent', '👪 Parent'], ['teacher', '🏫 Teacher'], ['other', '🙂 Other']];
  const ROLE_NAME = { student: 'Student', parent: 'Parent', teacher: 'Teacher', other: 'FiQuo user' };
  // Same rule as review_text_ok() in supabase/schema.sql, so people find out before sending.
  const BLOCKED = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|net|org|in|io|co|xyz|ru|info|app)\b|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\+?[0-9][0-9 ()-]{8,}[0-9])/i;
  // Same list as review_words_ok() in supabase/schema.sql.
  const SWEARS = /\b(f+u+c+k\w*|motherf\w*|shit(s|ty|head\w*)?|bitch\w*|bastard\w*|assholes?|dickheads?|cunts?|sluts?|whores?|nigg(a|er)s?|fagg?ots?|retard(ed|s)?|chutiy\w*|madarchod\w*|bh?enchod\w*|behenchod\w*|bhosd\w*|gandu\w*)\b/i;
  const PAGE = 10;
  const STATUS = {
    pending: ['✅', 'Published', 'Thanks! Your review is live for everyone to see.'],
    approved: ['✅', 'Live', 'Thanks! Your review is live for everyone to see.'],
    rejected: ['🙈', 'Hidden by FiQuo', 'It may have included personal details or broken the review rules, so only you can see it.'],
    queued: ['📮', 'Saved', 'Reviews are opening soon. Yours will be sent automatically.']
  };

  function R() { return MQ.cloud.research(); }
  function stars(n) { return '<span class="rv-stars" aria-label="' + n + ' out of 5 stars">' + '★'.repeat(n) + '<i>' + '☆'.repeat(5 - n) + '</i></span>'; }
  function when(d) { try { return new Date(d).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }); } catch (e) { return ''; } }
  function who(rv) {
    const c = rv.country && MQ.COUNTRIES[rv.country];
    return esc(rv.name || 'A FiQuo ' + (ROLE_NAME[rv.role] || 'user').toLowerCase()) + ' · ' + (ROLE_NAME[rv.role] || 'FiQuo user') + (c ? ' · ' + c.flag : '');
  }
  const VERIFIED = '<span class="rv-verified" title="This reviewer also took a Money Check or a unit test on FiQuo, so they really used it.">✔ Verified learner</span>';
  function card(rv) {
    return '<article class="card review"><div class="rv-head">' + stars(rv.stars) + '<span class="muted small">' + when(rv.date) + '</span></div>' +
      '<p class="rv-body">' + esc(rv.body) + '</p><div class="rv-who">' + who(rv) + (rv.verified ? VERIFIED : '') + '</div>' +
      (rv.reply ? '<div class="rv-reply"><b>💸 Reply from FiQuo</b><p>' + esc(rv.reply) + '</p></div>' : '') + '</article>';
  }
  function summary(d) {
    if (!d || !d.count) return '<div class="card rv-summary empty"><div class="rv-big">☆☆☆☆☆</div><p>No reviews yet. Be the first to share what you think!</p></div>';
    return '<div class="card rv-summary"><div class="rv-avg"><b>' + d.avg + '</b>' + stars(Math.round(d.avg)) + '<span class="muted small">' + d.count + ' review' + (d.count === 1 ? '' : 's') + '</span></div>' +
      '<div class="rv-dist">' + [5, 4, 3, 2, 1].map(s => { const n = d.dist[s] || 0; return '<div class="rv-dist-row"><span>' + s + '★</span><div class="bar"><i style="width:' + (n / d.count * 100) + '%"></i></div><span class="muted small">' + n + '</span></div>'; }).join('') + '</div></div>';
  }

  // ---------- Endorsements: named people who agreed in writing to be quoted ----------
  function safeLink(u) { return /^https:\/\/[^\s<>"]+$/.test(u || '') ? u : ''; }
  function endorseCard(e) {
    const link = safeLink(e.link);
    return '<figure class="card endorse"><blockquote>' + esc(e.quote) + '</blockquote><figcaption><b>' + esc(e.name) + '</b><span>' + esc(e.title) + (e.org ? ', ' + esc(e.org) : '') + '</span>' +
      '<span class="en-meta"><span class="rv-verified" title="FiQuo has written permission from this person to share their words and name.">✔ Verified endorsement</span>' +
      (link ? '<a href="' + esc(link) + '" target="_blank" rel="noopener noreferrer">View profile ↗</a>' : '') + '</span></figcaption></figure>';
  }
  async function endorsements(el, section) {
    if (!el || !MQ.cloud.enabled()) return;
    try {
      const list = await MQ.cloud.rpc('public_endorsements', {});
      if (!list || !list.length || !el.isConnected) return;
      el.innerHTML = list.map(endorseCard).join('');
      if (section) section.hidden = false;
    } catch (e) {}
  }

  // A short strip of the latest reviews for the story page.
  async function teaser(el) {
    if (!el) return;
    if (!MQ.cloud.enabled()) { el.innerHTML = '<p>Read what players, parents and teachers think, or write your own review.</p><a class="btn primary" href="#/reviews">⭐ Reviews</a>'; return; }
    try {
      const d = await MQ.cloud.rpc('public_reviews', { p_limit: 3, p_offset: 0 });
      el.innerHTML = (d.count ? '<p><b>' + d.avg + ' ★</b> from ' + d.count + ' review' + (d.count === 1 ? '' : 's') + '</p>' + d.items.map(card).join('') : '<p>No reviews yet. Be the first!</p>') +
        '<a class="btn primary" href="#/reviews">' + (d.count ? 'Read all reviews' : 'Write a review') + '</a>';
    } catch (e) { el.innerHTML = '<a class="btn primary" href="#/reviews">⭐ Reviews</a>'; }
  }

  // Always-visible rating card on Home: tap a star to jump straight into writing a review.
  function homeWidget(el) {
    if (!el) return;
    const mine = R().myReview;
    el.innerHTML = '<div class="card rv-home"><div class="rv-home-top"><div><div class="kicker">⭐ Reviews' + (mine ? '' : ' · +10 XP') + '</div><h3>' + (mine ? 'Thanks for your review!' : 'How are you finding FiQuo?') + '</h3></div>' +
      (mine ? stars(mine.stars) : '<div class="rv-pick rv-pick-home">' + [1, 2, 3, 4, 5].map(n => '<a class="rv-star" href="#/reviews/write/' + n + '" aria-label="Rate ' + n + ' star' + (n > 1 ? 's' : '') + '">★</a>').join('') + '</div>') + '</div>' +
      '<div class="row gap rv-home-links">' + (mine ? '<a class="btn ghost sm" href="#/reviews/write/' + mine.stars + '">✏️ Edit my review</a>' : '<a class="btn primary sm" href="#/reviews/write/0">✍️ Write a review</a>') +
      '<a class="btn ghost sm" href="#/reviews" id="rv-home-read">Read reviews</a></div></div>';
    if (!MQ.cloud.enabled()) return;
    MQ.cloud.rpc('public_reviews', { p_limit: 1, p_offset: 0 }).then(d => {
      const a = $('#rv-home-read', el);
      if (a && d && d.count) a.textContent = 'Read reviews (' + d.avg + '★ · ' + d.count + ')';
    }).catch(() => {});
  }

  // ---------- Reviews page ----------
  MQ.app.route('reviews', (main, args) => {
    if (args[0] === 'admin') return admin(main);
    const preset = args[0] === 'write' ? Math.min(5, Math.max(0, +args[1] || 0)) : 0;
    const r = R();
    main.style.setProperty('--c', '#eab308');
    main.innerHTML = '<h1>⭐ Reviews</h1><p class="sub">What players, parents and teachers say about FiQuo.</p>' +
      '<section id="rv-en-sec" hidden><h2 class="section">🏅 Endorsements</h2><div id="rv-en"></div><h2 class="section">⭐ Reviews</h2></section>' +
      '<div id="rv-summary"><div class="card"><p class="muted">' + (MQ.cloud.enabled() ? 'Loading reviews…' : 'Reviews are opening soon.') + '</p></div></div>' +
      '<div id="rv-mine"></div><div id="rv-list"></div><div id="rv-more"></div>';
    renderMine(main, !!(preset && r.myReview), preset);
    if (args[0] === 'write') setTimeout(() => { const f = $('#rv-mine .rv-form', main); if (f) { f.scrollIntoView({ block: 'start', behavior: 'smooth' }); const t = $('#rv-body', f); if (t) t.focus({ preventScroll: true }); } }, 60);
    if (!MQ.cloud.enabled()) { $('#rv-summary').innerHTML = summary(null); return; }
    endorsements($('#rv-en', main), $('#rv-en-sec', main));
    let offset = 0;
    const load = async () => {
      try {
        const d = await MQ.cloud.rpc('public_reviews', { p_limit: PAGE, p_offset: offset });
        if (!$('#rv-list')) return; // the person already left this page
        if (!offset) $('#rv-summary').innerHTML = summary(d);
        $('#rv-list').insertAdjacentHTML('beforeend', d.items.map(card).join(''));
        offset += d.items.length;
        $('#rv-more').innerHTML = offset < d.count ? '<button class="btn ghost block" id="rv-load">Show more reviews</button>' : '';
        if ($('#rv-load')) $('#rv-load').onclick = load;
      } catch (e) { if (!offset && $('#rv-summary')) $('#rv-summary').innerHTML = '<div class="card"><p class="muted">Could not load reviews right now.</p></div>'; }
    };
    load();
    // Refresh the status of this device's own review (approved, rejected, owner reply).
    // A review that was waiting in the queue has been sent once it is no longer there.
    if (r.myReview && !r.queue.some(x => x.rpc === 'submit_review')) {
      MQ.cloud.rpc('my_review', { p_anon: r.anonId }).then(mine => {
        if (mine) Object.assign(r.myReview, { status: mine.status, reply: mine.reply, verified: !!mine.verified });
        else delete r.myReview; // removed on the server
        ST.save();
        if ($('#rv-mine') && !$('#rv-mine .rv-form')) renderMine(main);
      }).catch(() => {});
    }
  });

  function renderMine(main, editing, preset) {
    const r = R(), el = $('#rv-mine', main), mine = r.myReview;
    if (mine && !editing) {
      const st = STATUS[mine.status] || STATUS.pending;
      el.innerHTML = '<div class="card rv-mine"><div class="kicker">Your review</div><div class="rv-head">' + stars(mine.stars) + '<span class="rv-status ' + mine.status + '">' + st[0] + ' ' + st[1] + '</span></div>' +
        '<p class="rv-body">' + esc(mine.body) + '</p>' + (mine.verified ? '<div class="rv-who">' + VERIFIED + '</div>' : '') + '<p class="hint">' + st[2] + '</p>' +
        (!mine.verified && mine.status !== 'queued' && ST.get().profile ? '<p class="hint">Want a <b>✔ Verified learner</b> badge? <a class="link" href="#/check">Take the Money Check</a> with "Share my anonymous results" ticked. It shows people you really used FiQuo.</p>' : '') +
        (mine.reply ? '<div class="rv-reply"><b>💸 Reply from FiQuo</b><p>' + esc(mine.reply) + '</p></div>' : '') +
        '<div class="row gap"><button class="btn ghost sm" id="rv-edit">✏️ Edit</button><button class="btn ghost sm" id="rv-del">🗑️ Delete</button></div></div>';
      $('#rv-edit', main).onclick = () => renderMine(main, true);
      $('#rv-del', main).onclick = () => del(main);
      return;
    }
    const v = mine || {};
    let starsPick = preset || v.stars || 0, role = v.role || (ST.get().profile ? 'student' : 'parent');
    el.innerHTML = '<div class="card rv-form"><h2>' + (mine ? 'Edit your review' : 'Write a review') + '</h2>' +
      '<div class="label">Your rating</div><div class="rv-pick" role="radiogroup" aria-label="Rating">' + [1, 2, 3, 4, 5].map(n => '<button class="rv-star" data-s="' + n + '" role="radio" aria-label="' + n + ' star' + (n > 1 ? 's' : '') + '">★</button>').join('') + '<span class="muted small" id="rv-pick-label"></span></div>' +
      '<div class="label">I am a...</div><div class="chips" id="rv-role">' + ROLES.map(x => '<button class="chip ' + (x[0] === role ? 'on' : '') + '" data-r="' + x[0] + '">' + x[1] + '</button>').join('') + '</div>' +
      '<label class="label" for="rv-name">Name to show (optional)</label><input class="input" id="rv-name" maxlength="24" placeholder="First name or nickname only" value="' + esc(v.name || '') + '">' +
      '<label class="label" for="rv-body">Your review</label><textarea class="input" id="rv-body" rows="4" maxlength="600" placeholder="What did you like? What could be better?">' + esc(v.body || '') + '</textarea>' +
      '<p class="hint" id="rv-count"></p>' +
      '<p class="hint">Reviews are public straight away. Please be kind, and don\'t include your full name, school, phone number, email or links. ' + (ST.get().profile ? 'Under 13? Ask a parent before posting.' : '') + '</p>' +
      '<div class="row gap">' + (mine ? '<button class="btn ghost" id="rv-cancel">Cancel</button>' : '') + '<button class="btn primary" id="rv-send">' + (mine ? 'Save changes' : 'Post review') + '</button></div></div>';
    const labels = ['', 'Poor', 'Could be better', 'Good', 'Great', 'Amazing!'];
    const paint = () => { $$('.rv-star', el).forEach(b => { const on = +b.dataset.s <= starsPick; b.classList.toggle('on', on); b.setAttribute('aria-checked', +b.dataset.s === starsPick); }); $('#rv-pick-label', el).textContent = labels[starsPick]; };
    const count = () => { const n = $('#rv-body', el).value.trim().length; $('#rv-count', el).textContent = n + ' / 600 characters' + (n < 10 ? ' (at least 10)' : ''); };
    paint(); count();
    $$('.rv-star', el).forEach(b => b.onclick = () => { starsPick = +b.dataset.s; sound('tap'); paint(); });
    $$('#rv-role .chip', el).forEach(b => b.onclick = () => { role = b.dataset.r; $$('#rv-role .chip', el).forEach(x => x.classList.toggle('on', x === b)); });
    $('#rv-body', el).oninput = count;
    if ($('#rv-cancel', el)) $('#rv-cancel', el).onclick = () => renderMine(main);
    $('#rv-send', el).onclick = () => send(main, { stars: starsPick, role, name: $('#rv-name', el).value.trim(), body: $('#rv-body', el).value.trim() });
  }

  async function send(main, v) {
    if (!v.stars) { toast('Tap the stars to pick a rating ⭐', 'bad'); return; }
    if (v.body.length < 10) { toast('Write at least 10 characters', 'bad'); return; }
    if (BLOCKED.test(v.body) || BLOCKED.test(v.name)) { toast('Please remove links, email addresses and phone numbers', 'bad'); return; }
    if (SWEARS.test(v.body) || SWEARS.test(v.name)) { toast('Please keep it friendly: no swear words', 'bad'); return; }
    const r = R(), S = ST.get();
    const params = { p_anon: r.anonId, p_stars: v.stars, p_body: v.body, p_name: v.name, p_role: v.role, p_country: (S.settings.country || 'GL').slice(0, 2) };
    const btn = $('#rv-send', main);
    btn.disabled = true;
    let status = 'queued';
    if (MQ.cloud.enabled()) {
      try { status = await MQ.cloud.rpc('submit_review', params); }
      catch (e) {
        if (e.permanent) { toast(e.message, 'bad'); btn.disabled = false; return; }
        MQ.cloud.queueRpc('submit_review', params); // offline: send later
      }
    } else MQ.cloud.queueRpc('submit_review', params);
    r.myReview = Object.assign({ date: new Date().toISOString(), status, reply: null }, v);
    ST.save();
    sound('level');
    toast(status === 'queued' ? '📮 Review saved. It will be sent automatically.' : (status === 'rejected' ? 'Saved. This review stays hidden.' : '⭐ Thanks! Your review is live.'), 'good');
    if (!r.reviewXp && S.profile) { r.reviewXp = true; ST.save(); ST.addXP(10, 'Review'); MQ.app.renderHeader(); }
    renderMine(main);
  }

  function del(main) {
    MQ.ui.modal('<h2>Delete your review?</h2><p>It will be removed from FiQuo for good.</p><div class="row gap"><button class="btn ghost" data-close>Cancel</button><button class="btn danger" id="yes">Delete</button></div>');
    $('#yes').onclick = async () => {
      const r = R();
      if (MQ.cloud.enabled() && r.myReview.status !== 'queued') {
        try { await MQ.cloud.rpc('delete_review', { p_anon: r.anonId }); }
        catch (e) { toast('Could not reach the server. Try again when online.', 'bad'); return; }
      }
      r.queue = r.queue.filter(x => x.rpc !== 'submit_review');
      delete r.myReview;
      ST.save();
      MQ.ui.closeModal();
      toast('Review deleted');
      renderMine(main);
    };
  }

  // ---------- Owner moderation (#/reviews/admin) ----------
  function admin(main) {
    const S = ST.get();
    S.owner = S.owner || {};
    main.style.setProperty('--c', '#eab308');
    if (!MQ.cloud.enabled()) { main.innerHTML = '<h1>Manage reviews</h1><div class="card"><p>Connect the Supabase backend first (see docs/BACKEND.md).</p></div>'; return; }
    if (!S.owner.key) {
      main.innerHTML = '<h1>Manage reviews</h1><div class="card"><p>Enter the owner key you created with <span class="mono">select create_owner_key();</span> in Supabase. It stays on this device only.</p>' +
        '<div class="code-row"><input class="input mono" id="ok-key" placeholder="Owner key" autocomplete="off"><button class="btn primary" id="ok-go">Open</button></div></div>';
      $('#ok-go').onclick = async () => {
        const key = $('#ok-key').value.trim();
        try { await MQ.cloud.rpc('owner_reviews', { p_key: key, p_status: 'approved' }); S.owner.key = key; ST.save(); admin(main); }
        catch (e) { toast(e.message, 'bad'); }
      };
      return;
    }
    let tab = 'approved';
    const draw = async () => {
      main.innerHTML = '<h1>Manage reviews</h1><p class="sub">Reviews go live straight away. Hide anything with personal details, rude language or spam, and reply if you like.</p><div class="chips" id="ok-tabs"></div><div id="ok-list"><p class="muted">Loading…</p></div>' +
        '<button class="btn ghost block sm" id="ok-out">Forget the owner key on this device</button>';
      $('#ok-out').onclick = () => { delete S.owner.key; ST.save(); admin(main); };
      let d, en;
      try { [d, en] = await Promise.all([MQ.cloud.rpc('owner_reviews', { p_key: S.owner.key, p_status: tab === 'endorse' ? 'approved' : tab }), MQ.cloud.rpc('owner_endorsements', { p_key: S.owner.key }).catch(() => null)]); }
      catch (e) { $('#ok-list').innerHTML = '<p class="muted">' + esc(e.message) + '</p>'; return; }
      d.counts.endorse = en ? en.length : 0;
      $('#ok-tabs').innerHTML = [['approved', '✅ Live'], ['rejected', '🙈 Hidden'], ['pending', '⏳ Older, not live'], ['endorse', '🏅 Endorsements']].filter(t => t[0] !== 'pending' || d.counts.pending || tab === 'pending').filter(t => t[0] !== 'endorse' || en).map(t => '<button class="chip ' + (t[0] === tab ? 'on' : '') + '" data-t="' + t[0] + '">' + t[1] + ' (' + d.counts[t[0]] + ')</button>').join('');
      $$('#ok-tabs .chip').forEach(b => b.onclick = () => { tab = b.dataset.t; draw(); });
      if (tab === 'endorse') return endorseAdmin($('#ok-list'), en || [], S.owner.key, draw);
      $('#ok-list').innerHTML = d.items.length ? d.items.map(rv => '<article class="card review" data-id="' + rv.id + '"><div class="rv-head">' + stars(rv.stars) + '<span class="muted small">' + when(rv.updated) + '</span></div>' +
        '<p class="rv-body">' + esc(rv.body) + '</p><div class="rv-who">' + who(rv) + (rv.verified ? VERIFIED : '') + '</div>' +
        '<textarea class="input" rows="2" maxlength="400" placeholder="Optional public reply from FiQuo">' + esc(rv.reply || '') + '</textarea>' +
        '<div class="row gap">' + (rv.status !== 'approved' ? '<button class="btn primary sm" data-s="approved">✅ Show again</button>' : '') + (rv.status !== 'rejected' ? '<button class="btn danger sm" data-s="rejected">🙈 Hide</button>' : '') + '<button class="btn ghost sm" data-s="' + rv.status + '">💬 Save reply</button></div></article>').join('')
        : '<div class="card"><p class="muted">Nothing here.</p></div>';
      $$('#ok-list [data-s]').forEach(b => b.onclick = async () => {
        const art = b.closest('[data-id]');
        try {
          await MQ.cloud.rpc('moderate_review', { p_key: S.owner.key, p_id: +art.dataset.id, p_status: b.dataset.s, p_reply: $('textarea', art).value });
          toast(b.dataset.s === 'approved' ? 'Review is live' : b.dataset.s === 'rejected' ? 'Review hidden' : 'Reply saved', 'good');
          draw();
        } catch (e) { toast(e.message, 'bad'); }
      });
    };
    draw();
  }

  // Owner: add, edit and remove endorsements.
  function endorseAdmin(el, list, key, redraw) {
    const form = (e) => '<div class="card rv-form en-form" data-id="' + (e.id || '') + '"><h2>' + (e.id ? 'Edit endorsement' : 'Add an endorsement') + '</h2>' +
      (e.id ? '' : '<p class="hint">Only add people who agreed <b>in writing</b> (email, letter or message) to have their name and words shown publicly. Keep that message: it is your proof.</p>') +
      '<label class="label">Full name</label><input class="input" data-f="name" maxlength="80" placeholder="e.g. Ms Anita Rao" value="' + esc(e.name || '') + '">' +
      '<label class="label">Title</label><input class="input" data-f="title" maxlength="100" placeholder="e.g. Economics teacher" value="' + esc(e.title || '') + '">' +
      '<label class="label">Organisation (optional)</label><input class="input" data-f="org" maxlength="100" placeholder="e.g. Delhi Public School" value="' + esc(e.org || '') + '">' +
      '<label class="label">Their words</label><textarea class="input" data-f="quote" rows="4" maxlength="800" placeholder="Paste exactly what they wrote">' + esc(e.quote || '') + '</textarea>' +
      '<label class="label">Public link (optional)</label><input class="input" data-f="link" maxlength="300" placeholder="https://www.linkedin.com/in/... or their school or company page" value="' + esc(e.link || '') + '">' +
      '<label class="label">How they gave permission (private, never shown)</label><input class="input" data-f="consent" maxlength="300" placeholder="e.g. Email to me, 3 Dec 2026" value="' + esc(e.consent || '') + '">' +
      '<label class="label">Order (higher shows first)</label><input class="input" data-f="sort" type="number" min="-99" max="99" value="' + (e.sort || 0) + '">' +
      '<div class="row gap">' + (e.id ? '<button class="btn ghost" data-act="cancel">Cancel</button>' : '') + '<button class="btn primary" data-act="save">' + (e.id ? 'Save changes' : 'Add endorsement') + '</button></div></div>';
    const paint = (editId) => {
      el.innerHTML = list.map(e => e.id === editId ? form(e) : '<div data-id="' + e.id + '">' + endorseCard(e) + '<p class="hint">🔒 Permission: ' + esc(e.consent) + '</p><div class="row gap"><button class="btn ghost sm" data-act="edit">✏️ Edit</button><button class="btn danger sm" data-act="remove">🗑️ Remove</button></div></div>').join('') +
        (editId ? '' : form({}));
      $$('[data-act]', el).forEach(b => b.onclick = async () => {
        const box = b.closest('[data-id]'), id = +box.dataset.id || null, act = b.dataset.act;
        if (act === 'edit') return paint(id);
        if (act === 'cancel') return paint();
        if (act === 'remove') {
          if (!confirm('Remove this endorsement from FiQuo?')) return;
          try { await MQ.cloud.rpc('delete_endorsement', { p_key: key, p_id: id }); toast('Endorsement removed'); redraw(); } catch (e) { toast(e.message, 'bad'); }
          return;
        }
        const v = {}; $$('[data-f]', box).forEach(i => v[i.dataset.f] = i.value.trim());
        if (v.name.length < 2 || v.title.length < 2) return toast('Add their full name and title', 'bad');
        if (v.quote.length < 10) return toast('Add what they said (at least 10 characters)', 'bad');
        if (v.link && !safeLink(v.link)) return toast('The link must start with https://', 'bad');
        if (v.consent.length < 3) return toast('Write down how they gave permission', 'bad');
        try {
          await MQ.cloud.rpc('save_endorsement', { p_key: key, p_id: id, p_name: v.name, p_title: v.title, p_org: v.org, p_quote: v.quote, p_link: v.link, p_consent: v.consent, p_sort: Math.max(-99, Math.min(99, parseInt(v.sort, 10) || 0)) });
          toast(id ? 'Endorsement saved' : 'Endorsement added. It is live now.', 'good'); redraw();
        } catch (e) { toast(e.message, 'bad'); }
      });
    };
    paint();
  }

  MQ.reviews = { homeWidget, teaser, endorsements };
})(window.MQ);
