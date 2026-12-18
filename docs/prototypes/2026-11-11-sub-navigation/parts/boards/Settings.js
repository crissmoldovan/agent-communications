init(props) {
return { sec: props.sec || 'general', login: true, svc: true, watch: true, srch: true, take: { 'acme/slack': true }, openTake: '', kept: { 'acme/gmail': true, 'acme/slack': true }, pick: {} };
}
vals() {
const s = this.state;
const acc = this.accounts().filter((a) => this.isIn(a.ws));
const takeN = acc.filter((a) => s.take[a.id]).length;
const keptN = acc.filter((a) => s.kept[a.id]).length;
const THEME = { soft: 'Soft', cue: 'Cue', terminal: 'Terminal' };
const groups = [
{ items: [{ id: 'general', name: 'General' }, { id: 'look', name: 'Appearance', hint: THEME[s.lkTheme] }] },
{ cap: 'Automations', items: [
{ id: 'events', name: 'Event service', dot: !s.svc ? 'bad' : s.watch ? 'ok' : 'warn', hint: !s.svc ? 'Stopped' : s.watch ? 'On' : 'Paused' },
{ id: 'taking', name: 'Taking messages', hint: takeN + ' of ' + acc.length },
{ id: 'integ', name: 'Integrations', hint: 'Ready', hintCls: 'ok' }] },
{ items: [{ id: 'search', name: 'Search on this Mac', hint: s.srch ? 'On' : 'Off', hintCls: s.srch ? 'ok' : '',
kids: [{ id: 's-keep', name: 'Accounts it keeps' }, { id: 's-long', name: 'How long' }, { id: 's-model', name: 'How it’s made searchable' }, { id: 's-where', name: 'Where it’s kept' }, { id: 's-again', name: 'Start again' }] }] },
{ cap: 'Advanced', items: [{ id: 'folders', name: 'Folders' }] }];
const go = (id) => this.setState({ sec: id, said: '' });
const wsNote = s.curWs === 'all' ? 'Every workspace' : 'In ' + this.wsMeta(s.curWs).name + ' · pick All workspaces for every account';
const DENS = [['ultra-compact', 'Smallest', 'Smallest: the most rows on screen, for a big window.'], ['compact', 'Compact', 'Compact: more rows on screen.'], ['normal', 'Normal', 'Normal: the app as it is today.'], ['large', 'Large', 'Large: bigger text and roomier rows.'], ['ultra-large', 'Largest', 'Largest: the biggest text and controls.']];
const chosen = acc.filter((a) => s.pick[a.id]);
return Object.assign({
railGroups: this.railOf(groups, s.sec, go), railFoot: '',
isGeneral: s.sec === 'general', isLook: s.sec === 'look', isEvents: s.sec === 'events', isTaking: s.sec === 'taking', isInteg: s.sec === 'integ', isSearch: s.sec === 'search', isFolders: s.sec === 'folders',
checkUpd: this.say('Checked just now: 0.37.0 is the latest.'),
login: s.login, loginOn: s.login ? 'on' : '', flipLogin: () => this.setState({ login: !s.login, said: s.login ? 'It no longer starts when you log in.' : 'It starts when you log in.' }),
themes: [['soft', 'Soft', 'Calm and rounded. The app’s own look.'], ['cue', 'Cue', 'The CUE++ console: sharper and denser.'], ['terminal', 'Terminal', 'Monospaced, like a terminal.']].map((t) => ({ name: t[1], say: t[2], pv: 'pv-' + t[0], on: s.lkTheme === t[0], cls: s.lkTheme === t[0] ? 'sel' : '', pick: () => this.lookSet({ theme: t[0] }) })),
modes: [['light', 'Light'], ['dark', 'Dark'], ['system', 'Same as this Mac']].map((m) => ({ name: m[1], on: s.lkMode === m[0], cls: s.lkMode === m[0] ? 'on' : '', pick: () => this.lookSet({ mode: m[0] }) })),
isSoft: s.lkTheme === 'soft',
faces: [['inter', 'Inter'], ['apple', 'SF Pro']].map((f) => ({ name: f[1], on: s.lkFace === f[0], cls: s.lkFace === f[0] ? 'on' : '', pick: () => this.lookSet({ face: f[0] }) })),
densities: DENS.map((d) => ({ name: d[1], on: s.lkDensity === d[0], cls: s.lkDensity === d[0] ? 'on' : '', pick: () => this.lookSet({ density: d[0] }) })),
densitySay: (DENS.find((d) => d[0] === s.lkDensity) || DENS[2])[2],
svc: s.svc, svcOn: s.svc ? 'on' : '', svcCls: s.svc ? 'c-ok' : 'c-bad', svcChip: s.svc ? 'Running' : 'Stopped',
svcFacts: s.svc ? 'Running since 08:02 · version 0.37.0' : 'No workflow runs until it starts again',
flipSvc: () => this.setState({ svc: !s.svc, said: s.svc ? 'The event service stopped. No workflow runs until you start it.' : 'The event service is running.' }),
watchCls: !s.svc ? 'c-n' : s.watch ? 'c-ok' : 'c-warn', watchChip: !s.svc ? 'Off' : s.watch ? 'On' : 'Paused',
watchFacts: !s.svc ? 'Needs the event service' : s.watch ? '4 workflows on · last new message 2 minutes ago' : 'Paused: nothing new is read, and nothing is lost',
watchAct: s.watch ? 'Pause' : 'Resume', flipWatch: () => this.setState({ watch: !s.watch, said: s.watch ? 'Paused. Nothing new is read until you resume.' : 'Watching again.' }),
watchOff: this.say('Here it would ask first, then stop watching until you switch it on and approve it again.'),
wordsHelp: this.say('Here a small panel says what Running, Watching, Paused and Off each mean.'),
takingHelp: this.say('Here a small panel says what a session can do with a message: take it, hand it back, give it to another.'),
searchHelp: this.say('Here a small panel says what is kept: the words of a message, who wrote it and where, replies sent, what was done.'),
wsNote: wsNote,
taking: acc.map((a) => { const w = this.wsMeta(a.ws); const on = !!s.take[a.id]; const open = s.openTake === a.id;
return { name: a.id, ini: w.ini, tone: w.tone, on: on, onCls: on ? 'on' : '', slack: a.ch === 'Slack', mail: a.ch !== 'Slack', open: open, openWord: open ? 'Done' : 'Change…',
sub: on ? 'A session must take a message first · if nobody takes it in 2 hours, it goes to the Queue' : 'A session can act on a message without taking it',
toggle: () => this.setState({ openTake: open ? '' : a.id }),
flip: () => this.setState({ take: Object.assign({}, s.take, { [a.id]: !on }), said: on ? a.id + ': sessions can act without taking a message.' : a.id + ': a session must take a message first. Here it would show the change and ask for your approval.' }) }; }),
findStream: this.say('Looked again: Claude Stream 1.4.2 is in /Applications.'),
srch: s.srch, srchOn: s.srch ? 'on' : '', srchCls: s.srch ? 'c-ok' : 'c-n', srchChip: s.srch ? 'On' : 'Off',
srchFacts: s.srch ? '10 messages · 4 people · 148 KB · since 11 Nov' : 'Keeps nothing while it is off',
flipSrch: () => this.setState({ srch: !s.srch, said: s.srch ? 'Search is off. What it kept stays until you delete it.' : 'Search is on for the accounts ticked below.' }),
keep: acc.map((a) => { const kept = !!s.kept[a.id]; const picked = !!s.pick[a.id];
return { name: a.id, who: a.who, on: kept || picked, chip: kept ? 'Kept' : picked ? 'Chosen' : 'Not kept', chipCls: kept ? 'c-ok' : picked ? 'c-acc' : 'c-n',
flip: () => { if (kept) { this.setState({ kept: Object.assign({}, s.kept, { [a.id]: false }), said: a.id + ' is no longer kept. What it kept stays until you delete it.' }); } else { this.setState({ pick: Object.assign({}, s.pick, { [a.id]: !picked }) }); } } }; }),
chosen: chosen.length > 0, chosenWords: 'Keep messages from ' + chosen.length + (chosen.length === 1 ? ' account' : ' accounts') + ': one approval for all of them.',
keepThem: () => { const k = Object.assign({}, s.kept); chosen.forEach((a) => { k[a.id] = true; }); this.setState({ kept: k, pick: {}, said: 'Here one dialog shows the change for ' + chosen.length + ' accounts, and you approve it once.' }); },
cancelKeep: () => this.setState({ pick: {} }),
useModel: this.say('Here you would pick a reviewed model that runs on this Mac.'),
rebuild: this.say('Rebuilding… it takes about a minute for 10 messages.'),
keptWords: keptN + ' of these accounts kept · 10 messages in all',
wipe: this.say('Here it would ask first, then delete everything Search kept on this Mac. It cannot be undone.'),
changeFolders: this.say('Here three fields open: config, state and data folder.')
}, this.railMenu(groups, s.sec, go));
}
