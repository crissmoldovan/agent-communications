init(props) {
return { sec: props.sec || 'look', fixed: {} };
}
parts() {
// state per check: ok | warn | bad. `fix` is what to do, shown and copied.
return [
{ id: 'core', name: 'Agent Comms', checks: [['Installed', 'Version 0.37.0', 'ok'], ['Launcher found', '~/.local/share/agent-communications/launch/core', 'ok'], ['Folders', 'Config, state, data and secrets can be read and written', 'ok'], ['Approvals', 'None waiting', 'ok']] },
{ id: 'gmail', name: 'Gmail', ask: true, checks: [['Installed', 'Version 0.37.0', 'ok'], ['acme/gmail', 'Signed in · checked today at 09:10', 'ok'], ['northwind/gmail', 'Signed in · checked today at 09:10', 'ok'], ['personal/gmail', 'Signed in · checked today at 09:10', 'ok'], ['Sending', 'Each send waits for your yes', 'ok']] },
{ id: 'slack', name: 'Slack', checks: [['northwind/slack needs signing in again', 'Slack refused its sign-in at 08:12, so nothing new is read there', 'bad', 'Accounts → northwind/slack → Sign in again'], ['Installed', 'Version 0.37.0', 'ok'], ['acme/slack', 'Signed in as Sam · checked today at 09:10', 'ok'], ['Agent label', 'Messages show “Sam · agent”', 'ok']] },
{ id: 'resend', name: 'Resend', checks: [['Installed', 'Version 0.37.0', 'ok'], ['acme/resend', 'Key works · sends from acme.example', 'ok']] },
{ id: 'whatsapp', name: 'WhatsApp', checks: [['Installed', 'Version 0.37.0', 'ok'], ['WhatsApp for Mac', 'Found · read only', 'ok']] },
{ id: 'events', name: 'Event service', checks: [['A newer version is ready', 'It runs 0.36.2; restart it to use 0.37.0', 'warn', 'Settings → Event service: switch it off, then on'], ['Running', 'Since 08:02', 'ok'], ['Watching', '4 workflows on', 'ok'], ['Database', 'Checked, schema 41', 'ok'], ['Judges', 'Jev answers; no local model on this Mac', 'ok']] }
];
}
vals() {
const s = this.state;
const parts = this.parts().map((p) => Object.assign({}, p, { checks: p.checks.filter((c) => !s.fixed[p.id + c[0]]) }));
const worst = (p) => (p.checks.some((c) => c[2] === 'bad') ? 'bad' : p.checks.some((c) => c[2] === 'warn') ? 'warn' : 'ok');
const HINT = { ok: 'All good', warn: '1 warning', bad: '1 problem' };
const problems = [];
parts.forEach((p) => p.checks.forEach((c) => { if (c[2] !== 'ok') problems.push({ p: p, c: c }); }));
problems.sort((a, b) => (a.c[2] === 'bad' ? 0 : 1) - (b.c[2] === 'bad' ? 0 : 1));
const groups = [
{ items: [{ id: 'look', name: 'To look at', num: problems.length, numCls: problems.length ? 'warn' : '' }] },
{ cap: 'Each part', items: parts.map((p) => { const w = worst(p); return { id: p.id, name: p.name, dot: w, hint: HINT[w], hintCls: w === 'ok' ? '' : w }; }) }];
const go = (id) => this.setState({ sec: id, said: '' });
const part = parts.find((p) => p.id === s.sec);
const w = part ? worst(part) : 'ok';
const CHIP = { ok: ['All good', 'c-ok'], warn: ['1 warning', 'c-warn'], bad: ['1 problem', 'c-bad'] };
const bad = problems.filter((x) => x.c[2] === 'bad').length;
return Object.assign({
railGroups: this.railOf(groups, s.sec, go), railFoot: 'Checked today at 09:10',
summary: problems.length ? (bad ? bad + ' problem, ' : '') + (problems.length - bad) + ' warning · 4 of 6 parts all good' : 'Every part is working',
checkAll: this.say('Checked every part again just now.'),
isLook: s.sec === 'look', isPart: !!part,
lookWords: problems.length ? 'Worst first' : '', noProblems: problems.length === 0,
problems: problems.map((x) => ({ title: x.c[0], detail: x.c[1], fix: x.c[3], part: x.p.name, chip: x.c[2] === 'bad' ? 'Problem' : 'Warning', chipCls: x.c[2] === 'bad' ? 'c-bad' : 'c-warn', tint: x.c[2] === 'bad' ? 'danger' : 'warnn',
open: () => go(x.p.id), copy: () => this.setState({ fixed: Object.assign({}, s.fixed, { [x.p.id + x.c[0]]: true }), said: 'Copied. Shown here as if it was done and checked again.' }) })),
partName: part ? part.name : '', partChip: CHIP[w][0], partChipCls: CHIP[w][1], partAsk: !!(part && part.ask),
askGoogle: this.say('Asked Google: every Gmail account answers.'), checkPart: this.say('Checked ' + (part ? part.name : '') + ' again just now.'),
checks: part ? part.checks.map((c) => ({ name: c[0], say: c[1], dot: c[2], fix: c[3] || '', copy: this.say('Copied: ' + (c[3] || '')) })) : []
}, this.railMenu(groups, s.sec, go));
}
