init(props) {
return { sec: props.sec || 'accounts', menu: '', done: {}, jobPick: {} };
}
tell(words) { return () => this.setState({ said: words, menu: '' }); }
// One row of a list: its ⋯ menu opens under it, and only one menu is open at a time.
row(key, o) { const on = this.state.menu === key; return Object.assign({ share: '', fix: '', fixIt: null, act: 'Open ›', menu: true, items: [] }, o, { on: on, toggle: () => this.setState({ menu: on ? '' : key }) }); }
aiAll() { return [
{ id: 'claude', tile: 'C', name: 'Claude on this Mac', sub: 'Subscription', chip: 'Signed in', in: ['acme', 'personal'] },
{ id: 'openrouter', tile: 'O', name: 'OpenRouter', sub: 'Key', chip: 'Key added', in: ['acme', 'northwind'] },
{ id: 'ollama', tile: 'O', name: 'Ollama on this Mac', sub: 'Runs here', chip: 'Ready', in: [] }]; }
// What a workspace holds. Personal was made by hand and has two things left; doing one on this board ticks it off.
wsData(id) {
const done = this.state.done;
const D = {
acme: { sub: 'From a profile', prof: 'ok', lin: [['acme Linear', 'Sees the teams Product and Support'], ['acme Labs Linear', 'Sees the team Research']], left: [] },
northwind: { sub: 'From a profile', prof: 'warn', lin: [['northwind Linear', 'Sees the teams Reports and Delivery']], left: [] },
personal: { sub: 'Made by hand', prof: '', lin: done.linear ? [['Personal Linear', 'Sees the team Home']] : [],
left: [['judge', 'Pick an AI account for Judging', 'Until then, a workflow that needs a judge can’t be approved', 'Enable one…'], ['linear', 'Connect Linear', 'So agents can add issues from Personal', 'Connect Linear…']].filter((l) => !done[l[0]]) }
}[id];
D.ai = this.aiAll().filter((a) => a.in.includes(id) || (id === 'personal' && a.id === 'ollama' && done.judge));
D.acc = this.accounts().filter((a) => a.ws === id);
D.needs = D.acc.filter((a) => a.id === 'northwind/slack').length + (D.prof === 'warn' ? 1 : 0);
return D;
}
vals() {
const s = this.state;
const one = s.curWs !== 'all';
const ws = one ? s.curWs : 'acme';
const name = this.wsMeta(ws).name;
const D = this.wsData(ws);
const aiIds = D.ai.map((a) => a.id);
const JOBS = [['judging', 'Judging', 'Answers a workflow’s yes or no about a message', ['openrouter', 'ollama']], ['describe', 'Describe it', 'Turns your words into a workflow', ['claude', 'openrouter']], ['analyse', 'Analyse', 'Suggests how to improve a workflow', ['claude', 'openrouter']]];
const enableAi = this.tell('Here you would tick from this Mac’s AI accounts not yet available in ' + name + '.');
const jobRows = JOBS.map((j) => {
const opts = j[3].filter((id) => aiIds.includes(id)); const want = s.jobPick[ws + j[0]]; const cur = opts.includes(want) ? want : opts[0];
return { name: j[1], sub: j[2], has: opts.length > 0, none: opts.length === 0, enable: enableAi,
opts: opts.map((id) => ({ name: D.ai.find((a) => a.id === id).name, on: id === cur, cls: id === cur ? 'on' : '', pick: () => this.setState({ jobPick: Object.assign({}, s.jobPick, { [ws + j[0]]: id }) }) })) };
});
const groups = [{ items: (D.left.length ? [{ id: 'setup', name: 'Set up', num: D.left.length, numCls: 'warn' }] : []).concat([
{ id: 'accounts', name: 'Accounts', num: D.acc.length },
{ id: 'linear', name: 'Linear', hint: D.lin.length ? D.lin.length + ' connected' : 'None' },
{ id: 'ai', name: 'AI accounts', num: D.ai.length },
{ id: 'jobs', name: 'What each job uses', dot: jobRows.some((j) => j.none) ? 'warn' : '' }]) },
{ items: [{ id: 'profile', name: 'Profile', hint: { ok: 'Up to date', warn: 'Changed', '': 'None' }[D.prof], hintCls: D.prof }] }];
const ids = groups[0].items.concat(groups[1].items).map((i) => i.id);
const sec = ids.includes(s.sec) ? s.sec : 'accounts';
const go = (id) => this.setState({ sec: id, said: '', menu: '' });
const PROF = { ok: ['Up to date', 'c-ok', 'This Mac matches the copy you approved', 'Checked today at 09:12', 'Check again', '', 'Checked just now: it still matches.'],
warn: ['The file has changed', 'c-warn', name + '-profile.json is not the copy you approved', 'Nothing here changes until you agree', 'Review it…', 'p', 'Here a sheet would show what is different, then ask you to use it or keep yours.'],
'': ['No profile', 'c-n', 'No profile', name + ' was made by hand', 'Add a profile…', '', 'Here you would pick the file your organisation gave you, and see what it brings first.'] }[D.prof];
const stops = this.tell('Here it would first show which workflows stop, then ask.');
const accRows = D.acc.map((a) => { const bad = a.id === 'northwind/slack';
return this.row(a.id, { tile: a.ch[0], name: a.id, sub: a.who, chip: bad ? 'Sign in again' : 'Working', cls: bad ? 'c-warn' : 'c-ok', fix: bad ? 'Sign in again…' : '', fixIt: this.tell('Here the Slack sign-in would open in your browser.'),
open: this.tell('Here ' + a.id + ' would open: how it stands, and what agents may do there.'),
items: [{ name: 'Rename…', cls: '', pick: this.tell('Here you could give ' + a.id + ' a name of your own.') }, { name: 'Disconnect…', cls: 'dg', pick: stops }] }); });
const linRows = D.lin.length ? D.lin.map((l) => this.row(l[0], { tile: 'L', name: l[0], sub: l[1], chip: 'Connected', cls: 'c-ok', act: 'Change teams…', open: this.tell('Here you would tick the Linear teams agents may see.'), items: [{ name: 'Disconnect…', cls: 'dg', pick: stops }] }))
: [this.row('nolin', { tile: 'L', name: 'Linear', sub: 'Nothing connected', chip: 'Not connected', cls: 'c-n', act: 'Connect Linear…', open: this.tell('Here Linear’s sign-in would open.'), menu: false })];
const aiRows = D.ai.map((a) => { const also = this.spaces().filter((w) => w.id !== ws && a.in.includes(w.id)).map((w) => w.name);
return this.row(a.id, { tile: a.tile, name: a.name, sub: a.sub, chip: a.chip, cls: 'c-ok', share: also.length ? 'Also in ' + also.join(', ') : '', open: this.tell('Here AI accounts would open at ' + a.name + '.'),
items: [{ name: 'Where it may be used…', cls: '', pick: this.tell('Here you would tick the workspaces that may use ' + a.name + '.') }, { name: 'Remove from ' + name + '…', cls: 'dg', pick: this.tell('Here it would first show which workflows in ' + name + ' stop, then ask.') }] }); });
const doneWord = (l) => (D.left.length === 1 ? 'Done. Nothing is left to set up, so Set up leaves the list.' : l[0] === 'judge' ? 'Ollama on this Mac can now be used in Personal, and Judging runs on it.' : 'Here Linear’s sign-in would open. On this board it counts as done.');
return Object.assign({
isAll: !one, isOne: one, railGroups: this.railOf(groups, sec, go), railFoot: '',
isSetup: sec === 'setup', isAccounts: sec === 'accounts', isLinear: sec === 'linear', isAi: sec === 'ai', isJobs: sec === 'jobs', isProfile: sec === 'profile',
allRows: this.spaces().map((w) => { const d = this.wsData(w.id); const left = d.left.length;
return { name: w.name, ini: w.ini, tone: w.tone, sub: d.sub, chip: left ? left + ' left to set up' : d.needs ? d.needs + (d.needs === 1 ? ' thing needs you' : ' things need you') : 'All working', cls: left || d.needs ? 'c-warn' : 'c-ok',
open: () => { this.goWs(w.id); this.setState({ sec: left ? 'setup' : 'accounts', said: '', menu: '' }); } }; }),
addWs: this.tell('Here you would add a workspace, from a profile or by hand.'),
addAcc: this.tell('Here you would pick what to connect: Gmail, Slack, Resend, WhatsApp or Linear. It belongs to ' + name + '.'),
leftWord: D.left.length === 1 ? '1 thing left' : D.left.length + ' things left',
leftRows: D.left.map((l) => ({ name: l[1], sub: l[2], act: l[3], go: () => this.setState({ done: Object.assign({}, s.done, { [l[0]]: true }), said: doneWord(l) }) })),
doneRows: [{ name: 'Add a mail account', sub: 'personal/gmail · sam@example.com' }].concat(s.done.judge ? [{ name: 'Pick an AI account for Judging', sub: 'Ollama on this Mac' }] : [], s.done.linear ? [{ name: 'Connect Linear', sub: 'Personal Linear' }] : []),
accRows: accRows, linRows: linRows, hasLin: D.lin.length > 0, connectLin: this.tell('Here Linear’s sign-in would open, for another Linear workspace.'),
aiRows: aiRows, enableAi: enableAi, jobRows: jobRows,
hasProf: D.prof !== '', profChip: PROF[0], profCls: PROF[1], profSay: PROF[2], profSub: PROF[3], profAct: PROF[4], profBtn: PROF[5], profGo: this.tell(PROF[6]),
profFile: name + '-profile.json', profFp: ws === 'acme' ? '7f3a 91c2 e04d' : 'b21c 08fa 6d17',
newFile: this.tell('Here you would pick the newer file, or drag it in, and see what changed before anything does.'),
dropProf: this.tell('Here it would ask first. ' + name + ' and its accounts stay; only the profile goes.')
}, this.railMenu(groups, sec, go));
}
