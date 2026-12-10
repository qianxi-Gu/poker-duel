(function () {
    const native = typeof module !== 'undefined' && module.exports;
    const cards = native ? require('./cards') : globalThis.PokerCards;
    const TURN_SECONDS = 30;
    const TURN_DURATION = TURN_SECONDS * 1000;

    function otherSeat(seat) {
        return seat === 1 ? 2 : 1;
    }

    function handOf(state, seat) {
        const player = state['p' + seat];
        return player && player.hand || [];
    }

    function topCardsOf(state) {
        if (!state.top) return [];
        return state.top.cards || (state.top.card ? [state.top.card] : []);
    }

    function secondsLeft(state, now) {
        const seconds = Math.ceil((state.turnDeadline - now) / 1000);
        return Math.max(0, Math.min(TURN_SECONDS, seconds));
    }

    function moveText(move) {
        if (move.type === 'pass') return move.automatic ? '超时不出' : '不出';
        return move.automatic ? '超时出 ' + move.cardText : move.cardText;
    }

    function startRound(state, firstSeat) {
        const round = state.round ? state.round + 1 : 1;
        const startSeat = firstSeat || state.winner || (Math.random() < 0.5 ? 1 : 2);
        return Object.assign({}, state, cards.makeRound(startSeat, round), {
            round: round,
            turnDeadline: Date.now() + TURN_DURATION,
            requestedBy: 0,
            previousStatus: '',
        });
    }

    function takeTurn(state, seat, chosen, nickname, now = Date.now()) {
        if (state.status !== 'playing' || state.turn !== seat) return null;
        const hand = handOf(state, seat);
        const top = topCardsOf(state);
        const automatic = now >= state.turnDeadline;
        if (automatic) chosen = top.length ? [] : cards.sortTable(hand).slice(0, 1);
        const pass = chosen.length === 0;
        if (pass && !top.length) return null;
        const selected = new Set(chosen);
        if (!pass && (selected.size !== chosen.length || chosen.some(function (code) {
            return hand.indexOf(code) === -1;
        }) || !cards.canBeatCards(chosen, top))) return null;

        const shown = pass ? [] : cards.sortTable(chosen);
        const cardText = pass ? '' : cards.comboText(shown);
        const last = {
            seat: seat,
            type: pass ? 'pass' : 'play',
            cardText: cardText,
            time: now,
            automatic: automatic,
        };
        const next = Object.assign({}, state, {
            turn: otherSeat(seat),
            turnDeadline: now + TURN_DURATION,
            top: pass ? null : { cards: shown, seat: seat },
            lastAction: nickname + (automatic ? ' 超时' : '') + (pass ? ' 不出' : ' 出 ' + cardText),
            history: (state.history || []).concat(last).slice(-20),
        });
        if (pass) return next;
        const remaining = hand.filter(function (code) { return !selected.has(code); });
        next['p' + seat] = Object.assign({}, state['p' + seat], { hand: remaining });
        if (remaining.length) return next;

        const wins = Object.assign({ 1: 0, 2: 0 }, state.wins);
        wins[seat]++;
        return Object.assign(next, {
            status: 'finished',
            winner: seat,
            turn: 0,
            turnDeadline: null,
            wins: wins,
            results: (state.results || []).concat({
                round: state.round || 1,
                winner: seat,
                time: now,
            }).slice(-100),
        });
    }

    function practicePlay(state, seat) {
        return cards.findPlays(handOf(state, seat), topCardsOf(state))[0] || [];
    }

    const match = { TURN_SECONDS, otherSeat, handOf, topCardsOf, secondsLeft, moveText, startRound, takeTurn, practicePlay };
    if (native) module.exports = match;
    else globalThis.PokerMatch = match;
})();
