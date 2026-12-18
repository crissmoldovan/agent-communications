// The shared frame of every board (prototype only, nothing here is built; names are made up): the top bar with the
// board's title, a link back to the plan, and Light/Dark; the main sidebar as the owner approved it on 2026-11-16 —
// no Workspace item, the workspace's settings behind a cog beside the switcher, a dot on it while something is left to
// set up. A board calls `frame({ board, title, active, note, extra })` and fills `#main` itself.
//
// S3 (decisions 2026-11-16): the sidebar fits 780 px — This Mac is AI accounts and Settings only (Updates and Doctor
// are Settings parts), rows are 32 px; a "New" tag clears once its screen is opened, and the folded rail shows none;
// a long workspace name stays on one line, its whole name on hover; the fold toggle sits lower on the seam, away from
// the switcher's chevron and the cog.
//
// Options beyond the four above:
//   ws: { name, mark, tone }   the workspace the switcher shows (tone: 'ok' | 'accent' | 'info' | 'all')
//   cogDot: false              no dot on the cog (nothing left to set up)
//   rail: '<html>'             S1 (revised 2026-11-16): a secondary sidebar beside the main one — a screen's own rail
//                              (the workspace's settings, Settings' parts) — drawn as `<nav class="rail" id="srail">`
//                              before #main. The board may refill or hide #srail (at 1200 px a list part folds it
//                              into a menu at the list's top). The main sidebar always stays.
//   nav: (no longer used)      it used to replace the main sidebar; a non-blank value is now drawn as `rail`
//   bare: true                 no sidebar at all (before anything is installed)
//   folded: true               start with the sidebar folded to icons
(function () {
  const I = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const ICONS = {
    overview: I('<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>'),
    'active-work': I('<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>'),
    queue: I('<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>'),
    approvals: I('<path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/>'),
    messages: I('<path d="M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z"/><path d="M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1"/>'),
    people: I('<circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/>'),
    workflows: I('<rect width="8" height="8" x="3" y="3" rx="2"/><path d="M7 11v4a2 2 0 0 0 2 2h4"/><rect width="8" height="8" x="13" y="13" rx="2"/>'),
    judges: I('<path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="M7 21h10"/><path d="M12 3v18"/><path d="M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"/>'),
    deliveries: I('<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>'),
    agents: I('<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>'),
    projects: I('<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>'),
    tools: I('<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>'),
    activity: I('<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>'),
    'ai-accounts': I('<path d="M9.94 14.06 4 20"/><path d="m12 3 1.9 5.8L20 10l-6.1 1.2L12 17l-1.9-5.8L4 10l6.1-1.2z"/>'),
    settings: I('<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>'),
  };
  const GROUPS = [
    // The owner's calls (2026-11-16): Queue folds into Active work (its "Waiting for you" view, with Queue's count);
    // Judges leaves (judging is set up in the workspace's AI journey); Your agents moves into Settings.
    ['Today', [['overview', 'Overview'], ['active-work', 'Active work'], ['approvals', 'Approvals']]],
    ['Conversations', [['messages', 'Messages'], ['people', 'People']]],
    ['Automations', [['workflows', 'Workflows'], ['deliveries', 'Deliveries']]],
    ['Agents', [['projects', 'Projects'], ['tools', 'Tools for agents'], ['activity', 'Activity']]],
    ['This Mac', [['ai-accounts', 'AI accounts'], ['settings', 'Settings']]],
  ];
  // The sections new in this release: each loses its tag once its screen has been opened (S3).
  // A board for a screen that left the sidebar still loads, and marks where it went.
  const ALIAS = { queue: 'active-work', agents: 'settings', judges: null };
  // Counts on a row (Queue's open count now sits on Active work); a count shows instead of "New".
  const COUNTS = { 'active-work': 5 };
  const NEW = ['active-work', 'messages', 'people', 'workflows', 'projects', 'tools', 'ai-accounts'];
  const TONES = { ok: 'var(--ok)', accent: 'var(--accent)', info: '#3B82F6', all: 'var(--s3)' };

  function theme(t) {
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem('proto-theme', t); } catch {}
    document.querySelectorAll('[data-th]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.th === t)));
  }
  function seenSet() {
    try { return new Set(JSON.parse(localStorage.getItem('proto-seen') || '[]')); } catch { return new Set(); }
  }
  function fold(nav, folded) {
    nav.classList.toggle('folded', folded);
    const b = nav.querySelector('.fold');
    if (b) { b.textContent = folded ? '›' : '‹'; b.setAttribute('aria-label', folded ? 'Expand sidebar' : 'Collapse sidebar'); b.title = b.getAttribute('aria-label'); }
    try { localStorage.setItem('proto-folded', folded ? '1' : '0'); } catch {}
  }

  window.frame = function ({ board, title, active, note, extra = '', ws, cogDot = true, nav: legacy, rail, bare = false, folded }) {
    const second = rail ?? (legacy && legacy.trim() !== '' ? legacy : null);
    let saved = null;
    try { saved = localStorage.getItem('proto-theme'); } catch {}
    if (active in ALIAS) active = ALIAS[active] ?? '';
    const seen = seenSet();
    if (NEW.includes(active)) { seen.add(active); try { localStorage.setItem('proto-seen', JSON.stringify([...seen])); } catch {} }
    const w = { name: 'Acme Studio', mark: 'A', tone: 'ok', ...(ws || {}) };
    const top = `<div class="top"><a href="index.html" class="btn sm" style="text-decoration:none">← Plan</a>
      <b>${title}</b><span class="muted">${board}</span>${extra}
      <span class="seg" role="group" aria-label="Theme" style="margin-left:auto">
        <button data-th="light" aria-pressed="false">Light</button><button data-th="dark" aria-pressed="false">Dark</button></span></div>`;
    const item = ([k, n]) => `<a class="it" href="${k}.html" title="${n}" ${k === active ? 'aria-current="page"' : ''} style="text-decoration:none">${ICONS[k] || ''}<span>${n}</span>${COUNTS[k] ? `<em class="qb" title="${COUNTS[k]} waiting for you">${COUNTS[k]}</em>` : NEW.includes(k) && !seen.has(k) ? '<em class="new">New</em>' : ''}</a>`;
    const main = `<div class="swrow">
        <button class="sw" title="${w.name} — switch workspace"><span class="mk" style="background:${TONES[w.tone] || TONES.ok}${w.tone === 'all' ? ';color:var(--text2)' : ''}">${w.mark}</span><span class="nm">${w.name}</span><span class="ch">▾</span></button>
        <a class="cog" href="${w.tone === 'all' ? 'workspaces.html' : 'workspace-settings.html'}" title="${w.name}'s settings" aria-label="${w.name}'s settings" ${active === 'settings-ws' ? 'aria-current="page"' : ''}>${ICONS.settings}${cogDot ? '<span class="dot"></span>' : ''}</a>
      </div>
      ${GROUPS.map(([g, items]) => `<div class="grp"><h3>${g}</h3>${items.map(item).join('')}</div>`).join('')}
      <button class="fold" type="button" aria-label="Collapse sidebar" title="Collapse sidebar">‹</button>`;
    const nav = bare ? '' : `<nav class="nav" aria-label="Sections">${main}</nav>`;
    const side = second == null ? '' : `<nav class="rail" id="srail" aria-label="${title}">${second}</nav>`;
    document.body.insertAdjacentHTML('afterbegin', `${top}<div class="app">${nav}${side}<main class="main" id="main"></main></div>${note ? `<div class="note">${note}<button class="note-x" type="button" aria-label="Hide the note">×</button></div>` : ''}`);
    document.querySelectorAll('[data-th]').forEach((b) => b.addEventListener('click', () => theme(b.dataset.th)));
    const navEl = document.querySelector('.nav');
    const toggle = navEl && navEl.querySelector('.fold');
    if (toggle) {
      let kept = null;
      try { kept = localStorage.getItem('proto-folded'); } catch {}
      fold(navEl, folded ?? kept === '1');
      toggle.addEventListener('click', () => fold(navEl, !navEl.classList.contains('folded')));
    }
    const x = document.querySelector('.note-x');
    if (x) x.addEventListener('click', () => x.parentElement.remove());
    if (saved) theme(saved);
  };
})();
