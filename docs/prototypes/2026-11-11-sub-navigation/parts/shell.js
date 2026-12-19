constructor(props) { super(props); this.state = Object.assign({ info: false, swOpen: false, said: '', narrow: false, railOpen: false, curWs: this.startWs() }, this.lookRead(), this.init(props || {})); }
startWs() { const want = this.props && this.props.ws; if (want) { this.wsKeep(want); return want; } try { return window.localStorage.getItem('agentcomms-proto-ws') || 'acme'; } catch (e) { return 'acme'; } }
wsKeep(id) { try { window.localStorage.setItem('agentcomms-proto-ws', id); } catch (e) { return; } }
spaces() { return [{ id: 'acme', name: 'acme', ini: 'a', tone: 'w-acme' }, { id: 'northwind', name: 'northwind', ini: 'n', tone: 'w-northwind' }, { id: 'personal', name: 'Personal', ini: 'P', tone: 'w-per' }]; }
wsMeta(id) { return this.spaces().find((w) => w.id === id) || { id: 'all', name: 'All workspaces', ini: '∗', tone: 'w-all' }; }
isIn(ws) { return this.state.curWs === 'all' || this.state.curWs === ws; }
goWs(id) { this.wsKeep(id); this.setState({ curWs: id, swOpen: false }); }
accounts() { return [
{ id: 'acme/gmail', ws: 'acme', ch: 'Gmail', who: 'team@acme.example' },
{ id: 'acme/slack', ws: 'acme', ch: 'Slack', who: 'Acme · as Sam' },
{ id: 'northwind/gmail', ws: 'northwind', ch: 'Gmail', who: 'ops@northwind.example' },
{ id: 'northwind/slack', ws: 'northwind', ch: 'Slack', who: 'Northwind · as Sam' },
{ id: 'personal/gmail', ws: 'personal', ch: 'Gmail', who: 'sam@example.com' }
]; }
lookRead() { let l = {}; try { l = JSON.parse(window.localStorage.getItem('agentcomms-proto-look') || '{}') || {}; } catch (e) { l = {}; } return { lkTheme: l.theme || 'soft', lkMode: (this.props && this.props.theme) || l.mode || 'light', lkFace: l.face || 'inter', lkDensity: l.density || 'normal' }; }
lookSet(patch) { const next = Object.assign({ theme: this.state.lkTheme, mode: this.state.lkMode, face: this.state.lkFace, density: this.state.lkDensity }, patch); try { window.localStorage.setItem('agentcomms-proto-look', JSON.stringify(next)); } catch (e) { /* the choice still shows on this board */ } this.setState({ lkTheme: next.theme, lkMode: next.mode, lkFace: next.face, lkDensity: next.density }); }
isDark() { const m = this.state.lkMode; if (m === 'system') { try { return window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) { return false; } } return m === 'dark'; }
say(words) { return () => this.setState({ said: words }); }
// A screen's rail: groups of items, each with an optional hint, dot or count, and anchors shown under the chosen one.
railOf(groups, cur, pick) {
return groups.map((g, gi) => ({ cap: g.cap || '', sep: !g.cap && gi > 0, items: g.items.map((i) => {
const on = i.id === cur; const kids = on && i.kids ? i.kids : [];
return Object.assign({ hint: '', hintCls: '', dot: '', num: '', numCls: '' }, i, { cls: on ? 'on' : '', cur: on ? 'page' : false, pick: () => pick(i.id), hasKids: kids.length > 0, kids: kids });
}) }));
}
railMenu(groups, cur, pick) {
const flat = []; groups.forEach((g) => g.items.forEach((i) => flat.push(i)));
const here = flat.find((i) => i.id === cur) || flat[0];
return { railCurName: here.name, railOpen: !!this.state.railOpen, toggleRail: () => this.setState({ railOpen: !this.state.railOpen }),
railFlat: flat.map((i) => ({ name: i.name, hint: i.hint || (i.num !== undefined && i.num !== '' ? String(i.num) : ''), cls: i.id === cur ? 'cur' : '', pick: () => { this.setState({ railOpen: false }); pick(i.id); } })) };
}
shell() {
const cur = this.wsMeta(this.state.curWs);
const WARN = { all: 0, acme: 2, northwind: 1, personal: 0 };
const OPEN = { all: 3, acme: 2, northwind: 1, personal: 0 };
const s = this.state;
return { themeClass: this.isDark() ? 't-dark' : 't-light', lookClass: 'lk-' + s.lkTheme + ' fc-' + s.lkFace + ' dn-' + s.lkDensity + (s.narrow ? ' narrow' : ''),
info: s.info, openInfo: () => this.setState({ info: true }), closeInfo: () => this.setState({ info: false }), said: s.said,
narrowWord: s.narrow ? 'See it in a wide window' : 'See it in a narrow window', flipNarrow: () => this.setState({ narrow: !s.narrow, railOpen: false }),
curName: cur.name, curIni: cur.ini, curTone: cur.tone, swOpen: !!s.swOpen, toggleSw: () => this.setState({ swOpen: !s.swOpen }), navQ: OPEN[s.curWs],
wsList: [this.wsMeta('all')].concat(this.spaces()).map((w) => Object.assign({}, w, { warn: WARN[w.id], cls: w.id === cur.id ? 'cur' : '', pick: () => this.goWs(w.id) })) };
}
renderVals() { return Object.assign(this.shell(), this.vals()); }
