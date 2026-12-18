init(props) {
return { sec: props.sec || 'overview', menu: false, runTab: 'all', techV: 3 };
}
// The newest 20 runs, all on version 3. A run starts when a message passes the trigger and Jev says yes; 18 did in
// the last 7 days: 14 finished and were delivered, 2 failed, 2 are still going.
runList() {
const SUBJ = ['Invoice 1042 from Example Supplies', 'Payment due: hosting for November', 'Invoice INV-2207 from Sample Print Co.', 'Re: payment for the October work', 'Your invoice from Demo Cleaning'];
const AT = ['Today 10:42', 'Today 10:05', 'Today 09:51', 'Today 08:17', 'Yesterday 17:40', 'Yesterday 15:02', 'Yesterday 11:26', 'Yesterday 09:13', 'Mon 9 Nov 16:48', 'Mon 9 Nov 14:30', 'Mon 9 Nov 10:02', 'Sun 8 Nov 19:21', 'Sat 7 Nov 12:55', 'Fri 6 Nov 17:09', 'Fri 6 Nov 13:44', 'Fri 6 Nov 09:30', 'Thu 5 Nov 16:12', 'Thu 5 Nov 11:58', 'Wed 4 Nov 15:37', 'Wed 4 Nov 10:20'];
const ST = { 0: ['Running', 'c-acc', ''], 1: ['Waiting', 'c-n', ' · waiting for a session to be free'], 2: ['Failed', 'c-bad', ' · Gmail didn’t answer in time'], 9: ['Failed', 'c-bad', ' · Gmail didn’t answer in time'] };
return AT.map((at, i) => { const st = ST[i] || ['Finished', 'c-ok', '']; return { n: 64 - i, at: at, subj: SUBJ[i % 5], chip: st[0], cls: st[1], why: st[2] }; });
}
vals() {
const s = this.state;
const go = (id) => this.setState({ sec: id, said: '', menu: false });
const all = this.runList();
const failed = all.filter((r) => r.chip === 'Failed');
const groups = [
{ items: [{ id: 'overview', name: 'Overview' }, { id: 'runs', name: 'Runs', num: all.length, dot: failed.length ? 'warn' : '' }, { id: 'deliveries', name: 'Deliveries', hint: '2 problems', hintCls: 'warn' }, { id: 'versions', name: 'Versions', num: 3 }] },
{ items: [{ id: 'tech', name: 'Technical details' }] }];
const tell = (words) => () => this.setState({ said: words, menu: false });
const VER = [
{ v: 3, chip: 'On', cls: 'c-ok', when: 'On since Wed 4 Nov at 10:14 · you approved it in this app', what: 'Changed from version 2: added “payment” to the subject words', state: 'active', fp: '0f1e 2d3c 4b5a 6978', ap: 'ap_1A2B3C4D5E6F', act: 'act_7G8H9J0K1L2M' },
{ v: 2, chip: 'Replaced', cls: 'c-n', when: 'On from Wed 28 Oct until Wed 4 Nov · you approved it at the Terminal', what: 'Changed from version 1: the limit went from 30 to 60 an hour', state: 'superseded', fp: '9a8b 7c6d 5e4f 3021', ap: 'ap_6F5E4D3C2B1A', act: 'act_2M1L0K9J8H7G' },
{ v: 1, chip: 'Replaced', cls: 'c-n', when: 'On from Sat 24 Oct until Wed 28 Oct · an agent asked for it; you approved it', what: 'The first version', state: 'superseded', fp: '1122 3344 5566 7788', ap: 'ap_0A9B8C7D6E5F', act: 'act_5F6E7D8C9B0A' }];
const tv = VER.find((x) => x.v === s.techV) || VER[0];
const shown = s.runTab === 'failed' ? failed : all;
const done = all.filter((r) => r.chip === 'Finished').slice(0, 4);
return Object.assign({
railGroups: this.railOf(groups, s.sec, go), railFoot: 'In acme',
isOverview: s.sec === 'overview', isRuns: s.sec === 'runs', isDeliveries: s.sec === 'deliveries', isVersions: s.sec === 'versions', isTech: s.sec === 'tech',
back: tell('Here it would go back to the list of workflows in acme.'),
edit: tell('Here the designer would open on version 3. What you change becomes version 4, and waits for your approval.'),
menu: s.menu, toggleMenu: () => this.setState({ menu: !s.menu }),
menuItems: [['Try it on a recent message…', '', 'Here you would pick a recent mail and see what it would do, without delivering anything.'], ['Duplicate', '', 'Here a draft copy would appear in the list. It can’t run until you approve it.'],
['Copy to another workspace…', '', 'Here you would pick the workspace; the copy is a draft there.'], ['End the dry run…', '', 'Here it would show the change and ask for your approval. Then it delivers to the Queue for real.', true],
['Turn off', '', 'Here it would stop at once. Nothing it already delivered goes away.'], ['Delete…', 'dg', 'Here it would ask first. What it delivered stays in Deliveries until it is cleared.', true]].map((m) => ({ name: m[0], cls: m[1], pick: tell(m[2]), sep: !!m[3] })),
tryIt: tell('Here you would pick a recent mail and see what it would do, without delivering anything.'),
plain: 'When mail arrives in acme/gmail with “invoice” or “payment” in the subject, Jev is asked: “Is this asking us to pay something?” If it says yes, the mail would go to the Queue, lane billing, waking the session that works that lane. For now it is a dry run: it only writes down what it would do.',
facets: [['What it watches', 'Gmail · acme/gmail', 'New mail in the inbox'], ['Which messages', 'Subject has “invoice” or “payment”', 'From anyone · not mail you sent'], ['The judge', 'Jev, through OpenRouter', 'Asks “Is this asking us to pay something?” · yes when 70% sure or more'],
['Where they go', 'A dry-run log on this Mac', 'Nothing leaves this Mac while it is a dry run'], ['What’s kept', 'Sender, subject and the first 300 characters', 'The rest stays in Gmail · deleted after 30 days'], ['The limit', 'At most 60 an hour', 'The limit you approved with it']].map((f) => ({ t: f[0], main: f[1], more: f[2] })),
runTabs: [['all', 'All', all.length], ['failed', 'Failed', failed.length]].map((t) => ({ name: t[1], n: t[2], on: s.runTab === t[0], cls: s.runTab === t[0] ? 'on' : '', pick: () => this.setState({ runTab: t[0] }) })),
runs: shown.map((r) => ({ name: r.subj, sub: 'Run ' + r.n + ' · ' + r.at + r.why, chip: r.chip, cls: r.cls, open: tell('Here Run ' + r.n + ' would open: each step it took, and what it waited for.') })),
seeAll: tell('Here Deliveries would open, showing only invoices-to-billing.'),
counts: [['31', 'matched'], ['18', 'Jev said yes'], ['13', 'Jev said no'], ['14', 'delivered'], ['2', 'problems']].map((c) => ({ n: c[0], say: c[1] })),
dels: failed.map((r) => ({ name: r.subj, sub: r.at + ' · Gmail didn’t answer in time', chip: 'Problem', cls: 'c-bad', act: 'Try again', btn: 'p', go: tell('Here it would read the mail from Gmail again and finish Run ' + r.n + '.') }))
.concat(done.map((r) => ({ name: r.subj, sub: r.at + ' · to the dry-run log', chip: 'Delivered', cls: 'c-ok', act: 'Open ›', btn: '', go: tell('Here the delivery would open: what was written to the log, and why.') }))),
versions: VER.map((x) => ({ name: 'Version ' + x.v, chip: x.chip, cls: x.cls, when: x.when, what: x.what, see: tell('Here version ' + x.v + ' would open, read only, beside the one before it.') })),
techTabs: VER.map((x) => ({ name: 'Version ' + x.v, on: x.v === tv.v, cls: x.v === tv.v ? 'on' : '', pick: () => this.setState({ techV: x.v }) })),
tech: [['Workflow id', 'invoices-to-billing', 'its name, as agents and the event service use it'], ['State', tv.state, 'where this version stands, in the event service’s own word'], ['Fingerprint', tv.fp, 'identifies this exact version'],
['Approval', tv.ap, 'the record of your yes to this exact version'], ['Activation', tv.act, 'ties that yes to this version, from when the event service started using it']].map((t) => ({ k: t[0], v: t[1], means: t[2] }))
}, this.railMenu(groups, s.sec, go));
}
