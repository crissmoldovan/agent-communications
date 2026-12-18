init(props) {
return { sec: props.sec || 'all', show: 'all', q: '', sort: 'last', filled: props.filled === true };
}
people() {
// Every name, address and handle is made up. `filled` people appear once the past 30 days are filled in.
return [
{ name: 'Mira Stone', ini: 'MS', handles: 'mira@stone.example', accts: ['acme/gmail'], n: 3, last: '09:41', order: 1, outside: true, waiting: true },
{ name: 'Tom Reed', ini: 'TR', handles: 'tom@acme.example · @tom on Slack', accts: ['acme/gmail', 'acme/slack'], n: 4, last: '09:12', order: 2, outside: false, waiting: true },
{ name: 'Ana Field', ini: 'AF', handles: 'ana@field.example', accts: ['northwind/gmail'], n: 2, last: '08:55', order: 3, outside: true, waiting: true },
{ name: 'Ben Lowe', ini: 'BL', handles: '@ben on Slack', accts: ['northwind/slack'], n: 1, last: 'Monday', order: 6, outside: false, waiting: false },
{ name: 'Jo Park', ini: 'JP', handles: '@jo on Slack', accts: ['acme/slack'], n: 2, last: '09:20', order: 4, outside: false, waiting: false, filled: true },
{ name: 'Lena Moss', ini: 'LM', handles: 'lena@moss.example', accts: ['acme/gmail'], n: 2, last: 'Monday', order: 5, outside: true, waiting: false, filled: true },
{ name: 'Noor Hale', ini: 'NH', handles: 'noor@hale.example', accts: ['personal/gmail'], n: 1, last: 'Tuesday', order: 7, outside: true, waiting: false, filled: true },
{ name: 'Sam Holt', ini: 'SH', handles: 'sam.holt@holt.example', accts: ['northwind/gmail'], n: 5, last: 'Last week', order: 8, outside: true, waiting: false, filled: true }
];
}
vals() {
const s = this.state;
const wsOf = (id) => id.split('/')[0];
const everyone = this.people().filter((p) => s.filled || !p.filled);
const inWs = everyone.filter((p) => p.accts.some((a) => this.isIn(wsOf(a))));
const acc = this.accounts().filter((a) => this.isIn(a.ws));
const chOf = (id) => (id.endsWith('/slack') ? 'Slack' : 'Gmail');
const count = (f) => inWs.filter(f).length;
const chans = ['Gmail', 'Slack'].filter((c) => acc.some((a) => a.ch === c));
const groups = [
{ items: [{ id: 'all', name: 'Everyone', num: inWs.length }] },
{ cap: 'Channel', items: chans.map((c) => ({ id: 'ch:' + c, name: c, num: count((p) => p.accts.some((a) => chOf(a) === c && this.isIn(wsOf(a)))) })) },
{ cap: 'Account', items: acc.map((a) => ({ id: 'acc:' + a.id, name: a.id, num: count((p) => p.accts.includes(a.id)) })) }];
const go = (id) => this.setState({ sec: id, said: '' });
const bySec = (p) => s.sec === 'all' || (s.sec.startsWith('ch:') && p.accts.some((a) => chOf(a) === s.sec.slice(3) && this.isIn(wsOf(a)))) || (s.sec.startsWith('acc:') && p.accts.includes(s.sec.slice(4)));
const q = (s.q || '').trim().toLowerCase();
const byQ = (p) => !q || (p.name + ' ' + p.handles).toLowerCase().includes(q);
const base = inWs.filter(bySec).filter(byQ);
const SHOWS = [['all', 'All'], ['waiting', 'Waiting for you'], ['outside', 'From outside']];
const shown = base.filter((p) => s.show === 'all' || (s.show === 'waiting' ? p.waiting : p.outside));
const SORT = { last: (a, b) => a.order - b.order, most: (a, b) => b.n - a.n, name: (a, b) => a.name.localeCompare(b.name) };
const rows = shown.slice().sort(SORT[s.sort]);
return Object.assign({
railGroups: this.railOf(groups, s.sec, go), railFoot: s.curWs === 'all' ? 'Every workspace' : 'Only people who wrote to ' + this.wsMeta(s.curWs).name + '’s accounts.',
keptWords: inWs.length + (inWs.length === 1 ? ' person' : ' people') + (s.curWs === 'all' ? '' : ' in ' + this.wsMeta(s.curWs).name) + ', from ' + (s.filled ? 'the messages Search has kept, including the past 30 days.' : 'the 10 messages Search has kept since you switched it on, on 11 Nov.'),
whyFew: () => this.setState({ info: true }), fillWord: s.filled ? 'Filled from the past 30 days' : 'Fill from the past 30 days…', notFilled: !s.filled,
fill: () => this.setState(s.filled ? { said: 'Already filled from the past 30 days.' } : { filled: true, said: 'Here it would first show the change and ask you: each message agents read in the past 30 days, read again from Gmail or Slack and kept. Shown as if you said yes.' }),
q: s.q, setQ: (e) => this.setState({ q: e.target.value }),
sorts: [['last', 'Wrote last'], ['most', 'Most messages'], ['name', 'Name, A to Z']].map((o) => ({ id: o[0], name: o[1], on: s.sort === o[0] })),
setSort: (e) => this.setState({ sort: e.target.value }),
shows: SHOWS.map((t) => ({ name: t[1], n: base.filter((p) => t[0] === 'all' || (t[0] === 'waiting' ? p.waiting : p.outside)).length, on: s.show === t[0], cls: s.show === t[0] ? 'on' : '', pick: () => this.setState({ show: t[0] }) })),
none: rows.length === 0, some: rows.length > 0,
noneWords: q ? 'Nobody here matches “' + s.q.trim() + '”.' : 'Nobody here yet. People show up once an agent reads a message from them.',
rows: rows.map((p) => ({ name: p.name, ini: p.ini, handles: p.handles, outside: p.outside, where: p.accts.filter((a) => this.isIn(wsOf(a))), facts: p.n + (p.n === 1 ? ' message' : ' messages') + ' · last wrote ' + p.last,
open: this.say('Here ' + p.name + '’s page opens: what they asked, what was done, and Join or Separate.') }))
}, this.railMenu(groups, s.sec, go));
}
