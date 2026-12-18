init(props) {
return { acct: props.acct || 'acme/slack', sec: props.sec || 'about', look: 'name', take: true, may: { Post: true, Reply: true, React: true, Edit: false, Delete: false, 'Share files': false, Send: true, 'Reply in a thread': true }, overs: 1, advance: 2 };
}
vals() {
const s = this.state;
const slack = s.acct.endsWith('/slack');
const a = this.accounts().find((x) => x.id === s.acct);
const ACTS = slack
? [['Post', 'Start a new message in a channel or a direct message'], ['Reply', 'Answer in a thread'], ['React', 'Add an emoji to a message'], ['Edit', 'Change a message it sent'], ['Delete', 'Remove a message it sent'], ['Share files', 'Attach a file to a message']]
: [['Send', 'Write a new email'], ['Reply in a thread', 'Answer an email in its thread']];
const allowed = ACTS.filter((x) => s.may[x[0]]).length;
const groups = [
{ items: [{ id: 'about', name: 'About' }] },
{ cap: 'Agents here', items: [
{ id: 'may', name: 'What agents may do', hint: allowed + ' of ' + ACTS.length },
{ id: 'over', name: slack ? 'In one conversation' : 'For some people', num: s.overs },
{ id: 'taking', name: 'Taking messages', hint: s.take ? 'Required' : 'Not required' }].concat(slack ? [
{ id: 'look', name: 'How messages look' },
{ id: 'advance', name: 'Approved in advance', num: s.advance }] : []) }];
const sec = groups.flatMap((g) => g.items).some((i) => i.id === s.sec) ? s.sec : 'about';
const go = (id) => this.setState({ sec: id, said: '' });
const OVERS = slack ? [{ where: '#support', say: 'Agents may also React here without asking' }] : [{ where: 'Anyone at stone.example', say: 'Agents may not Send to them; only Reply in a thread' }];
const ADV = [{ what: '👀 on a message a session takes', say: 'In threads you are in · ends in 6 days', used: 'Used 4 times' }, { what: 'A short “On it” reply', say: 'In #support · ends tomorrow', used: 'Used once' }];
return Object.assign({
railGroups: this.railOf(groups, sec, go), railFoot: '',
back: this.say('Back to Accounts, as you left it.'),
acct: s.acct, chName: slack ? 'Slack' : 'Gmail', chIni: slack ? 'S' : 'G', tone: this.wsMeta(a.ws).tone, shownName: a.who,
signIn: this.say('Here it opens Terminal to sign in again.'),
otherWord: slack ? 'See a Gmail account' : 'See a Slack account', other: () => this.setState({ acct: slack ? 'acme/gmail' : 'acme/slack', sec: 'about', said: '' }),
isAbout: sec === 'about', isMay: sec === 'may', isOver: sec === 'over', isTaking: sec === 'taking', isLook: sec === 'look', isAdvance: sec === 'advance',
rename: this.say('Here the name turns into a field: Save or Cancel. Agents keep calling it ' + s.acct + '.'),
facts: (slack ? [['Signed in as', 'Sam, in the Acme Slack workspace'], ['Workspace', 'acme'], ['Name for agents', s.acct], ['Sends', 'After your yes, in this conversation'], ['Label', 'Sam · agent'], ['Checked', 'Today at 09:10']]
: [['Signed in as', 'team@acme.example'], ['Workspace', 'acme'], ['Name for agents', s.acct], ['Sends', 'After your yes, in this conversation'], ['Label', 'Sam · agent'], ['Checked', 'Today at 09:10']]).map((f) => ({ k: f[0], v: f[1] })),
disconnect: this.say('Here a sheet lists what stops working (2 workflows, 1 lane), then asks.'),
acts: ACTS.map((x) => { const on = !!s.may[x[0]]; return { name: x[0], say: x[1], on: on, onCls: on ? 'on' : '', flip: () => this.setState({ may: Object.assign({}, s.may, { [x[0]]: !on }), said: on ? x[0] + ' is off here, at once.' : 'Here it shows the change and asks for your approval: letting agents ' + x[0].toLowerCase() + ' here.' }) }; }),
overTitle: slack ? 'In one conversation' : 'For some people', overAdd: slack ? 'Add a conversation…' : 'Add people…',
addOver: this.say('Here you pick a conversation (or people) and what agents may do there.'),
overs: OVERS.slice(0, s.overs).map((o) => ({ where: o.where, say: o.say, remove: () => this.setState({ overs: 0, said: 'Removed. The account’s own rules apply there again.' }) })),
take: s.take, takeOn: s.take ? 'on' : '', flipTake: () => this.setState({ take: !s.take }),
takenWords: slack ? 'It shows 👀 on the message first' : 'It may act at once',
changeTaken: this.say('Here the two choices open in place.'), changeNobody: this.say('Here: within how long, then the Queue or a reminder.'),
looks: [['name', 'Your name, with “agent” after it', 'Sam', 'agent', 'S', 'People see it is you, through an agent.'], ['app', 'The Agent Comms app', 'Agent Comms', 'app', 'A', 'People see an app wrote it, for you.']].map((l) => ({ name: l[1], who: l[2], tag: l[3], ini: l[4], say: l[5], on: s.look === l[0], cls: s.look === l[0] ? 'sel' : '', pick: () => this.setState({ look: l[0] }) })),
advance: ADV.slice(0, s.advance).map((v) => ({ what: v.what, say: v.say, used: v.used, end: () => this.setState({ advance: s.advance - 1, said: 'Ended, at once.' }) })),
endAll: () => this.setState({ advance: 0, said: 'All ended, at once.' }),
infoParts: ['About: who it is, its names, and how it sends.', 'What agents may do: each act, on or off.', (slack ? 'In one conversation' : 'For some people') + ': exceptions to those rules.', 'Taking messages: whether a session must take a message first.'].concat(slack ? ['How their messages look: your name with “agent”, or the app.', 'Approved in advance: replies you let agents send without asking each time.'] : [])
}, this.railMenu(groups, sec, go));
}
