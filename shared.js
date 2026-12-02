/* SSC Practice: the shared engine. Both Calculation and Equations are built on this, so the home screen,
   timed session, pause, summary, leaderboard, backup and "add from photo, PDF or text" behave identically.
   Each page supplies an adapter: its topics, how to build and show a question, and how to edit its questions. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } };
  const pad = n => String(n).padStart(2, '0');
  const fmtT = ms => { const t = Math.floor(Math.max(0, ms) / 100); return `${Math.floor(t / 600)}:${pad(Math.floor(t / 10) % 60)}.${t % 10}`; };
  const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const fmtFinish = at => { const d = new Date(at); return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) + ', ' + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); };
  /* Two providers. Claude keeps the original storage names so an already-saved key still works. */
  const KEY_PROV = 'ssc-api-provider';
  const PROV = {
    claude: { name: 'Claude', keyName: 'ssc-api-key', modelName: 'ssc-api-model', model: 'claude-sonnet-5-5', ph: 'sk-ant-…', host: 'Anthropic' },
    gemini: { name: 'Gemini', keyName: 'ssc-api-key-gemini', modelName: 'ssc-api-model-gemini', model: 'gemini-3.7-flash', ph: 'AIza…', host: 'Google' }
  };
  const provId = () => (load(KEY_PROV, '') === 'gemini' ? 'gemini' : 'claude');
  const prov = () => PROV[provId()];

  /* ---- keep it feeling like an app: no pinch or double-tap zoom; browser zoom by keyboard still works ---- */
  ['gesturestart', 'gesturechange', 'gestureend'].forEach(ev => document.addEventListener(ev, e => e.preventDefault()));
  document.addEventListener('touchmove', e => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });
  window.addEventListener('wheel', e => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });

  /* ---- reading files for import ---- */
  const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/';
  function loadScript(src) { return new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = () => no(new Error('load')); document.head.appendChild(s); }); }
  async function pdfLib() {
    if (window.pdfjsLib) return window.pdfjsLib;
    await loadScript(PDFJS + 'pdf.min.js');
    await loadScript(PDFJS + 'pdf.worker.min.js');
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js';
    return window.pdfjsLib;
  }
  const blobToB64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = no; r.readAsDataURL(blob); });
  async function imageB64(blob) {            // shrink big photos so the request stays small
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = url; });
      const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
      const cv = document.createElement('canvas'); cv.width = Math.round(img.naturalWidth * k); cv.height = Math.round(img.naturalHeight * k);
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      return await blobToB64(await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.85)));
    } finally { URL.revokeObjectURL(url); }
  }
  async function pdfParts(file, signal, say) {
    const lib = await pdfLib();
    const doc = await lib.getDocument({ data: await file.arrayBuffer() }).promise;
    const out = [], n = Math.min(doc.numPages, 40);
    for (let p = 1; p <= n; p++) {
      if (signal.aborted) throw { code: 'cancelled' };
      say(`Reading ${file.name}, page ${p} of ${n}…`);
      const page = await doc.getPage(p);
      const tc = await page.getTextContent(); const text = tc.items.map(x => x.str).join(' ').trim();
      if (text.length > 150) { out.push({ text: `[${file.name}, page ${p}]\n${text}` }); continue; }
      const vp = page.getViewport({ scale: 1 }), scale = Math.min(2, 1600 / Math.max(vp.width, vp.height));
      const v2 = page.getViewport({ scale }), cv = document.createElement('canvas');
      cv.width = Math.round(v2.width); cv.height = Math.round(v2.height);
      await page.render({ canvasContext: cv.getContext('2d'), viewport: v2 }).promise;
      out.push({ img: await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.85)) });
    }
    if (doc.numPages > n) out.push({ more: doc.numPages - n });
    return out;
  }
  async function askAI(content, signal) {
    const P = prov(), key = (load(P.keyName, '') || '').trim(), model = (load(P.modelName, '') || P.model).trim();
    if (!key) throw { code: 'no_key' };
    let r;
    try {
      if (provId() === 'gemini') {
        const parts = content.map(c => c.type === 'image'
          ? { inline_data: { mime_type: c.source.media_type, data: c.source.data } }
          : { text: c.text });
        r = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
          method: 'POST', signal,
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({ contents: [{ parts }] })
        });
      } else {
        r = await fetch('https://api.anthropic.com/v1/messages', {
          method: 'POST', signal,
          headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
          body: JSON.stringify({ model, max_tokens: 8192, messages: [{ role: 'user', content }] })
        });
      }
    } catch (e) { if (signal && signal.aborted) throw { code: 'cancelled' }; throw { code: 'network' }; }
    if (!r.ok) {
      let msg = ''; try { const j = await r.json(); msg = (j.error && j.error.message) || ''; } catch (e) { /* ignore */ }
      const bad = r.status === 401 || (provId() === 'gemini' && r.status === 400 && /api key/i.test(msg));
      throw { code: bad ? 'bad_key' : r.status === 403 ? 'forbidden' : r.status === 404 ? 'bad_model' : r.status === 429 ? 'rate' : r.status === 413 ? 'too_large' : 'http', status: r.status, detail: msg };
    }
    const j = await r.json();
    const text = provId() === 'gemini'
      ? ((j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts) || []).map(p => p.text || '').join('')
      : (j.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
    const a = text.indexOf('['), b = text.lastIndexOf(']');
    if (a < 0 || b <= a) throw { code: 'bad_reply' };
    try { return JSON.parse(text.slice(a, b + 1)); } catch (e) { throw { code: 'bad_reply' }; }
  }

  /* ---- the app ---- */
  function create(A) {
    const T = A.topics;
    const topicName = id => (T.find(t => t.id === id) || { name: id }).name;
    const root = $('app');
    root.innerHTML = `
  <header>
    <a class="backlink" id="homeLink" href="index.html">← All practice</a>
    <h1>${esc(A.title)}</h1>
    <p class="muted">${esc(A.tagline)}</p>
  </header>

  <section id="home" class="stack">
    <div class="card">
      <h2>Topics in this session</h2>
      <div class="cats" id="cats"></div>
      <div class="total-line"><span>Questions</span><span id="totalQ">0</span></div>
      <button class="btn primary" id="startBtn" type="button">Start session</button>
      <p class="note">Every question is asked once, in random order. The clock starts when you press Start and stops after the last correct answer. A question you reveal${A.repeatOnWrong ? ' or get wrong' : ''} comes back later until you answer it cleanly. ${esc(A.rulesExtra || '')}</p>
    </div>

    <div class="card" id="lbCard">
      <h2>Leaderboard</h2>
      <div class="seg" role="group" aria-label="Rank by">
        <button type="button" id="lbTotal" aria-pressed="true">Fastest total</button>
        <button type="button" id="lbAvg" aria-pressed="false">Fastest per question</button>
      </div>
      <label class="chk"><input type="checkbox" id="lbFull"> Sessions with all topics only</label>
      <div class="scroll"><table class="hist" id="lb"></table></div>
      <p class="note" id="lbEmpty">Finish a session to get on the board. Only completed sessions are ranked.</p>
      <p class="note">Total time is only a fair comparison between sessions with the same topics. Per-question time works across any mix. A star marks a session with only some topics.</p>
      <h2 style="margin-top:20px">Recent sessions</h2>
      <div class="scroll"><table class="hist" id="hist"></table></div>
      <p class="note">Saved in this browser only. A different device or browser starts with an empty board.</p>
    </div>

    <div class="card" id="impCard">
      <h2>Add questions from a photo, PDF or text</h2>
      <details class="keybox" id="keyBox">
        <summary id="keySum">API key</summary>
        <div class="form">
          <label for="apiProv">Provider</label>
          <select id="apiProv"><option value="claude">Claude (Anthropic)</option><option value="gemini">Gemini (Google)</option></select>
          <label for="apiKey">API key</label>
          <input id="apiKey" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="sk-ant-…">
          <label for="apiModel">Model</label>
          <input id="apiModel" type="text" autocomplete="off" autocapitalize="off" spellcheck="false">
          <div class="row"><button class="btn small" id="keySave" type="button">Save</button><button class="btn small" id="keyClear" type="button">Remove key</button><span class="msg grow" id="keyMsg" role="status"></span></div>
          <p class="note" style="margin:0"><span id="keyNote"></span> Anyone who can use this browser can read the key, so do not save it on a shared computer. The key is shared by Calculation and Equations.</p>
        </div>
      </details>
      <div class="drop" id="drop">
        <p>Drop photos or PDFs of your notes here, or</p>
        <div class="row" style="justify-content:center;margin-top:8px">
          <label class="btn small" for="impFiles" style="display:inline-flex;align-items:center">Choose files</label>
          <input id="impFiles" type="file" accept="image/*,application/pdf" multiple class="hidden">
        </div>
        <div class="files" id="impList"></div>
      </div>
      <div class="form" style="margin-top:12px">
        <label for="impText">Or paste ${esc(A.import.pasteWhat)} as text</label>
        <textarea id="impText" placeholder="${esc(A.import.placeholder)}"></textarea>
        <label for="impTopic">Put the new questions in</label>
        <select id="impTopic"></select>
      </div>
      <div class="row" style="margin-top:12px">
        <button class="btn" id="impGo" type="button">Make questions</button>
        <button class="btn small hidden" id="impStop" type="button">Stop</button>
        <span class="msg grow" id="impMsg" role="status"></span>
      </div>
      <p class="note">${esc(A.import.noteWhat)} You check each question before it is added.</p>
      <div id="impDrafts" class="hidden" style="margin-top:14px">
        <h2>Check before adding</h2>
        <div class="qlist" id="draftList"></div>
        <div class="row" style="margin-top:10px"><button class="btn" id="draftAdd" type="button">Add selected</button><button class="btn small" id="draftClear" type="button">Discard all</button><span class="msg grow" id="draftMsg" role="status"></span></div>
      </div>
    </div>

    <div class="card">
      <h2>Backup</h2>
      <p class="muted" style="font-size:14px">Your edits, added questions and sessions live in this browser. Copy a backup now and then, and paste it here to restore.</p>
      <div class="row" style="margin-top:10px"><button class="btn small" id="bkCopy" type="button">Copy backup</button><button class="btn small" id="bkShow" type="button">Restore from a backup</button><span class="msg grow" id="bkMsg" role="status"></span></div>
      <div class="form hidden" id="bkForm" style="margin-top:10px">
        <label for="bkText">Paste a backup</label>
        <textarea id="bkText"></textarea>
        <div class="row"><button class="btn small" id="bkRestore" type="button">Restore</button></div>
      </div>
    </div>
  </section>

  <section id="rev" class="stack hidden">
    <div class="revhead"><button class="btn small" id="revBack" type="button">Back</button><h1 id="revTitle" class="grow"></h1><button class="btn small" id="editBtn" type="button">Edit</button></div>
    <div class="card" id="revBody"></div>
  </section>

  <section id="run" class="stack hidden">
    <div class="bar">
      <div class="clock" id="clock">0:00.0</div>
      <div class="meta"><div id="count">0 / 0</div><div id="miss">0 wrong tries</div></div>
    </div>
    <div class="progress" aria-hidden="true"><div id="bar"></div></div>
    <div class="card qcard" id="qcard">
      <span class="chip" id="chip"></span>
      <div id="qbody" class="stack" style="gap:14px"></div>
      <div class="feedback" id="fb" role="status"></div>
      <div class="qnote hidden m" id="qnote"></div>
      <div class="row">
        <button class="btn small" id="pauseBtn" type="button">Pause</button>
        <button class="btn small" id="skipBtn" type="button">Skip</button>
        <button class="btn small" id="showBtn" type="button">Show answer</button>
        <button class="btn small hidden" id="nextBtn" type="button">Next</button>
        <span class="grow"></span>
        <button class="btn small endbtn" id="endBtn" type="button">End session</button>
      </div>
      ${A.keysNote ? `<p class="note" style="margin:0">${esc(A.keysNote)}</p>` : ''}
    </div>
    <div class="card qcard hidden" id="pauseCard">
      <h2 style="margin:0">Paused</h2>
      <p class="muted">The clock is stopped and the question is hidden. Your progress is kept.</p>
      <button class="btn primary" id="resumeBtn" type="button">Resume</button>
      <button class="btn small endbtn" id="endBtn2" type="button">End session</button>
    </div>
  </section>

  <section id="sum" class="stack hidden">
    <div class="card">
      <h2 id="sumTitle">Session complete</h2>
      <div class="tiles">
        <div class="tile main"><div class="v" id="sTime">0:00.0</div><div class="lab">total time</div></div>
        <div class="tile"><div class="v" id="sQ">0</div><div class="lab" id="sQl">questions answered</div></div>
        <div class="tile"><div class="v" id="sAvg">0</div><div class="lab">avg seconds each</div></div>
        <div class="tile"><div class="v" id="sClean">0%</div><div class="lab">clean answers</div></div>
      </div>
      <p class="note">Clean means no wrong tries, no skip and no peeking at the answer.</p>
    </div>
    <div class="card"><h2>By topic</h2><div class="scroll"><table class="hist" id="byCat"></table></div></div>
    <div class="card"><h2>Slowest 10</h2><ul class="list" id="slow"></ul></div>
    <div class="card" id="missCard"><h2>Missed, skipped or revealed</h2><ul class="list" id="missList"></ul></div>
    <button class="btn primary" id="againBtn" type="button">Back to start</button>
  </section>`;

    const SCREENS = ['home', 'rev', 'run', 'sum'];
    let S = null, endArmed = null, lbMode = 'total', REV = null, EDIT = false;
    let FILES = [], DRAFTS = [], CTL = null;

    function show(id) {
      for (const s of SCREENS) $(s).classList.toggle('hidden', s !== id);
      $('homeLink').classList.toggle('hidden', id === 'run');
      window.scrollTo(0, 0);
    }
    const counts = () => A.counts();
    const chosen = () => T.map(t => t.id).filter(id => !A.cfg.off.includes(id));

    /* ---- home ---- */
    function renderHome() {
      const c = counts();
      $('cats').innerHTML = T.map(t => {
        const note = A.topicNote ? A.topicNote(t.id) : '';
        const off = !c[t.id] || A.cfg.off.includes(t.id);
        return `<div class="cat">
          <label class="catpick"><input type="checkbox" data-cat="${t.id}" ${off ? '' : 'checked'} ${c[t.id] ? '' : 'disabled'}>
            <div><b>${esc(t.name)}</b><span>${c[t.id]} questions${note ? ' · ' + esc(note) : ''}</span></div></label>
          <button type="button" class="btn link" data-rev="${t.id}">View answers</button>
        </div>`;
      }).join('');
      const n = chosen().reduce((s, id) => s + (c[id] || 0), 0);
      $('totalQ').textContent = n;
      $('startBtn').disabled = n === 0;
      renderHist();
      renderImportTopics();
    }
    const histKey = () => A.keys.hist;
    function renderHist() {
      const h = load(histKey(), []);
      $('lbTotal').setAttribute('aria-pressed', String(lbMode === 'total'));
      $('lbAvg').setAttribute('aria-pressed', String(lbMode === 'avg'));
      const avg = r => r.ms / r.n;
      let ranked = h.filter(r => !r.partial && r.n > 0);
      if ($('lbFull').checked) ranked = ranked.filter(r => r.full);
      ranked.sort((a, b) => lbMode === 'total' ? a.ms - b.ms : avg(a) - avg(b));
      ranked = ranked.slice(0, 10);
      $('lbEmpty').classList.toggle('hidden', ranked.length > 0);
      $('lb').innerHTML = ranked.length ? '<tr><th class="num">#</th><th>Finished</th><th class="num">Qs</th><th class="num">Time</th><th class="num">Per Q</th><th class="num">Clean</th></tr>' +
        ranked.map((r, i) => `<tr class="${i === 0 ? 'best' : ''}"><td class="num">${i + 1}</td><td>${fmtFinish(r.at)}${r.full ? '' : ' *'}</td><td class="num">${r.n}</td><td class="num">${fmtT(r.ms)}</td><td class="num">${(avg(r) / 1000).toFixed(1)}s</td><td class="num">${r.clean}%</td></tr>`).join('') : '';
      $('hist').innerHTML = h.length ? '<tr><th>Finished</th><th class="num">Qs</th><th class="num">Time</th><th class="num">Clean</th></tr>' +
        h.slice(0, 8).map(r => `<tr><td>${fmtFinish(r.at)}${r.partial ? ' <span class="muted">(ended early)</span>' : ''}</td><td class="num">${r.n}</td><td class="num">${fmtT(r.ms)}</td><td class="num">${r.clean}%</td></tr>`).join('') : '<tr><td class="muted">No sessions yet</td></tr>';
    }

    /* ---- session ---- */
    function start() {
      const sel = chosen();
      const items = shuffle(A.build(sel));
      S = { sel, queue: items, total: items.length, done: [], completions: 0, repeats: 0, curShown: false, curWrong: false, tries: 0, t0: performance.now(), qStart: 0, cur: null, locked: false, paused: false };
      show('run');
      $('qcard').classList.remove('hidden'); $('pauseCard').classList.add('hidden');
      $('clock').classList.remove('paused'); $('clock').textContent = '0:00.0'; $('miss').textContent = '0 wrong tries';
      S.tick = setInterval(() => { if (S && !S.paused) $('clock').textContent = fmtT(performance.now() - S.t0); }, 100);
      next();
    }
    function next() {
      if (!S) return;
      if (!S.queue.length) return finish(false);
      const it = S.queue.shift();
      S.cur = it; S.locked = false; S.curShown = false; S.curWrong = false;
      $('chip').textContent = topicName(it.cat) + (A.chipExtra ? A.chipExtra(it) : '') + (it.repeats ? ' · asked again' : '');
      $('chip').classList.toggle('again', !!it.repeats);
      $('fb').textContent = it.repeats ? 'Asked again because you needed the answer last time.' : ''; $('fb').className = 'feedback' + (it.repeats ? ' info' : '');
      $('qnote').classList.add('hidden'); $('nextBtn').classList.add('hidden');
      $('skipBtn').disabled = S.queue.length === 0; $('showBtn').disabled = false;
      $('count').textContent = `${S.completions + 1} / ${S.total}`;
      $('bar').style.width = (S.completions / S.total * 100) + '%';
      A.present(it, ctx, $('qbody'));
      S.qStart = performance.now();
    }
    const ctx = {
      active: () => !!S && !S.paused && !S.locked && !!S.cur,
      feedback: (t, cls) => { $('fb').textContent = t; $('fb').className = 'feedback' + (cls ? ' ' + cls : ''); },
      wrong(msg) {
        if (!ctx.active()) return;
        S.cur.mistakes = (S.cur.mistakes || 0) + 1; S.tries++; S.curWrong = true;
        $('miss').textContent = `${S.tries} wrong ${S.tries === 1 ? 'try' : 'tries'}`;
        ctx.feedback(msg || 'Not quite. Try again.', 'bad');
      },
      correct(opts) {
        if (!ctx.active()) return;
        opts = opts || {};
        S.locked = true;
        const it = S.cur;
        it.time = (it.time || 0) + performance.now() - S.qStart;
        S.completions++;
        if (!S.done.includes(it)) S.done.push(it);
        if (S.curShown || (A.repeatOnWrong && S.curWrong)) {      // ask it again later, at a random spot
          it.repeats = (it.repeats || 0) + 1; S.repeats++; S.total++;
          S.queue.splice(S.queue.length ? 1 + Math.floor(Math.random() * S.queue.length) : 0, 0, it);
        }
        $('bar').style.width = (S.completions / S.total * 100) + '%';
        if (opts.note) { $('qnote').innerHTML = opts.note; $('qnote').classList.remove('hidden'); }
        if (opts.hold) { $('nextBtn').classList.remove('hidden'); $('nextBtn').focus(); ctx.feedback('Right.', 'good'); }
        else setTimeout(next, 90);
      }
    };
    function skip() {
      if (!ctx.active() || S.queue.length === 0) return;
      const it = S.cur; it.time = (it.time || 0) + performance.now() - S.qStart; it.skips = (it.skips || 0) + 1;
      S.queue.push(it); next();
    }
    function reveal() {
      if (!ctx.active()) return;
      S.cur.revealed = true; S.curShown = true;
      ctx.feedback(A.reveal(S.cur), 'info');
    }
    function setPaused(p) {
      if (!S || p === S.paused || (p && S.locked)) return;
      if (p) { S.paused = true; S.pausedAt = performance.now(); }
      else { const gap = performance.now() - S.pausedAt; S.t0 += gap; S.qStart += gap; S.paused = false; }
      $('qcard').classList.toggle('hidden', p); $('pauseCard').classList.toggle('hidden', !p);
      $('clock').classList.toggle('paused', p);
      $('clock').textContent = fmtT((p ? S.pausedAt : performance.now()) - S.t0);
      if (p) $('resumeBtn').focus(); else if (A.refocus) A.refocus();
    }
    const setEndText = t => document.querySelectorAll('.endbtn').forEach(b => { b.textContent = t; });
    function endClick() {
      if (!S) return;
      if (endArmed) { clearTimeout(endArmed); endArmed = null; setEndText('End session'); finish(true); return; }
      setEndText('Tap again to end');
      endArmed = setTimeout(() => { endArmed = null; setEndText('End session'); }, 3000);
    }
    function finish(partial) {
      if (S.paused) setPaused(false);
      clearInterval(S.tick);
      const ms = performance.now() - S.t0, done = S.done;
      const clean = done.filter(i => !i.mistakes && !i.skips && !i.revealed).length;
      const cleanPct = done.length ? Math.round(clean / done.length * 100) : 0;
      $('sumTitle').textContent = partial ? 'Session ended early' : 'Session complete';
      $('sTime').textContent = fmtT(ms);
      $('sQ').textContent = done.length;
      $('sQl').textContent = S.repeats ? `questions answered (+${S.repeats} asked again)` : 'questions answered';
      $('sAvg').textContent = S.completions ? (ms / S.completions / 1000).toFixed(1) : '0';
      $('sClean').textContent = cleanPct + '%';
      $('byCat').innerHTML = '<tr><th>Topic</th><th class="num">Qs</th><th class="num">Avg</th><th class="num">Wrong</th></tr>' + T.map(t => {
        const d = done.filter(i => i.cat === t.id); if (!d.length) return '';
        const avg = d.reduce((a, i) => a + (i.time || 0), 0) / d.length / 1000, wrong = d.reduce((a, i) => a + (i.mistakes || 0), 0);
        return `<tr><td>${esc(t.name)}</td><td class="num">${d.length}</td><td class="num">${avg.toFixed(1)}s</td><td class="num">${wrong}</td></tr>`;
      }).join('');
      const row = i => { const d = A.describe(i); return `<span class="m">${d.q}</span><span class="ans m">${d.a}</span>`; };
      $('slow').innerHTML = done.slice().sort((a, b) => (b.time || 0) - (a.time || 0)).slice(0, 10)
        .map(i => `<li><span>${row(i)}</span><span>${((i.time || 0) / 1000).toFixed(1)}s</span></li>`).join('') || '<li><span>No answers yet</span><span></span></li>';
      const bad = done.filter(i => i.mistakes || i.skips || i.revealed);
      $('missCard').classList.toggle('hidden', bad.length === 0);
      $('missList').innerHTML = bad.map(i => `<li><span>${row(i)}</span><span>${i.mistakes || 0}× wrong${i.skips ? ', skipped' : ''}${i.revealed ? ', shown' : ''}</span></li>`).join('');
      if (done.length) {
        const h = load(histKey(), []);
        h.unshift({ at: Date.now(), n: S.completions, ms: Math.round(ms), clean: cleanPct, partial: !!partial, full: S.sel.length === T.length });
        save(histKey(), h.slice(0, 500));
      }
      S = null;
      show('sum');
    }

    /* ---- View answers ---- */
    function renderRev() {
      $('revTitle').textContent = topicName(REV);
      $('editBtn').textContent = EDIT ? 'Done' : 'Edit';
      $('revBody').innerHTML = A.renderTopic(REV, EDIT);
      if (A.afterTopicRender) A.afterTopicRender(REV, EDIT);
    }
    const topicApi = {
      rerender: renderRev,
      changed() { A.saveCfg(); renderRev(); renderHome(); },
      isEdit: () => EDIT
    };

    /* ---- add from photo, PDF or text ---- */
    const say = (t, cls) => { $('impMsg').textContent = t; $('impMsg').className = 'msg grow' + (cls ? ' ' + cls : ''); };
    function renderImportTopics() {
      const cur = $('impTopic').value;
      $('impTopic').innerHTML = `<option value="auto">Let ${prov().name} pick the topic</option>` + T.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('');
      if (cur) $('impTopic').value = cur;
    }
    function renderKey() {
      const P = prov(), has = !!(load(P.keyName, '') || '').trim();
      $('apiProv').value = provId();
      $('keySum').textContent = has ? `${P.name} API key: saved on this browser` : `${P.name} API key: not set yet`;
      $('apiKey').value = ''; $('apiKey').placeholder = has ? 'A key is saved. Paste a new one to replace it.' : P.ph;
      $('apiModel').value = load(P.modelName, '') || P.model;
      $('keyNote').textContent = provId() === 'gemini'
        ? 'The key is sent only to Google. On the free tier Google may use what you send to improve its products, and the daily limits are low. If the model name stops working, copy a current one from Google AI Studio.'
        : 'The key is sent only to Anthropic. Use a key with a spending limit. Each import uses your API credits.';
      const sel = $('impTopic'); if (sel && sel.options[0]) sel.options[0].textContent = `Let ${P.name} pick the topic`;
    }
    function renderFiles() { $('impList').innerHTML = FILES.map((f, i) => `<div class="row" style="justify-content:center"><span>${esc(f.name)}</span><button class="btn link" type="button" data-rm="${i}">Remove</button></div>`).join(''); }
    function addFiles(list) { for (const f of list) if (/^image\//.test(f.type) || f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) FILES.push(f); renderFiles(); }
    async function runImport() {
      if (!(load(prov().keyName, '') || '').trim()) { $('keyBox').open = true; say(`Add your ${prov().name} API key first (above).`, 'bad'); return; }
      const topic = $('impTopic').value, typed = $('impText').value.trim();
      if (!FILES.length && !typed) { say('Add a file or paste some text first.', 'bad'); return; }
      CTL = new AbortController(); const signal = CTL.signal;
      $('impGo').disabled = true; $('impStop').classList.remove('hidden');
      const found = []; let skipped = 0;
      try {
        const imgs = [], texts = typed ? [typed] : [];
        for (const f of FILES) {
          if (/^image\//.test(f.type)) imgs.push(f);
          else for (const part of await pdfParts(f, signal, say)) { if (part.img) imgs.push(part.img); else if (part.text) texts.push(part.text); if (part.more) skipped += part.more; }
        }
        const batches = [];
        for (let i = 0; i < imgs.length; i += 6) batches.push({ imgs: imgs.slice(i, i + 6), text: '' });
        let buf = '';
        for (const t of texts) { if ((buf + t).length > 50000 && buf) { batches.push({ imgs: [], text: buf }); buf = ''; } buf += t + '\n\n'; }
        if (buf.trim()) batches.push({ imgs: [], text: buf });
        for (let i = 0; i < batches.length; i++) {
          if (signal.aborted) throw { code: 'cancelled' };
          say(`Asking ${prov().name}${batches.length > 1 ? ` (part ${i + 1} of ${batches.length})` : ''}… this can take a minute.`);
          const b = batches[i], content = [];
          for (const im of b.imgs) content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await imageB64(im) } });
          content.push({ type: 'text', text: A.import.prompt(topic, b.text, b.imgs.length) });
          const res = await askAI(content, signal);
          if (Array.isArray(res)) for (const r of res) { const d = A.import.parse(r, topic); if (d) found.push(d); }
        }
        const known = new Set(A.import.known());
        const fresh = found.filter(d => { const k = A.import.key(d); if (known.has(k)) return false; known.add(k); return true; });
        DRAFTS = fresh.map(d => Object.assign(d, { keep: true }));
        renderDrafts();
        say(fresh.length ? `${fresh.length} new question${fresh.length > 1 ? 's' : ''} to check below.${skipped ? ` ${skipped} PDF pages past page 40 were not read.` : ''}` : 'No new questions found, or all of them are already in the app.', fresh.length ? 'good' : '');
      } catch (e) {
        const code = e && e.code;
        const copy = {
          cancelled: 'Stopped.', no_key: `Add your ${prov().name} API key first.`, bad_key: `${prov().host} did not accept this API key. Check it in the key box above.`,
          forbidden: 'This key is not allowed to make this request.', bad_model: 'The model name was not found. Check it in the key box above.',
          rate: 'Rate limit or usage limit reached. Try again later.', too_large: 'Too much at once. Try fewer pages.',
          bad_reply: `${prov().name}'s reply could not be read. Try again, or with fewer pages.`, network: `Could not reach ${prov().host}. Check your connection and try again.`,
          http: `${prov().host} returned an error` + (e && e.status ? ` (${e.status})` : '') + (e && e.detail ? ': ' + e.detail : '') + '.'
        };
        say(copy[code] || (e && e.message === 'load' ? 'The PDF reader could not load. Try photos of the pages instead.' : 'Something went wrong. Try again.'), code === 'cancelled' ? '' : 'bad');
      } finally { $('impGo').disabled = false; $('impStop').classList.add('hidden'); CTL = null; }
    }
    function renderDrafts() {
      $('impDrafts').classList.toggle('hidden', !DRAFTS.length);
      $('draftList').innerHTML = DRAFTS.map((d, i) => `<div class="draft"><input type="checkbox" data-keep="${i}" ${d.keep ? 'checked' : ''} aria-label="Keep this question">
        <div class="body">${A.import.draftHtml(d)}
        <select data-top="${i}" aria-label="Topic">${T.map(t => `<option value="${t.id}" ${t.id === d.cat ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></div></div>`).join('');
      $('draftMsg').textContent = '';
    }

    /* ---- backup ---- */
    async function copyBackup() {
      const data = JSON.stringify({ app: A.backupId, v: 1, cfg: A.cfg, hist: load(histKey(), []) });
      try { await navigator.clipboard.writeText(data); $('bkMsg').textContent = 'Backup copied. Paste it into a note or email to yourself.'; $('bkMsg').className = 'msg good grow'; }
      catch (e) { $('bkForm').classList.remove('hidden'); $('bkText').value = data; $('bkText').select(); $('bkMsg').textContent = 'Copy the text in the box below.'; $('bkMsg').className = 'msg grow'; }
    }
    function restoreBackup() {
      try {
        const d = JSON.parse($('bkText').value);
        if (!d || !(A.backupIds || [A.backupId]).includes(d.app) || !d.cfg) throw 0;
        A.setCfg(d.cfg);
        if (Array.isArray(d.hist)) save(histKey(), d.hist.filter(r => r && r.ms !== undefined && r.n !== undefined).map(r => Object.assign({ clean: 0, full: false }, r)));
        renderHome(); $('bkMsg').textContent = 'Restored.'; $('bkMsg').className = 'msg good grow'; $('bkForm').classList.add('hidden');
      } catch (e) { $('bkMsg').textContent = 'That does not look like a backup from this app.'; $('bkMsg').className = 'msg bad grow'; }
    }

    /* ---- wiring ---- */
    $('cats').addEventListener('change', e => {
      const id = e.target.dataset.cat; if (!id) return;
      A.cfg.off = A.cfg.off.filter(x => x !== id); if (!e.target.checked) A.cfg.off.push(id);
      A.saveCfg(); renderHome();
    });
    $('cats').addEventListener('click', e => { const b = e.target.closest('[data-rev]'); if (b) { REV = b.dataset.rev; EDIT = false; renderRev(); show('rev'); } });
    $('startBtn').addEventListener('click', start);
    $('againBtn').addEventListener('click', () => { renderHome(); show('home'); });
    $('revBack').addEventListener('click', () => { renderHome(); show('home'); });
    $('editBtn').addEventListener('click', () => { EDIT = !EDIT; if (A.onEditToggle) A.onEditToggle(EDIT); renderRev(); });
    for (const ev of ['click', 'change', 'input', 'keydown']) $('revBody').addEventListener(ev, e => A.topicEvent(ev, e, REV, topicApi));
    $('lbTotal').addEventListener('click', () => { lbMode = 'total'; renderHist(); });
    $('lbAvg').addEventListener('click', () => { lbMode = 'avg'; renderHist(); });
    $('lbFull').addEventListener('change', renderHist);
    $('pauseBtn').addEventListener('click', () => setPaused(true));
    $('resumeBtn').addEventListener('click', () => setPaused(false));
    $('skipBtn').addEventListener('click', skip);
    $('showBtn').addEventListener('click', reveal);
    $('nextBtn').addEventListener('click', next);
    $('endBtn').addEventListener('click', endClick);
    $('endBtn2').addEventListener('click', endClick);
    $('impFiles').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
    $('impList').addEventListener('click', e => { const b = e.target.closest('[data-rm]'); if (b) { FILES.splice(+b.dataset.rm, 1); renderFiles(); } });
    ['dragenter', 'dragover'].forEach(ev => $('drop').addEventListener(ev, e => { e.preventDefault(); $('drop').classList.add('over'); }));
    ['dragleave', 'drop'].forEach(ev => $('drop').addEventListener(ev, e => { e.preventDefault(); $('drop').classList.remove('over'); }));
    $('drop').addEventListener('drop', e => { if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files); });
    $('impGo').addEventListener('click', runImport);
    $('impStop').addEventListener('click', () => { if (CTL) CTL.abort(); });
    $('keySave').addEventListener('click', () => {
      const k = $('apiKey').value.trim(), m = $('apiModel').value.trim();
      const P = prov();
      if (k) save(P.keyName, k);
      save(P.modelName, m && m !== P.model ? m : '');
      renderKey();
      const ok = !!(k || (load(P.keyName, '') || ''));
      $('keyMsg').textContent = ok ? 'Saved on this browser.' : 'Paste a key first.';
      $('keyMsg').className = 'msg grow ' + (ok ? 'good' : 'bad');
    });
    $('apiProv').addEventListener('change', () => { save(KEY_PROV, $('apiProv').value); renderKey(); $('keyMsg').textContent = ''; });
    $('keyClear').addEventListener('click', () => { try { localStorage.removeItem(prov().keyName); } catch (e) { /* ignore */ } renderKey(); $('keyMsg').textContent = 'Key removed from this browser.'; $('keyMsg').className = 'msg grow'; });
    $('draftList').addEventListener('change', e => {
      if (e.target.dataset.keep !== undefined) DRAFTS[+e.target.dataset.keep].keep = e.target.checked;
      if (e.target.dataset.top !== undefined) DRAFTS[+e.target.dataset.top].cat = e.target.value;
    });
    $('draftAdd').addEventListener('click', () => {
      const keep = DRAFTS.filter(d => d.keep);
      A.import.add(keep); A.saveCfg();
      DRAFTS = []; renderDrafts(); FILES = []; renderFiles(); $('impText').value = '';
      renderHome(); say(`Added ${keep.length} question${keep.length === 1 ? '' : 's'}. They are marked "your question" in their topic.`, 'good');
    });
    $('draftClear').addEventListener('click', () => { DRAFTS = []; renderDrafts(); say(''); });
    $('bkCopy').addEventListener('click', copyBackup);
    $('bkShow').addEventListener('click', () => $('bkForm').classList.toggle('hidden'));
    $('bkRestore').addEventListener('click', restoreBackup);

    renderKey(); renderHome(); show('home');
    return { ctx, show, renderHome, state: () => S, T };
  }

  window.SSC = { create, esc, load, save, fmtT, shuffle, $ };
})();
