init(props) {
return { sec: props.sec || 'all', show: 'all', threads: props.threads !== false, q: '', openT: { t1: true } };
}
msgs() {
// st: waiting | handled | unseen | untaken | back. Every name and address is made up.
return [
{ t: 't1', ws: 'acme', acct: 'acme/gmail', ch: 'Gmail', title: 'Invoice 2291 for October', where: 'acme/gmail', from: 'Mira Stone', text: 'Hi Sam, attached is the October invoice. Could you confirm the PO number before Friday?', at: '09:41', st: 'waiting' },
{ t: 't1', ws: 'acme', acct: 'acme/gmail', ch: 'Gmail', title: 'Invoice 2291 for October', where: 'acme/gmail', from: 'You, through an agent', text: 'Thanks Mira, the PO is 4471. We will pay it this week.', at: 'Yesterday', st: 'handled' },
{ t: 't1', ws: 'acme', acct: 'acme/gmail', ch: 'Gmail', title: 'Invoice 2291 for October', where: 'acme/gmail', from: 'Mira Stone', text: 'Quick heads-up that the October invoice is on its way.', at: 'Yesterday', st: 'handled' },
{ t: 't2', ws: 'acme', acct: 'acme/slack', ch: 'Slack', title: 'The login page is slow today', where: 'acme/slack · #support', from: 'Jo Park', text: 'Same here, since this morning.', at: '09:20', st: 'unseen' },
{ t: 't2', ws: 'acme', acct: 'acme/slack', ch: 'Slack', title: 'The login page is slow today', where: 'acme/slack · #support', from: 'Tom Reed', text: 'Can someone look at the login page? It takes ten seconds to load for me.', at: '09:12', st: 'waiting' },
{ t: 't3', ws: 'acme', acct: 'acme/slack', ch: 'Slack', title: 'The export button does nothing', where: 'acme/slack · direct message', from: 'Tom Reed', text: 'The export button on the billing page does nothing when I click it.', at: 'Yesterday', st: 'untaken' },
{ t: 't4', ws: 'acme', acct: 'acme/gmail', ch: 'Gmail', title: 'Could you send the signed copy?', where: 'acme/gmail', from: 'Lena Moss', text: 'Could you send the signed copy of the agreement when you have a moment?', at: 'Monday', st: 'handled' },
{ t: 't4', ws: 'acme', acct: 'acme/gmail', ch: 'Gmail', title: 'Could you send the signed copy?', where: 'acme/gmail', from: 'You, through an agent', text: 'Here it is, signed. Let me know if anything is missing.', at: 'Monday', st: 'handled' },
{ t: 't5', ws: 'acme', acct: 'acme/gmail', ch: 'Gmail', title: 'Your receipt from Example Cloud', where: 'acme/gmail', from: 'Receipts', text: 'Your receipt for November: 1 seat, paid by card ending 0000.', at: 'Monday', st: 'unseen' },
{ t: 't6', ws: 'northwind', acct: 'northwind/gmail', ch: 'Gmail', title: 'The third-quarter report is ready', where: 'northwind/gmail', from: 'Ana Field', text: 'The third-quarter report is ready for review. The summary is on page two.', at: '08:55', st: 'waiting' },
{ t: 't6', ws: 'northwind', acct: 'northwind/gmail', ch: 'Gmail', title: 'The third-quarter report is ready', where: 'northwind/gmail', from: 'Ana Field', text: 'Draft attached, final version tomorrow.', at: 'Yesterday', st: 'handled' },
{ t: 't7', ws: 'northwind', acct: 'northwind/slack', ch: 'Slack', title: 'Can we move the review to Thursday?', where: 'northwind/slack · direct message', from: 'Ben Lowe', text: 'Can we move the review to Thursday? Wednesday is packed.', at: 'Monday', st: 'back' },
{ t: 't8', ws: 'personal', acct: 'personal/gmail', ch: 'Gmail', title: 'Dinner on Saturday?', where: 'personal/gmail', from: 'Noor Hale', text: 'Are you free for dinner on Saturday? Thinking of the new place on the corner.', at: 'Tuesday', st: 'unseen' }
];
}
mark(m) { return this.state.curWs === 'all' ? this.wsMeta(m.ws) : { ini: m.ch === 'Gmail' ? 'G' : 'S', tone: 'w-per' }; }
vals() {
const s = this.state;
const CHIP = { waiting: ['Waiting for you', 'c-warn'], handled: ['Handled by an agent', 'c-ok'], unseen: ['No agent has seen', 'c-n'], untaken: ['Nobody took it', 'c-warn'], back: ['Handed back', 'c-n'] };
const inWs = this.msgs().filter((m) => this.isIn(m.ws));
const acc = this.accounts().filter((a) => this.isIn(a.ws));
const count = (f) => inWs.filter(f).length;
const chans = ['Gmail', 'Slack'].filter((c) => acc.some((a) => a.ch === c));
const groups = [
{ items: [{ id: 'all', name: 'All messages', num: inWs.length }] },
{ cap: 'Channel', items: chans.map((c) => ({ id: 'ch:' + c, name: c, num: count((m) => m.ch === c) })) },
{ cap: 'Account', items: acc.map((a) => ({ id: 'acc:' + a.id, name: a.id, num: count((m) => m.acct === a.id), numCls: inWs.some((m) => m.acct === a.id && m.st === 'waiting') ? 'warn' : '' })) }];
const go = (id) => this.setState({ sec: id, said: '' });
const bySec = (m) => s.sec === 'all' || (s.sec.startsWith('ch:') && m.ch === s.sec.slice(3)) || (s.sec.startsWith('acc:') && m.acct === s.sec.slice(4));
const q = (s.q || '').trim().toLowerCase();
const byQ = (m) => !q || (m.from + ' ' + m.title + ' ' + m.text).toLowerCase().includes(q);
const base = inWs.filter(bySec).filter(byQ);
const SHOWS = [['all', 'All'], ['waiting', 'Waiting for you'], ['handled', 'Handled by an agent'], ['unseen', 'No agent has seen'], ['untaken', 'Nobody took it'], ['back', 'Handed back']];
const shown = base.filter((m) => s.show === 'all' || m.st === s.show);
const open = (m) => this.say('Here the message from ' + m.from + ' opens: its text, who has it, and what happened to it.');
const ids = []; shown.forEach((m) => { if (!ids.includes(m.t)) ids.push(m.t); });
const threadRows = ids.map((id) => {
const all = base.filter((m) => m.t === id); const vis = shown.filter((m) => m.t === id);
const first = all[0]; const w = this.mark(first);
const st = all.some((m) => m.st === 'waiting') ? 'waiting' : all.some((m) => m.st === 'untaken') ? 'untaken' : first.st;
const isOpen = !!s.openT[id];
const people = []; all.forEach((m) => { const n = m.from.startsWith('You') ? 'you' : m.from; if (!people.includes(n)) people.push(n); });
return { title: first.title, where: first.where, people: people.join(', '), n: all.length, at: first.at, ini: w.ini, tone: w.tone, chip: CHIP[st][0], chipCls: CHIP[st][1], open: isOpen, caret: isOpen ? '▴' : '▾',
toggle: () => this.setState({ openT: Object.assign({}, s.openT, { [id]: !isOpen }) }),
msgs: (s.show === 'all' ? all : vis).map((m) => ({ from: m.from, at: m.at, text: m.text, chip: CHIP[m.st][0], chipCls: CHIP[m.st][1], open: open(m) })) };
});
const here = groups.flatMap((g) => g.items).find((i) => i.id === s.sec);
const filterWords = [s.sec !== 'all' && here ? 'From ' + here.name : '', q ? 'matching “' + s.q.trim() + '”' : ''].filter(Boolean).join(', ');
return Object.assign({
railGroups: this.railOf(groups, s.sec, go), railFoot: s.curWs === 'all' ? 'Every workspace' : 'Only ' + this.wsMeta(s.curWs).name + '’s accounts. Pick All workspaces at the top for every one.',
askPast: this.say('Here Ask about past messages opens: a question about what Search on this Mac kept.'),
q: s.q, setQ: (e) => this.setState({ q: e.target.value }),
threads: s.threads, flat: !s.threads, threadsOn: s.threads ? 'on' : '', flipThreads: () => this.setState({ threads: !s.threads }),
shows: SHOWS.filter((t) => t[0] === 'all' || base.some((m) => m.st === t[0])).map((t) => ({ name: t[1], n: t[0] === 'all' ? base.length : base.filter((m) => m.st === t[0]).length, on: s.show === t[0], cls: s.show === t[0] ? 'on' : '', pick: () => this.setState({ show: t[0] }) })),
filterWords: filterWords, clearAll: () => this.setState({ sec: 'all', q: '', show: 'all' }),
none: shown.length === 0, noneWords: q ? 'No message here matches “' + s.q.trim() + '”.' : 'No message here yet.',
threadRows: threadRows,
flatRows: shown.map((m) => { const w = this.mark(m); return { from: m.from, where: m.where + ' · ' + m.title, text: m.text, at: m.at, ini: w.ini, tone: w.tone, chip: CHIP[m.st][0], chipCls: CHIP[m.st][1], open: open(m) }; }),
threadNote: s.threads ? shown.length + ' messages in ' + threadRows.length + ' threads. A thread is one email thread, or one Slack thread with its replies.' : shown.length + ' messages, newest first.'
}, this.railMenu(groups, s.sec, go));
}
