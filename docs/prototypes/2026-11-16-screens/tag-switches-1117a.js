// The tag's switches, FIRST PASS (2026-11-17, kept so its states stay reachable; superseded by tag-switches.js the same
// day, after the owner asked for a row per part with its value). Prototype only, nothing here is built; names made up. The owner, 2026-11-17: "In front of
// the tag and for each of the accounts, I need switches on/off for name, wording and icon. The master one should have
// three switches, and every single account should have the same thing." One component for Settings → Your agents →
// How agents sign (the defaults and every account) and for an account's Agents part on the workspace page.
//
// The rule drawn here: a tag keeps the word or the icon. Name on or off, and a mark turned on, apply at once; a mark
// turned off waits for an approve popover anchored to its switch, then macOS asks for the device's owner. Turning off
// the last mark is the account going as you. A board keeps the model (`TS.seed()`), the pending change and the macOS
// prompt in its own state, and asks this file for the HTML and for what a click does.
(function () {
  const KEYS = [['name', 'Name'], ['word', 'Word'], ['icon', 'Icon']];
  const WORDS = ['agent', 'assistant', 'twin', 'minion', 'bot', 'fake', 'AI'];
  const ICONS = ['🤖', '✨', '🦾', '🧠', '🛠️', '📨', '🦉', '🐝'];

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
        { id: 'orders', ws: 1, kind: 'mail', via: 'Gmail', name: 'orders@northwind.example', ref: 'northwind/gmail-orders', own: {}, asYou: [] },
        { id: 'ana-nw', ws: 1, kind: 'mail', via: 'Gmail', name: 'ana@northwind.example', ref: 'northwind/gmail', own: {}, asYou: ['Replies to anyone at acme.example'] },
        { id: 'nw-slack', ws: 1, kind: 'slack', via: 'Slack', name: 'Northwind', ref: 'northwind/slack', look: 'you', own: { name: false }, asYou: ['Reactions', 'Replies to Noor Hale'] },
        { id: 'home', ws: 2, kind: 'mail', via: 'Gmail', name: 'ana@home.example', ref: 'personal/gmail', own: { word: false }, asYou: [] },
        { id: 'receipts', ws: 2, kind: 'mail', via: 'Gmail', name: 'receipts@home.example', ref: 'personal/gmail-receipts', own: { word: false, icon: false }, asYou: [] },
      ],
    };
  }

  const acct = (m, id) => m.accts.find((a) => a.id === id);
  const vals = (m) => ({ name: m.def.name.val, word: m.def.word.val, icon: m.def.icon.val });
  const defOn = (m) => ({ name: m.def.name.on, word: m.def.word.on, icon: m.def.icon.on });
  const onOf = (m, scope) => {
    if (scope === 'def') return defOn(m);
    const a = acct(m, scope);
    return { name: a.own.name ?? m.def.name.on, word: a.own.word ?? m.def.word.on, icon: a.own.icon ?? m.def.icon.on };
  };
  // The tag a message carries — `🤖 Ana Example (agent)`, any part left out — or null: neither mark, so it goes as you.
  function tag(v, on) {
    if (!on.word && !on.icon) return null;
    return [on.icon ? v.icon : '', on.name ? v.name : '', on.word ? `(${v.word})` : ''].filter(Boolean).join(' ');
  }
  const tagOf = (m, scope) => tag(vals(m), onOf(m, scope));
  const differs = (m, a) => KEYS.some(([k]) => a.own[k] !== undefined && a.own[k] !== m.def[k].on);
  const followers = (m, k) => m.accts.filter((a) => a.own[k] === undefined);

  function set(m, scope, k, v) {
    if (scope === 'def') { m.def[k].on = v; return; }
    const a = acct(m, scope);
    if (v === m.def[k].on) delete a.own[k]; else a.own[k] = v;
  }
  // A click on a switch: applied at once (null), or the change that waits for the approve popover.
  function toggle(m, scope, k) {
    const next = !onOf(m, scope)[k];
    if (k === 'name' || next) { set(m, scope, k, next); return null; }
    return { scope, key: k };
  }
  // Reset to the defaults: at once, unless it takes a mark away.
  function reset(m, id) {
    const a = acct(m, id);
    const loosens = ['word', 'icon'].some((k) => a.own[k] === true && !m.def[k].on);
    if (loosens) return { scope: id, key: 'reset' };
    a.own = {};
    return null;
  }
  // Slack: posting as the app is Slack's own APP tag; moving to "as you" trades it for words, so it waits.
  function look(m, id, to) {
    const a = acct(m, id);
    if (to === a.look) return null;
    if (to === 'app') { a.look = 'app'; return null; }
    return { scope: id, key: 'look' };
  }
  function commit(m, p) {
    if (p.key === 'look') acct(m, p.scope).look = 'you';
    else if (p.key === 'reset') acct(m, p.scope).own = {};
    else if (p.key === 'set') m.def[p.field].val = p.val;
    else set(m, p.scope, p.key, false);
  }

  // What a waiting change says: a short title, one line at most, Now → After, the exact change, and macOS's reason.
  function describe(m, p) {
    const v = vals(m);
    const plain = v.name;
    if (p.key === 'set') {
      const after = { ...v, [p.field]: p.val };
      return { title: `${p.field === 'word' ? 'Word' : 'Icon'}: ${p.val}`, now: tag(v, defOn(m)) ?? plain, after: tag(after, defOn(m)) ?? plain,
        exact: `label ${p.field} ${p.val}  (every account)`, reason: `change your agents' tag to “${tag(after, { name: true, word: true, icon: m.def.icon.on })}”` };
    }
    if (p.key === 'look') {
      const a = acct(m, p.scope);
      const t = tagOf(m, p.scope) ?? plain;
      return { title: `${a.name} posts as you`, now: `${t} · APP`, after: `${plain} · “${t}: …”`, exact: `label slack-style labelled --account ${a.ref}`, reason: `let ${a.name} post as you, tagged` };
    }
    if (p.key === 'reset') {
      const a = acct(m, p.scope);
      return { title: `${a.name} follows the defaults`, now: tagOf(m, p.scope) ?? plain, after: tag(v, defOn(m)) ?? plain, exact: `label reset --account ${a.ref}`, reason: `set ${a.name}'s tag back to the defaults` };
    }
    const mark = p.key;
    if (p.scope === 'def') {
      const fs = followers(m, mark);
      const goes = fs.filter((a) => !onOf(m, a.id)[mark === 'word' ? 'icon' : 'word']);
      const all = fs.length > 0 && goes.length === fs.length;
      const n = (x) => `${x} ${x === 1 ? 'account' : 'accounts'}`;
      const go = (x) => `${n(x)} ${x === 1 ? 'goes' : 'go'} as you`;
      return {
        title: all ? go(fs.length) : `No ${mark} on ${n(fs.length)}`,
        line: all ? 'Recipients can’t tell an agent wrote it' : goes.length ? go(goes.length) : '',
        warn: goes.length > 0,
        now: tag(v, defOn(m)) ?? plain, after: tag(v, { ...defOn(m), [mark]: false }) ?? plain,
        exact: `label ${mark} off  (the ${n(fs.length)} that follow the defaults)`,
        reason: all ? `let ${n(fs.length)} go as you` : `take the ${mark} off ${fs.length === 1 ? 'one account’s' : `${fs.length} accounts’`} tag`,
      };
    }
    const a = acct(m, p.scope);
    const after = { ...onOf(m, p.scope), [mark]: false };
    const last = !after.word && !after.icon;
    return {
      title: last ? `${a.name} goes as you` : `No ${mark} on ${a.name}`,
      line: last ? 'Recipients can’t tell an agent wrote it' : '',
      warn: last,
      now: tagOf(m, p.scope) ?? plain, after: tag(v, after) ?? plain,
      exact: `label ${mark} off --account ${a.ref}`,
      reason: last ? `let ${a.name} go as you` : `take the ${mark} off ${a.name}'s tag`,
    };
  }

  const same = (p, scope, k) => p && p.scope === scope && p.key === k;
  function sw(on, label, data, { md = false, pending = false } = {}) {
    return `<button class="ts-sw${md ? ' md' : ''}${pending ? ' pend' : ''}" role="switch" aria-checked="${on}" aria-label="${label}" data-ts="${data}"><i></i></button>`;
  }
  // The approve popover (J2, small): title, at most one line, Now → After, Exact change folded, Cancel · Approve.
  function approve(m, p, side = 'r') {
    const d = describe(m, p);
    return `<div class="ts-ap ts-${side}" role="dialog" aria-label="${d.title}"><b class="t">${d.title}</b>${d.line ? `<span class="ln${d.warn ? ' w' : ''}">${d.line}</span>` : ''}
      <div class="na"><span>Now</span><span>${d.now}</span><span>After</span><span>${d.after}</span></div>
      <details class="ex"><summary>Exact change</summary><pre>${d.exact}</pre></details>
      <div class="acts"><button class="btn sm" data-tsa="cancel">Cancel</button><button class="btn sm pri" data-tsa="ok" title="macOS asks for you next · off macOS this opens Terminal">Approve</button></div></div>`;
  }
  // One switch with its popover anchored to it.
  function cell(m, scope, k, pend, { md = false, label = false, side = 'r' } = {}) {
    const name = KEYS.find(([x]) => x === k)[1];
    const who = scope === 'def' ? 'defaults' : acct(m, scope).name;
    const p = same(pend, scope, k);
    return `<span class="ts-cell">${label ? `<span class="lb">${name}</span>` : ''}${sw(onOf(m, scope)[k], `${name} · ${who}`, `${scope}:${k}`, { md, pending: p })}${p ? approve(m, pend, side) : ''}</span>`;
  }
  // The three switches of one account (or the defaults), in a row.
  function trio(m, scope, pend, { label = false, side = 'r' } = {}) {
    return `<span class="ts-trio${label ? ' lab' : ''}">${KEYS.map(([k]) => cell(m, scope, k, pend, { label, side })).join('')}</span>`;
  }
  const heads = () => `<span class="ts-heads" aria-hidden="true">${KEYS.map(([, n]) => `<span>${n}</span>`).join('')}</span>`;
  const FP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 10a2 2 0 0 0-2 2c0 1.02-.1 2.51-.26 4"/><path d="M14 13.12c0 2.38 0 6.38-1 8.88"/><path d="M17.29 21.02c.12-.6.43-2.3.5-3.02"/><path d="M2 12a10 10 0 0 1 18-6"/><path d="M2 16h.01"/><path d="M21.8 16c.2-2 .131-5.354 0-6"/><path d="M5 19.5C5.5 18 6 15 6 12a6 6 0 0 1 .34-2"/><path d="M8.65 22c.21-.66.45-1.32.57-2"/><path d="M9 6.8a6 6 0 0 1 9 5.2v2"/></svg>';
  // macOS's own prompt for the device's owner (Touch ID or the login password), with words the app's native side builds.
  function mac(m, p) {
    const d = describe(m, p);
    return `<div class="ts-mscrim"><div class="ts-mac" role="dialog" aria-modal="true" aria-label="macOS asks for you">
      <span class="ic">AC<i>🔒</i></span><b>Agent Comms</b><span>Agent Comms is trying to ${d.reason}.</span><span class="s">Touch ID or enter your password to allow this.</span>
      <button class="fp" data-tsm="ok" aria-label="Touch ID" title="On the board, click to pretend Touch ID matched">${FP}</button>
      <button class="mb" data-tsm="ok">Use Password…</button><button class="mb" data-tsm="cancel">Cancel</button></div></div>`;
  }

  window.TS1 = { KEYS, WORDS, ICONS, seed, acct, vals, defOn, onOf, tag, tagOf, differs, followers, toggle, reset, look, commit, describe, sw, cell, trio, heads, approve, mac };
})();
