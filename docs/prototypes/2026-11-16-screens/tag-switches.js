// The tag's rows (prototype only, nothing here is built; names are made up). The owner, 2026-11-17: "a row for each:
// name, word and icon … each to have a switch on/off at the left side" and "override even the value"; then, on the
// second look (tag-switches-1117b.js): "Why, when I hit Change, am I shown a pop-up rather than it being edited inline
// with two small buttons at the end, like ✓ and ✕? The icon should expand from the icon into a list of selectable
// icons. The word: a horizontally scrollable list of words. And the same UI in the settings and the global one."
//
// One row component — [switch] Name  <value>  Change… — for the tag's defaults, for the account chosen in Settings →
// Your agents → How agents sign, and for an account's Agents part on the workspace page. Change… edits the row in
// place: a text field for the name, a sideways strip of words, the same strip of icons (2026-11-17: "I like the inline
// horizontal icons, same as on word"); the row ends
// with ✓ (Enter) and ✕ (Esc); one row edits at a time. An account's row follows the default (muted, Default) until it
// is given its own on/off or value; picking the default's value again follows it again.
//
// The rule: a tag keeps the word or the icon. Name on or off, and a mark turned on, apply at once. A mark turned off,
// and any value kept with ✓, wait for the approve step that opens under the row, then macOS asks for the device's
// owner. Turning off the last mark is the account going as you.
(function () {
  const KEYS = [['name', 'Name'], ['word', 'Word'], ['icon', 'Icon']];
  const WORDS = ['agent', 'assistant', 'twin', 'minion', 'bot', 'fake', 'AI'];
  const ICONS = ['🤖', '✨', '🦾', '🧠', '🛠️', '📨', '🦉', '🐝', '🪄', '⚡', '🔧', '🧩', '📎', '🛰️', '🐙', '🌱'];
  const RECIP = 'Recipients can’t tell an agent wrote it';

  // An account's `own[part]` is `{ on, val }`: its own switch and value for that part. Absent, the part follows the default.
  function seed() {
    return {
      def: { name: { on: true, val: 'Ana Example' }, word: { on: true, val: 'agent' }, icon: { on: true, val: '🤖' } },
      ws: [['Acme Studio', 'A', 'var(--ok)'], ['Northwind', 'N', '#3B82F6'], ['Personal', 'P', 'var(--accent)']],
      accts: [
        { id: 'ana-acme', ws: 0, kind: 'mail', via: 'Gmail', name: 'ana@acme.example', ref: 'acme/gmail', own: {}, asYou: [] },
        { id: 'billing', ws: 0, kind: 'mail', via: 'Gmail', name: 'billing-and-accounts-receivable@acme.example', ref: 'acme/gmail-billing', own: {}, asYou: [] },
        { id: 'support', ws: 0, kind: 'mail', via: 'Gmail', name: 'support@acme.example', ref: 'acme/gmail-support', own: {}, asYou: [] },
        { id: 'hello', ws: 0, kind: 'mail', via: 'Resend', name: 'hello@acme.example', ref: 'acme/resend', own: {}, asYou: [] },
        { id: 'acme-slack', ws: 0, kind: 'slack', via: 'Slack', name: 'Acme', ref: 'acme/slack', look: 'app', own: {}, asYou: ['Reactions'] },
        { id: 'orders', ws: 1, kind: 'mail', via: 'Gmail', name: 'orders@northwind.example', ref: 'northwind/gmail-orders', own: { word: { on: true, val: 'assistant' } }, asYou: [] },
        { id: 'ana-nw', ws: 1, kind: 'mail', via: 'Gmail', name: 'ana@northwind.example', ref: 'northwind/gmail', own: {}, asYou: ['Replies to anyone at acme.example'] },
        { id: 'nw-slack', ws: 1, kind: 'slack', via: 'Slack', name: 'Northwind', ref: 'northwind/slack', look: 'you', own: { name: { on: false, val: 'Ana Example' } }, asYou: ['Reactions', 'Replies to Noor Hale'] },
        { id: 'home', ws: 2, kind: 'mail', via: 'Gmail', name: 'ana@home.example', ref: 'personal/gmail', own: { word: { on: false, val: 'agent' } }, asYou: [] },
        { id: 'receipts', ws: 2, kind: 'mail', via: 'Gmail', name: 'receipts@home.example', ref: 'personal/gmail-receipts', own: { word: { on: false, val: 'agent' }, icon: { on: false, val: '🤖' } }, asYou: [] },
      ],
    };
  }

  const acct = (m, id) => m.accts.find((a) => a.id === id);
  const label = (k) => (KEYS.find(([x]) => x === k) || [k, k])[1];
  // One part of the defaults or of an account: on or off, its value, and whether the account has its own.
  function part(m, scope, k) {
    if (scope === 'def') return { on: m.def[k].on, val: m.def[k].val, own: false };
    const o = acct(m, scope).own[k];
    return o ? { on: o.on, val: o.val, own: true } : { on: m.def[k].on, val: m.def[k].val, own: false };
  }
  function eff(m, scope) {
    const on = {}, val = {};
    for (const [k] of KEYS) { const p = part(m, scope, k); on[k] = p.on; val[k] = p.val; }
    return { on, val };
  }
  // The tag a message carries — `🤖 Ana Example (agent)`, any part left out — or null: neither mark, so it goes as you.
  function tag(val, on) {
    if (!on.word && !on.icon) return null;
    return [on.icon ? val.icon : '', on.name ? val.name : '', on.word ? `(${val.word})` : ''].filter(Boolean).join(' ');
  }
  const tagOf = (m, scope) => { const e = eff(m, scope); return tag(e.val, e.on); };
  const nameOf = (m, scope) => eff(m, scope).val.name;
  const differs = (m, a) => KEYS.some(([k]) => a.own[k] !== undefined);

  function put(m, scope, k, on, val) {
    if (scope === 'def') { m.def[k].on = on; m.def[k].val = val; return; }
    const a = acct(m, scope);
    if (on === m.def[k].on && val === m.def[k].val) delete a.own[k]; else a.own[k] = { on, val };
  }
  // Whether going from `from` to `to` waits: a value changed, or a mark (word, icon) turned off.
  const waits = (k, from, to) => from.val !== to.val || (k !== 'name' && from.on && !to.on);

  // A switch: at once, or the change that waits for its approve popover.
  function toggle(m, scope, k) {
    const p = part(m, scope, k), next = !p.on;
    if (k === 'name' || next) { put(m, scope, k, next, p.val); return null; }
    return { scope, key: k, kind: 'off' };
  }
  // A value picked in Change…: always waits.
  function choose(m, scope, k, val) {
    return !val || val === part(m, scope, k).val ? null : { scope, key: k, kind: 'set', val };
  }
  // An account's part back to the default: at once, unless that is a change that waits.
  function useDefault(m, id, k) {
    if (!waits(k, part(m, id, k), m.def[k])) { delete acct(m, id).own[k]; return null; }
    return { scope: id, key: k, kind: 'default' };
  }
  function reset(m, id) {
    if (!KEYS.some(([k]) => waits(k, part(m, id, k), m.def[k]))) { acct(m, id).own = {}; return null; }
    return { scope: id, key: 'all', kind: 'reset' };
  }
  // Slack: posting as the app carries Slack's own APP tag; moving to "as you" trades it for words, so it waits.
  function look(m, id, to) {
    const a = acct(m, id);
    if (to === a.look) return null;
    if (to === 'app') { a.look = 'app'; return null; }
    return { scope: id, key: 'look', kind: 'look' };
  }
  function commit(m, p) {
    if (p.kind === 'look') acct(m, p.scope).look = 'you';
    else if (p.kind === 'reset') acct(m, p.scope).own = {};
    else if (p.kind === 'default') delete acct(m, p.scope).own[p.key];
    else if (p.kind === 'set') put(m, p.scope, p.key, part(m, p.scope, p.key).on, p.val);
    else if (p.kind === 'off') put(m, p.scope, p.key, false, part(m, p.scope, p.key).val);
  }
  const after = (m, p) => { const c = structuredClone(m); commit(c, p); return c; };

  // What a waiting change says: a short title, one line at most, Now → After, the exact change, and macOS's reason.
  function describe(m, p) {
    const m2 = after(m, p);
    const show = (mm, s) => tagOf(mm, s) ?? nameOf(mm, s);
    const n = (x) => `${x} ${x === 1 ? 'account' : 'accounts'}`;
    const go = (x) => `${n(x)} ${x === 1 ? 'goes' : 'go'} as you`;
    if (p.scope === 'def') {
      const fs = m.accts.filter((a) => a.own[p.key] === undefined);
      const goes = fs.filter((a) => tagOf(m, a.id) !== null && tagOf(m2, a.id) === null);
      const all = fs.length > 0 && goes.length === fs.length;
      const set = p.kind === 'set';
      return {
        title: set ? `${label(p.key)}: ${p.val}` : all ? go(fs.length) : `No ${p.key} on ${n(fs.length)}`,
        line: set ? `For ${n(fs.length)}` : all ? RECIP : goes.length ? go(goes.length) : '',
        warn: !set && goes.length > 0,
        now: show(m, 'def'), after: show(m2, 'def'),
        exact: `label ${p.key} ${set ? `"${p.val}"` : 'off'}  (the ${n(fs.length)} that follow the defaults)`,
        reason: set ? `change your agents’ ${p.key} to “${p.val}”` : all ? `let ${n(fs.length)} go as you` : `take the ${p.key} off ${n(fs.length)}’ tag`,
      };
    }
    const a = acct(m, p.scope);
    const last = tagOf(m, a.id) !== null && tagOf(m2, a.id) === null;
    if (p.kind === 'look') {
      const t = show(m, a.id);
      return { title: `${a.name} posts as you`, now: `${t} · APP`, after: `${nameOf(m, a.id)} · “${t}: …”`, exact: `label slack-style labelled --account ${a.ref}`, reason: `let ${a.name} post as you, tagged` };
    }
    const title = last ? `${a.name} goes as you` : {
      off: `No ${p.key} on ${a.name}`, set: `${label(p.key)}: ${p.val}`, default: `${label(p.key)}: the default`, reset: `${a.name} follows the defaults`,
    }[p.kind];
    const exact = {
      off: `label ${p.key} off --account ${a.ref}`, set: `label ${p.key} "${p.val}" --account ${a.ref}`,
      default: `label ${p.key} default --account ${a.ref}`, reset: `label reset --account ${a.ref}`,
    }[p.kind];
    const reason = last ? `let ${a.name} go as you` : {
      off: `take the ${p.key} off ${a.name}’s tag`, set: `change ${a.name}’s ${p.key} to “${p.val}”`,
      default: `set ${a.name}’s ${p.key} back to the default`, reset: `set ${a.name}’s tag back to the defaults`,
    }[p.kind];
    return { title, line: last ? RECIP : '', warn: last, now: show(m, a.id), after: show(m2, a.id), exact, reason };
  }

  // ---- HTML ----
  const ui = () => ({ pend: null, mac: null, edit: null, draft: null });
  const at = (x, scope, key) => !!x && x.scope === scope && x.key === key;
  const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  function sw(on, aria, data, pending) {
    return `<button class="ts-sw md${pending ? ' pend' : ''}" role="switch" aria-checked="${on}" aria-label="${aria}" data-ts="${data}"><i></i></button>`;
  }
  // The approve step (J2, small): title, at most one line, Now → After, Exact change folded, Cancel · Approve. Under
  // its row (`in`), or beside what it belongs to.
  function approve(m, p, side = 'in') {
    const d = describe(m, p);
    return `<div class="ts-ap ts-${side}" role="group" aria-label="${d.title}"><b class="t">${d.title}</b>${d.line ? `<span class="ln${d.warn ? ' w' : ''}">${d.line}</span>` : ''}
      <div class="na"><span>Now</span><span>${d.now}</span><span>After</span><span>${d.after}</span></div>
      <details class="ex"><summary>Exact change</summary><pre>${d.exact}</pre></details>
      <div class="acts"><button class="btn sm" data-tsa="cancel">Cancel</button><button class="btn sm pri" data-tsa="ok" title="macOS asks for you next · off macOS this opens Terminal">Approve</button></div></div>`;
  }
  // One row: [switch] Name  <value> (Default)  Change…; editing: [switch] Name  <editor>  ✓ ✕, the word's and the
  // icon's editor one sideways strip of chips; a waiting change: its approve step under it.
  function row(m, scope, k, U) {
    const p = part(m, scope, k);
    const dflt = scope !== 'def' && !p.own;
    const who = scope === 'def' ? 'every account' : acct(m, scope).name;
    const pend = at(U.pend, scope, k) ? U.pend : null;
    const editing = at(U.edit, scope, k);
    const d = editing ? (U.draft ?? p.val) : p.val;
    let value;
    if (!editing) {
      value = `<span class="ts-v${dflt ? ' dflt' : ''}${p.on ? '' : ' off'}"><span class="x">${p.val}</span>${dflt ? '<span class="ts-dfl">Default</span>' : ''}</span>`;
    } else if (k === 'name') {
      value = `<span class="ts-v"><input class="ts-field" data-tsdraft aria-label="Name" value="${esc(d)}"></span>`;
    } else if (k === 'word') {
      value = `<span class="ts-v"><span class="ts-strip" role="radiogroup" aria-label="Word">${WORDS.map((w) => `<button class="ts-wchip" role="radio" aria-checked="${w === d}" data-tsdraftv="${w}">${w}</button>`).join('')}</span></span>`;
    } else {
      value = `<span class="ts-v"><span class="ts-strip" role="radiogroup" aria-label="Icon">${ICONS.map((i) => `<button class="ts-wchip ts-ichip" role="radio" aria-checked="${i === d}" data-tsdraftv="${i}" aria-label="${i}">${i}</button>`).join('')}</span></span>`;
    }
    const end = editing
      ? `<span class="end"><button class="ts-ok" data-tsok="1" aria-label="Keep" title="Keep · Enter">✓</button><button class="ts-x" data-tscancel="1" aria-label="Cancel" title="Cancel · Esc">✕</button></span>`
      : `<span class="end"><button class="btn sm" data-tsedit="${scope}:${k}">Change…</button></span>`;
    const under = pend && ['off', 'set', 'default'].includes(pend.kind) ? `<div class="ts-under">${approve(m, pend, 'in')}</div>` : '';
    return `<div class="ts-item${editing ? ' editing' : ''}"><div class="lr ts-row"><span class="ts-cell">${sw(p.on, `${label(k)} · ${who}`, `${scope}:${k}`, pend && pend.kind === 'off')}</span>
      <span class="ts-k">${label(k)}</span>${value}${end}</div>${under}</div>`;
  }
  const rows = (m, scope, U) => `<div class="ts-rows ts-inline">${KEYS.map(([k]) => row(m, scope, k, U)).join('')}</div>`;
  const FP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4"/><path d="M14 13.12c0 2.38 0 6.38-1 8.88"/><path d="M17.29 21.02c.12-.6.43-2.3.5-3.02"/><path d="M2 12a10 10 0 0 1 18-6"/><path d="M2 16h.01"/><path d="M21.8 16c.2-2 .131-5.354 0-6"/><path d="M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2"/><path d="M8.65 22c.21-.66.45-1.32.57-2"/><path d="M9 6.8a6 6 0 0 1 9 5.2v2"/></svg>';
  // macOS's own prompt for the device's owner (Touch ID or the login password), with words the app's native side builds.
  function mac(m, p) {
    const d = describe(m, p);
    return `<div class="ts-mscrim"><div class="ts-mac" role="dialog" aria-modal="true" aria-label="macOS asks for you">
      <span class="ic">AC<i>🔒</i></span><b>Agent Comms</b><span>Agent Comms is trying to ${d.reason}.</span><span class="s">Touch ID or enter your password to allow this.</span>
      <button class="fp" data-tsm="ok" aria-label="Touch ID" title="On the board, click to pretend Touch ID matched">${FP}</button>
      <button class="mb" data-tsm="ok">Use Password…</button><button class="mb" data-tsm="cancel">Cancel</button></div></div>`;
  }

  // ---- What a click or a key does: true when it was one of these rows' (the board then draws again). ----
  // ✓: an unchanged value just closes; a changed one waits for its approve step (every value change does).
  function keep(m, U, el) {
    if (!U.edit) return;
    const input = el && el.closest && el.closest('.ts-item')?.querySelector('input.ts-field');
    if (input) U.draft = input.value;
    const { scope, key } = U.edit;
    const v = String(U.draft ?? '').trim();
    U.edit = null; U.draft = null;
    U.pend = choose(m, scope, key, v);
  }
  function handle(m, U, d, el) {
    if (d.ts) { const [s, k] = d.ts.split(':'); U.edit = null; U.draft = null; U.pend = toggle(m, s, k); return true; }
    if (d.tsa) { if (d.tsa === 'ok') U.mac = U.pend; U.pend = null; return true; }
    if (d.tsm) { if (d.tsm === 'ok' && U.mac) commit(m, U.mac); U.mac = null; return true; }
    if (d.tsedit) { const [s, k] = d.tsedit.split(':'); U.edit = { scope: s, key: k }; U.draft = part(m, s, k).val; U.pend = null; return true; }
    if (d.tsdraftv !== undefined && U.edit) { U.draft = d.tsdraftv; return true; }
    if (d.tsok !== undefined) { keep(m, U, el); return true; }
    if (d.tscancel !== undefined) { U.edit = null; U.draft = null; return true; }
    if (d.tsreset) { U.edit = null; U.pend = reset(m, d.tsreset); return true; }
    if (d.tslook) { const [id, to] = d.tslook.split(':'); U.edit = null; U.pend = look(m, id, to); return true; }
    return false;
  }
  // Enter keeps the row being edited, Esc cancels it (or a waiting approve step).
  function key(m, U, e) {
    if (U.edit && e.key === 'Enter') { e.preventDefault(); keep(m, U, e.target); return true; }
    if (U.edit && e.key === 'Escape') { U.edit = null; U.draft = null; return true; }
    if (U.pend && e.key === 'Escape') { U.pend = null; return true; }
    return false;
  }
  // Typing in the name field keeps the draft without drawing again.
  function input(U, e) { if (U.edit && e.target.matches && e.target.matches('input.ts-field')) U.draft = e.target.value; }
  // After drawing: the name field has the caret; a word or icon strip shows its chosen chip.
  function settle(root = document) {
    const field = root.querySelector('input.ts-field');
    if (field && document.activeElement !== field) { field.focus(); field.setSelectionRange(field.value.length, field.value.length); }
    const strip = root.querySelector('.ts-strip');
    const chosen = strip && strip.querySelector('[aria-checked="true"]');
    if (chosen) strip.scrollLeft = Math.max(0, chosen.offsetLeft - strip.offsetLeft - (strip.clientWidth - chosen.offsetWidth) / 2);
  }
  // Another button, away from the rows: closes the editing row and a waiting approve step (as ✕ and Cancel).
  function close(U) { const had = !!(U.pend || U.edit); U.pend = null; U.edit = null; U.draft = null; return had; }
  const inside = (target) => !!target.closest('.ts-item,.ts-ap,.ts-mac');
  const INLINE = true;

  window.TS = { KEYS, WORDS, ICONS, INLINE, seed, acct, part, eff, tag, tagOf, nameOf, differs, describe, ui, rows, row, approve, mac, handle, key, input, settle, close, inside, at };
})();
