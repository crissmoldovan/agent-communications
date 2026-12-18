// The Automations boards' shared parts (prototype only, nothing here is built; names are made up): the State switch,
// a small canvas that draws a workflow at a readable zoom, and the workflows the boards show. Loaded after shell.js.
(function () {
  const AU = (window.AU = {});
  const params = new URLSearchParams(location.search);

  /** Draws the frame with a State switch, then the state the address names (`?state=`), else the first. */
  AU.boot = function ({ board, title, active, note, states, render, fixed = true, folded, rail, ws, cogDot }) {
    const asked = params.get('state');
    const initial = states.some(([k]) => k === asked) ? asked : states[0][0];
    const extra = `<label class="au-statepick">State <select id="au-state">${states
      .map(([k, n]) => `<option value="${k}" ${k === initial ? 'selected' : ''}>${n}</option>`)
      .join('')}</select></label>`;
    let kept = null;
    try { kept = localStorage.getItem('proto-folded'); } catch {}
    window.frame({ board, title, active, note, extra, folded, rail, ws, cogDot });
    // A board that folds the sidebar for itself leaves the other boards' fold as it was.
    if (folded !== undefined) {
      try { if (kept === null) localStorage.removeItem('proto-folded'); else localStorage.setItem('proto-folded', kept); } catch {}
    }
    if (fixed) document.body.classList.add('au-fixed');
    const sel = document.getElementById('au-state');
    AU.go = (k) => {
      AU.state = k;
      sel.value = k;
      const u = new URL(location.href);
      u.searchParams.set('state', k);
      history.replaceState(null, '', u);
      render(k);
    };
    sel.addEventListener('change', () => AU.go(sel.value));
    AU.state = initial;
    render(initial);
  };

  AU.main = () => document.getElementById('main');
  AU.dot = (tone, word) => `<span class="au-s"><span class="au-d ${tone}"></span>${word}</span>`;

  /** A canvas with its zoom buttons and a small map; `AU.flow` fills it. */
  AU.canvas = (id) => `<div class="au-cwrap"><div class="au-canvas" id="${id}"></div>
    <div class="au-cc"><button class="au-ib" title="Zoom in">+</button><button class="au-ib" title="Zoom out">−</button><button class="au-ib" title="Show the whole workflow">⤢</button></div>
    <div class="au-mini" id="${id}-mini" aria-hidden="true"></div></div>`;

  /**
   * Draws `def` into the canvas `id` at 100%: boxes with their outcomes along their foot, wires from each outcome to the
   * step it leads to. `o.states` marks steps (lit, dim, cur, fail, chg, new, warnring), `o.lit` the wires taken
   * ("from>to"), `o.badges` a word over a box, `o.sel` the selected step, `o.onNode` a click, `o.show` the steps to scroll
   * into view.
   */
  AU.flow = function (id, def, o = {}) {
    const host = document.getElementById(id);
    if (!host) return;
    const W = def.w || 200;
    const P = def.pitch || 96;
    const st = o.states || {};
    const lit = new Set(o.lit || []);
    const litOut = o.litOut || {};
    const nodes = Object.entries(def.nodes);
    const html = nodes
      .map(([k, n]) => {
        const x = def.cols[n.c];
        const y = 16 + n.r * P;
        const cls = [st[k] || (o.dimRest ? 'dim' : ''), o.sel === k ? 'sel' : ''].join(' ');
        const badge = o.badges && o.badges[k] ? `<span class="bdg">${o.badges[k]}</span>` : '';
        const outs = n.outs && n.outs.length
          ? `<div class="o">${n.outs.map((x2) => `<span class="${litOut[k] === x2 ? 'lit' : ''}">${x2}</span>`).join('')}</div>`
          : '';
        return `<button class="au-n ${cls}" data-n="${k}" style="left:${x}px;top:${y}px;width:${W}px">${badge}<div class="t"><i>${n.ic || '·'}</i>${n.t}</div><div class="sb">${n.sb || ''}</div>${outs}</button>`;
      })
      .join('');
    host.innerHTML = `<div class="au-flow" id="${id}-flow"><svg id="${id}-svg"></svg>${html}</div>`;
    const flow = document.getElementById(`${id}-flow`);
    const box = (k) => flow.querySelector(`[data-n="${k}"]`);
    let maxX = 0;
    let maxY = 0;
    nodes.forEach(([k]) => {
      const b = box(k);
      maxX = Math.max(maxX, b.offsetLeft + b.offsetWidth);
      maxY = Math.max(maxY, b.offsetTop + b.offsetHeight);
    });
    flow.style.width = `${maxX + 28}px`;
    flow.style.height = `${maxY + 28}px`;
    const svg = document.getElementById(`${id}-svg`);
    svg.setAttribute('width', maxX + 28);
    svg.setAttribute('height', maxY + 28);
    svg.innerHTML = (def.edges || [])
      .map(([a, out, b, lane]) => {
        const s = box(a);
        const t = box(b);
        const outs = def.nodes[a].outs || [];
        const i = outs.indexOf(out);
        const sx = s.offsetLeft + (i >= 0 ? ((i + 0.5) * s.offsetWidth) / outs.length : s.offsetWidth / 2);
        const sy = s.offsetTop + s.offsetHeight;
        const tx = t.offsetLeft + t.offsetWidth / 2;
        const ty = t.offsetTop;
        const d = lane !== undefined
          ? `M${sx} ${sy} V${sy + 12} H${lane} V${ty - 14} H${tx} V${ty}`
          : (() => { const dy = Math.max(24, (ty - sy) / 2); return `M${sx} ${sy} C${sx} ${sy + dy},${tx} ${ty - dy},${tx} ${ty}`; })();
        const key = `${a}>${b}`;
        const cls = lit.has(key) ? 'lit' : o.dimRest ? 'dim' : '';
        return `<path class="${cls}" d="${d}" stroke-linejoin="round"/>`;
      })
      .join('');
    flow.querySelectorAll('.au-n').forEach((b) => b.addEventListener('click', (e) => { e.stopPropagation(); if (o.onNode) o.onNode(b.dataset.n, b); }));
    // The small map: every box, the lit ones in the accent, and what the canvas shows.
    const mini = document.getElementById(`${id}-mini`);
    if (mini) {
      const sx = 96 / (maxX + 28);
      const sy = 120 / (maxY + 28);
      const sc = Math.min(sx, sy);
      const rects = nodes.map(([k]) => {
        const b = box(k);
        const c = st[k] === 'lit' || st[k] === 'cur' || st[k] === 'fail' ? 'lit' : '';
        return `<i class="${c}" style="left:${b.offsetLeft * sc + 4}px;top:${b.offsetTop * sc + 4}px;width:${b.offsetWidth * sc}px;height:${Math.max(3, b.offsetHeight * sc)}px"></i>`;
      });
      const view = () => `<b style="left:${host.scrollLeft * sc + 4}px;top:${host.scrollTop * sc + 4}px;width:${host.clientWidth * sc}px;height:${host.clientHeight * sc}px"></b>`;
      const draw = () => { mini.innerHTML = rects.join('') + view(); };
      host.onscroll = draw;
      draw();
    }
    if (o.show && o.show.length) {
      const bs = o.show.map(box);
      const top = Math.min(...bs.map((b) => b.offsetTop));
      const left = Math.min(...bs.map((b) => b.offsetLeft));
      const right = Math.max(...bs.map((b) => b.offsetLeft + b.offsetWidth));
      host.scrollTop = Math.max(0, top - 24);
      host.scrollLeft = right - left + 48 > host.clientWidth ? Math.max(0, left - 16) : Math.max(0, (left + right) / 2 - host.clientWidth / 2);
      if (mini) host.onscroll();
    }
    return { box, flow };
  };

  /** A popover beside a box, inside the canvas. */
  AU.pop = function (canvasId, k, html) {
    const host = document.getElementById(canvasId);
    const flow = document.getElementById(`${canvasId}-flow`);
    flow.querySelectorAll('.au-pop').forEach((p) => p.remove());
    if (!k) return;
    const b = flow.querySelector(`[data-n="${k}"]`);
    const left = b.offsetLeft + b.offsetWidth + 12 + 260 < flow.offsetWidth + 60 ? b.offsetLeft + b.offsetWidth + 12 : Math.max(8, b.offsetLeft - 272);
    flow.insertAdjacentHTML('beforeend', `<div class="au-pop" style="left:${left}px;top:${b.offsetTop}px">${html}</div>`);
    host.onclick = () => AU.pop(canvasId, null);
  };

  /** The owner's workflow (the spec's example), as client-asks draws it. */
  AU.CLIENT_ASKS = {
    cols: [28, 248, 468],
    nodes: {
      when: { c: 1, r: 0, ic: '▸', t: 'When', sb: 'Slack · #client-acme' },
      which: { c: 1, r: 1, ic: '≡', t: 'Which messages', sb: 'it has text' },
      judge: { c: 1, r: 2, ic: '?', t: 'Ask a judge', sb: 'Jev: is this a change request?', outs: ['yes', 'no', 'unsure'] },
      route: { c: 1, r: 3, ic: '⋔', t: 'Which project?', sb: 'acme-site or billing, by its hints', outs: ['a project', 'none'] },
      issue: { c: 1, r: 4, ic: '◇', t: 'Create a Linear issue', sb: 'in ACME, assigned to you', outs: ['done', 'failed'] },
      find: { c: 1, r: 5, ic: '○', t: 'Find a session', sb: 'in acme-site · Claude Code', outs: ['idle', 'busy', 'none'] },
      free: { c: 0, r: 6, ic: '◷', t: 'Wait for a free session', sb: 'up to 2 hours', outs: ['free', 'timed out'] },
      other: { c: 2, r: 6, ic: '○', t: 'Find an idle session', sb: 'in acme-site', outs: ['idle', 'none'] },
      tree: { c: 2, r: 7, ic: '⑂', t: 'Make a worktree', sb: 'of acme-site', outs: ['made'] },
      start: { c: 2, r: 8, ic: '▷', t: 'Start a session', sb: 'in the new worktree', outs: ['started'] },
      give: { c: 1, r: 9, ic: '→', t: 'Deliver to the session', sb: 'the message and the issue', outs: ['done'] },
      turn: { c: 1, r: 10, ic: '◷', t: 'Wait for the turn to end', sb: 'up to 1 day', outs: ['done', 'timed out'] },
      close: { c: 1, r: 11, ic: '✓', t: 'Close the Linear issue', sb: "with the session's summary" },
      tell: { c: 0, r: 11, ic: '!', t: 'Notify me', sb: '“A client ask needs you”' },
    },
    edges: [
      ['when', null, 'which'],
      ['which', null, 'judge'],
      ['judge', 'yes', 'route'],
      ['route', 'a project', 'issue'],
      ['route', 'none', 'tell', 10],
      ['issue', 'done', 'find'],
      ['issue', 'failed', 'tell', 10],
      ['find', 'idle', 'give'],
      ['find', 'busy', 'free'],
      ['find', 'none', 'other'],
      ['free', 'free', 'give'],
      ['free', 'timed out', 'tell'],
      ['other', 'idle', 'give', 458],
      ['other', 'none', 'tree'],
      ['tree', 'made', 'start'],
      ['start', 'started', 'give'],
      ['give', 'done', 'turn'],
      ['turn', 'done', 'close'],
      ['turn', 'timed out', 'tell'],
    ],
  };

  /** The words each step of client-asks says when it is pressed: its sentence, in full. */
  AU.SENTENCES = {
    when: 'When a message is posted in #client-acme, in Acme’s Slack.',
    which: 'Only messages that have text.',
    judge: 'Jev, through OpenRouter, answers “Is this a change request?”, looking at the sender and the text. Yes when it is fairly sure.',
    route: 'Chooses acme-site or billing by their hints (the sender’s domain), then by asking Jev.',
    issue: 'Creates an issue in Linear, team ACME, titled “Dana Whitfield asks about acme-site”, assigned to you.',
    find: 'Looks for a Claude Code session in the project Which project? chose.',
    free: 'Waits up to 2 hours for that session to finish what it is doing.',
    other: 'Looks for another session in acme-site that is free.',
    tree: 'Makes a worktree of acme-site for a new session.',
    start: 'Starts a Claude Code session in the new worktree.',
    give: 'Hands the session the message and the issue, with “Do what they ask, on a branch of its own. Don’t push.”',
    turn: 'Waits up to a day for the session’s turn to end.',
    close: 'Closes the issue with the session’s summary.',
    tell: 'Tells you “A client ask needs you”, here and on your phone.',
  };

  /** A straight line: deploy-alerts, which nobody has switched on yet. */
  AU.DEPLOY = {
    cols: [140],
    nodes: {
      when: { c: 0, r: 0, ic: '▸', t: 'When', sb: 'new mail in acme/gmail’s inbox' },
      which: { c: 0, r: 1, ic: '≡', t: 'Which messages', sb: 'from alerts@ops.example' },
      hook: { c: 0, r: 2, ic: '↗', t: 'Send to a webhook', sb: 'hooks.ops.example, signed' },
    },
    edges: [['when', null, 'which'], ['which', null, 'hook']],
  };

  /** What Describe it drafted from Noor's words, before its question is answered. */
  AU.DRAFT = {
    cols: [28],
    nodes: {
      when: { c: 0, r: 0, ic: '▸', t: 'When', sb: 'Slack · #client-acme' },
      judge: { c: 0, r: 1, ic: '?', t: 'Ask a judge', sb: 'Jev: is this a change request?', outs: ['yes', 'no'] },
      route: { c: 0, r: 2, ic: '⋔', t: 'Which project?', sb: 'acme-site or billing', outs: ['a project', 'none'] },
      issue: { c: 0, r: 3, ic: '◇', t: 'Create a Linear issue', sb: 'team: waiting for your answer', outs: ['done'] },
      find: { c: 0, r: 4, ic: '○', t: 'Find a session', sb: 'in the project · Claude Code', outs: ['idle', 'busy'] },
      give: { c: 0, r: 5, ic: '→', t: 'Deliver to the session', sb: 'the message and the issue' },
    },
    edges: [['when', null, 'judge'], ['judge', 'yes', 'route'], ['route', 'a project', 'issue'], ['issue', 'done', 'find'], ['find', 'idle', 'give']],
  };
})();
