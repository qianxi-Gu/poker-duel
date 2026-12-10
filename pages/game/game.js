const cards = require('../../utils/cards');
const match = require('../../utils/match');
const store = require('../../utils/room-store');
const sound = require('../../utils/sound');
const profileUtil = require('../../utils/profile');
const { cloud } = require('../../utils/cloud');

const AVATAR = '/assets/cards/lounge-avatar.jpg';
const NO_SELECTION = '点选手牌，或用「提示」选一组';
const NETWORK_RETRY_MS = 2000;

function profileOf(room, seat) {
    const profile = seat === 1 ? room.owner_profile : room.player2_profile;
    return {
        nickname: profile && profile.nickname || '扑克玩家',
        avatar: profile && profile.avatar || AVATAR,
    };
}

function lastMove(state) {
    const history = state.history || [];
    return history[history.length - 1];
}

function turnKey(state) {
    const last = lastMove(state);
    return state.status === 'playing'
        ? [state.round || 1, state.turn, last && last.time, last && last.type].join('|')
        : '';
}

Page({
    data: {
        loading: true,
        errorMessage: '',
        connectionLost: false,
        practice: false,
        code: '',
        myAvatar: AVATAR,
        opponentAvatar: AVATAR,
        myHand: [],
        topViews: [],
        history: [],
        countdown: 0,
        timerWidth: 0,
        selectedCount: 0,
        selectionHint: NO_SELECTION,
        selectionReady: false,
        busy: false,
        copied: false,
        panel: '',
        music: true,
        effects: true,
    },

    async onLoad(options) {
        const practice = options.mode === 'practice';
        const code = (options.code || '').toUpperCase();
        this.selected = [];
        this.setData(Object.assign({ code, practice }, sound.preferences()));
        if (practice) {
            const profile = profileUtil.read() || {};
            this.myUid = 'local-player';
            this.applyRoom({
                owner_id: this.myUid,
                player2_id: 'local-opponent',
                owner_profile: profile,
                player2_profile: { nickname: '练习对手' },
                state: match.startRound({}),
            });
            return;
        }
        if (!/^\d{6}$/.test(code)) {
            this.setData({ loading: false, errorMessage: '房间号有误' });
            return;
        }
        this.invite = options.invite === '1';
        const session = await this.ensureUserSession();
        if (this.closed) return;
        if (session.error || !session.data) {
            getApp().resetSession();
            this.setData({ loading: false, errorMessage: '登录已失效，请返回首页重新登录' });
            return;
        }
        this.myUid = session.data.user.id;
        profileUtil.ensure(session);
        if (this.visible) this.startPolling();
    },

    async ensureUserSession() {
        const session = await getApp().ensureSession();
        if (!session.error && session.data) return session;
        return new Promise(function (resolve) {
            wx.login({
                success: async function (loginRes) {
                    try {
                        const appid = wx.getAccountInfoSync().miniProgram.appId;
                        const result = await cloud.auth.signInWithWechat(loginRes.code, appid);
                        if (!result.error) getApp().resetSession();
                        resolve(await getApp().ensureSession());
                    } catch (error) {
                        resolve(session);
                    }
                },
                fail: function () { resolve(session); },
            });
        });
    },

    onShow() {
        this.visible = true;
        sound.enter();
        if (this.data.practice) {
            if (!this.practiceEntered) {
                this.practiceEntered = true;
                if (!this.data.myTurn) sound.play('deal');
            }
            this.syncTurn();
        }
        else if (this.myUid) this.startPolling();
    },

    onHide() {
        this.visible = false;
        clearInterval(this.pollTimer);
        clearInterval(this.countdownTimer);
        clearTimeout(this.botTimer);
        this.pollTimer = null;
        this.countdownTimer = null;
        this.botTimer = null;
        sound.leave();
    },

    onUnload() {
        this.closed = true;
        this.onHide();
    },

    onAudioGesture() {
        sound.unlock();
    },

    startPolling() {
        if (this.pollTimer || this.closed) return;
        this.fetchRoom(!this.room);
        this.pollTimer = setInterval(() => this.fetchRoom(!this.room), 1200);
    },

    async fetchRoom(showError) {
        if (this.fetching || this.data.busy || !this.myUid || this.closed || !this.visible) return;
        this.fetching = true;
        try {
            const result = await store.getRoom(this.data.code);
            if (!this.visible || this.closed || this.data.busy) return;
            if (result.error) {
                if (showError) this.setData({ loading: false, errorMessage: result.error.message });
                else if (!this.data.connectionLost) this.setData({ connectionLost: true });
                this.syncTurn();
                return;
            }
            const room = result.data;
            if (!room) {
                this.setData({ loading: false, errorMessage: '房间不存在或已解散' });
                this.room = null;
                this.syncTurn();
                return;
            }
            if (this.room && room.version <= this.room.version) {
                if (this.data.connectionLost) this.setData({ connectionLost: false });
                this.syncTurn();
                return;
            }
            const member = room.owner_id === this.myUid || room.player2_id === this.myUid;
            if (member) this.applyRoom(room);
            else if (!room.player2_id && this.invite && room.state.status === 'waiting') await this.joinByInvite(room);
            else this.setData({ loading: false, errorMessage: '你不是这间房间的玩家' });
        } finally {
            this.fetching = false;
        }
    },

    async joinByInvite(room) {
        const stored = profileUtil.read() || {};
        const profile = { nickname: stored.nickname || '扑克玩家', avatar: stored.avatar || AVATAR };
        const result = await store.updateRoom(this.data.code, room.version, {
            player2_id: this.myUid,
            player2_profile: profile,
            state: Object.assign({}, room.state, { lastAction: profile.nickname + ' 已加入' }),
        });
        if (this.closed) return;
        if (result.error) {
            this.setData({ loading: false, errorMessage: result.error.message });
            return;
        }
        wx.setStorageSync('poker_recent_code', this.data.code);
        this.applyRoom(result.data);
    },

    applyRoom(room) {
        const previous = this.room && this.room.state;
        let state = room.state;
        if (state.status === 'playing' && !Number.isFinite(state.turnDeadline)) {
            const latest = lastMove(state);
            const turnStart = (latest && latest.time) || Date.parse(room.updated_at) || Date.now();
            const deadline = previous && turnKey(previous) === turnKey(state)
                ? previous.turnDeadline : turnStart + match.TURN_SECONDS * 1000;
            state = Object.assign({}, state, { turnDeadline: deadline });
            room = Object.assign({}, room, { state });
        }
        const seat = room.owner_id === this.myUid ? 1 : 2;
        const opponentSeat = match.otherSeat(seat);
        const me = profileOf(room, seat);
        const opponent = profileOf(room, opponentSeat);
        const hand = cards.sortHand(match.handOf(state, seat));
        const opponentCount = match.handOf(state, opponentSeat).length;
        const top = match.topCardsOf(state);
        const combo = cards.analyzeCombo(top);
        const latest = lastMove(state);
        const playing = state.status === 'playing';
        const finished = state.status === 'finished';
        const waiting = state.status === 'waiting';
        const requesting = state.status === 'start_requested' || state.status === 'restart_requested';
        const myTurn = playing && state.turn === seat;
        const wins = state.wins || {};
        this.room = room;

        if (this.moveKey !== turnKey(state)) {
            this.hintIndex = -1;
            if (latest && latest.seat === seat) this.selected = [];
        }
        this.selected = this.selected.filter(function (code) { return playing && hand.indexOf(code) >= 0; });
        this.suggestions = myTurn ? cards.findPlays(hand, top) : [];
        const tableOwner = state.top && state.top.seat;
        const playOwner = tableOwner === seat ? '你' : opponent.nickname;
        const passOwner = latest && latest.seat === seat ? '你' : opponent.nickname;
        let status = '';
        if (playing) status = myTurn ? '轮到你出牌' : '等待对手出牌';
        else if (finished) status = state.winner === seat ? '本轮胜利' : '本轮落败';
        else if (requesting) status = state.requestedBy === seat ? '已发出开局请求' : '对手邀请你开局';
        else status = room.player2_id ? '两人已就位' : '等待好友入座';

        this.setData({
            loading: false,
            errorMessage: '',
            connectionLost: false,
            round: state.round || 1,
            seat,
            myNickname: me.nickname,
            opponentNickname: room.player2_id ? opponent.nickname : '空座',
            myAvatar: me.avatar,
            opponentAvatar: opponent.avatar,
            hasOpponent: !!room.player2_id,
            opponentCount,
            myCount: hand.length,
            myWins: wins[seat] || 0,
            opponentWins: wins[opponentSeat] || 0,
            topViews: top.map(cards.cardView),
            comboLabel: combo && combo.label || '',
            topOwner: tableOwner ? playOwner + (latest && latest.automatic ? ' 超时出牌' : ' 出牌') : '',
            dramatic: !!combo && (combo.type === 'bomb' || combo.type === 'rocket'),
            tableNote: top.length ? '' : latest && latest.type === 'pass' && playing
                ? passOwner + (latest.automatic ? ' 超时不出' : ' 不出') + '，' + (myTurn ? '你来领出' : '对手领出')
                : playing ? (myTurn ? '请选择任意合法牌型领出' : '对手领出')
                    : requesting ? '开局后将重新洗牌' : '每人 16 张 · 先出完获胜',
            pulseKey: latest ? [state.round, latest.time, latest.seat, latest.type].join('_') : 'empty_' + (state.round || 0),
            statusText: status,
            isPlaying: playing,
            myTurn,
            canPass: myTurn && top.length > 0,
            finished,
            iWon: finished && state.winner === seat,
            waitingForPlayer: waiting && !room.player2_id,
            canRequest: (waiting && !!room.player2_id) || finished,
            requestingByMe: requesting && state.requestedBy === seat,
            canAccept: requesting && state.requestedBy !== seat,
            requestIsRestart: state.status === 'restart_requested',
            history: (state.history || []).slice().reverse().map(function (item, index) {
                return {
                    id: item.time + '_' + index,
                    name: item.seat === seat ? '我' : opponent.nickname,
                    text: match.moveText(item),
                };
            }),
        });
        this.updateHand(hand);
        this.playUpdateSound(previous, state, seat, combo);
        this.syncTurn();
    },

    playUpdateSound(previous, state, seat, combo) {
        // 轮到我时只响回合提示，避免和对手的出牌声叠在一起。
        if (state.status === 'playing' && state.turn === seat) return;
        if (state.status === 'playing' && (!previous || previous.status !== 'playing')) {
            if (previous) sound.play('deal');
            return;
        }
        if (!previous || previous.status !== 'playing') return;
        if (state.status === 'finished') {
            sound.play(state.winner === seat ? 'win' : 'lose');
            return;
        }
        if (turnKey(previous) === turnKey(state)) return;
        const latest = lastMove(state);
        if (latest) sound.play(latest.type === 'pass' ? 'pass' :
            (combo && (combo.type === 'bomb' || combo.type === 'rocket') ? 'bomb' : 'play'));
    },

    syncTurn() {
        const state = this.room && this.room.state;
        const key = state ? turnKey(state) : '';
        if (this.moveKey !== key) {
            this.moveKey = key;
            this.retryAt = 0;
            clearInterval(this.countdownTimer);
            clearTimeout(this.botTimer);
            this.countdownTimer = null;
            this.botTimer = null;
        }
        if (!key || !this.visible) return;
        const myTurn = state.turn === this.data.seat;
        if (myTurn && this.announcedTurn !== key && !this.data.connectionLost && Date.now() < state.turnDeadline) {
            this.announcedTurn = key;
            sound.play('turn');
        }
        if (!myTurn && this.data.practice && !this.botTimer) {
            this.botTimer = setTimeout(() => {
                this.botTimer = null;
                if (!this.visible || this.moveKey !== key) return;
                const current = this.room.state;
                this.takeLocalTurn(current.turn, match.practicePlay(current, current.turn));
            }, 900 + Math.random() * 450);
        }
        if (!this.countdownTimer) this.countdownTimer = setInterval(() => this.tick(), 200);
        this.tick();
    },

    tick() {
        const state = this.room && this.room.state;
        if (!this.visible || !state || state.status !== 'playing') return;
        const now = Date.now();
        const seconds = match.secondsLeft(state, now);
        if (seconds !== this.data.countdown) {
            this.setData({ countdown: seconds, timerWidth: seconds / match.TURN_SECONDS * 100 });
        }
        if (seconds || this.data.busy || this.data.connectionLost || now < this.retryAt) return;
        this.retryAt = now + NETWORK_RETRY_MS;
        this.takeLocalTurn(state.turn, [], now);
    },

    updateHand(hand) {
        const selected = this.selected;
        const state = this.room.state;
        const top = match.topCardsOf(state);
        const combo = cards.analyzeCombo(selected);
        const beats = combo && cards.canBeatCards(selected, top);
        let hint = this.data.isPlaying ? NO_SELECTION : '';
        if (this.data.myTurn && top.length && !this.suggestions.length) hint = '手上没有能压过的牌，可以不出';
        if (selected.length) {
            if (!combo) hint = '这组牌无法组成合法牌型';
            else if (!beats) hint = combo.label + ' · 压不过桌面';
            else hint = combo.label + ' · ' + (this.data.myTurn ? '可出牌' : '已预选，等待你的回合');
        }

        const width = 120;
        const reveal = hand.length > 1 ? Math.min(92, (694 - width) / (hand.length - 1)) : 0;
        this.setData({
            myHand: hand.map(function (code, index) {
                return Object.assign(cards.cardView(code), {
                    selected: selected.indexOf(code) >= 0,
                    margin: index ? reveal - width : 0,
                });
            }),
            selectedCount: selected.length,
            selectionHint: hint,
            selectionReady: !!beats && this.data.myTurn,
        });
    },

    toggleSelect(event) {
        if (!this.data.isPlaying || this.data.busy) return;
        sound.unlock();
        const code = event.currentTarget.dataset.code;
        const hand = match.handOf(this.room.state, this.data.seat);
        if (hand.indexOf(code) === -1) return;
        const index = this.selected.indexOf(code);
        if (index >= 0) this.selected.splice(index, 1);
        else this.selected.push(code);
        this.hintIndex = -1;
        sound.play('select');
        this.updateHand(cards.sortHand(hand));
    },

    onHint() {
        if (!this.data.myTurn || this.data.busy) return;
        sound.unlock();
        if (!this.suggestions.length) {
            wx.showToast({ title: '没有能压过的牌', icon: 'none' });
            return;
        }
        this.hintIndex = (this.hintIndex + 1) % this.suggestions.length;
        this.selected = this.suggestions[this.hintIndex].slice();
        sound.play('select');
        this.updateHand(cards.sortHand(match.handOf(this.room.state, this.data.seat)));
    },

    clearSelection() {
        if (!this.room || this.data.busy || !this.selected.length) return;
        this.selected = [];
        this.hintIndex = -1;
        this.updateHand(cards.sortHand(match.handOf(this.room.state, this.data.seat)));
    },

    takeLocalTurn(seat, chosen, now) {
        if (!this.room || this.data.busy || this.data.connectionLost) return;
        const mine = seat === this.data.seat;
        const name = mine ? this.data.myNickname : this.data.opponentNickname;
        const next = match.takeTurn(this.room.state, seat, chosen, name, now);
        if (!next) return;
        const last = lastMove(next);
        const feedback = last.automatic && mine ? (last.type === 'play' ? '超时，自动出牌' : '超时，自动不出') : '';
        return this.commit(next, { clearSelection: mine, feedback, automatic: last.automatic });
    },

    onSubmitPlay() {
        sound.unlock();
        if (this.data.selectionReady) this.takeLocalTurn(this.data.seat, this.selected);
    },

    onPass() {
        sound.unlock();
        if (this.data.canPass) this.takeLocalTurn(this.data.seat, []);
    },

    async commit(next, { clearSelection, feedback, automatic } = {}) {
        if (!this.room || this.data.busy) return;
        if (this.data.practice) {
            if (clearSelection) this.selected = [];
            this.applyRoom(Object.assign({}, this.room, { state: next }));
            if (feedback) wx.showToast({ title: feedback, icon: 'none' });
            return;
        }
        this.setData({ busy: true });
        const result = await store.updateRoom(this.data.code, this.room.version, { state: next });
        if (this.closed) return;
        this.setData({ busy: false });
        if (result.error) {
            this.retryAt = Date.now() + NETWORK_RETRY_MS;
            if (this.visible && !automatic) wx.showToast({ title: result.error.message, icon: 'none' });
            await this.fetchRoom(false);
            return;
        }
        if (clearSelection) this.selected = [];
        this.applyRoom(result.data);
        if (feedback && this.visible) wx.showToast({ title: feedback, icon: 'none' });
    },

    onStartRequest() {
        if (!this.data.canRequest || this.data.busy) return;
        sound.unlock();
        const state = this.room.state;
        if (this.data.practice) {
            this.commit(match.startRound(state));
            return;
        }
        this.commit(Object.assign({}, state, {
            previousStatus: state.status,
            status: state.status === 'waiting' ? 'start_requested' : 'restart_requested',
            requestedBy: this.data.seat,
        }));
    },

    onCancelRequest() {
        if (!this.data.requestingByMe && !this.data.canAccept) return;
        const state = this.room.state;
        this.commit(Object.assign({}, state, {
            status: state.previousStatus || (state.status === 'start_requested' ? 'waiting' : 'finished'),
            previousStatus: '',
            requestedBy: 0,
        }));
    },

    onAccept() {
        if (!this.data.canAccept || this.data.busy) return;
        sound.unlock();
        const state = this.room.state;
        this.commit(match.startRound(state.status === 'start_requested' ? Object.assign({}, state, { round: 0 }) : state));
    },

    onCopyCode() {
        wx.setClipboardData({
            data: this.data.code,
            success: () => this.setData({ copied: true }),
        });
    },

    onShareAppMessage() {
        return this.data.practice
            ? { title: '双人斗地主', path: '/pages/index/index' }
            : { title: this.data.myNickname + ' 邀请你来打斗地主 · ' + this.data.code,
                path: '/pages/game/game?code=' + this.data.code + '&invite=1' };
    },

    openPanel(event) {
        sound.unlock();
        this.setData({ panel: event.currentTarget.dataset.panel });
    },

    closePanel() {
        this.setData({ panel: '' });
    },

    keepPanelOpen() {},

    onAudioSetting(event) {
        const name = event.currentTarget.dataset.name;
        sound.unlock();
        this.setData(sound.setPreference(name, event.detail.value));
        if (name === 'effects' && event.detail.value) sound.play('turn');
    },

    onLeave() {
        wx.navigateBack({ fail: function () { wx.reLaunch({ url: '/pages/index/index' }); } });
    },
});
