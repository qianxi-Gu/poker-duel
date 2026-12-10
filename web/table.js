(function () {
    const cards = globalThis.PokerCards;
    const match = globalThis.PokerMatch;
    const ui = Object.fromEntries(Array.from(document.querySelectorAll('[id]'), (element) => [element.id, element]));
    const seat = 1;
    const opponent = 2;
    const playerName = '我';
    const opponentName = '练习对手';
    const preferencesKey = 'poker_duel_audio';
    const audio = globalThis.createTableAudio();
    const selected = new Set();
    let preferences = { music: true, effects: true };
    let state;
    let candidates = [];
    let hintIndex = -1;
    let clockTimer = 0;
    let botTimer = 0;

    try {
        preferences = Object.assign(preferences, JSON.parse(localStorage.getItem(preferencesKey) || '{}'));
    } catch (error) { /* 文件预览也可使用会话内设置。 */ }
    function syncMusic() {
        audio.setMusic(!!state && preferences.music);
    }

    function playSound(name) {
        if (preferences.effects) audio.play(name);
    }

    function setPreference(name, enabled) {
        preferences[name] = enabled;
        try { localStorage.setItem(preferencesKey, JSON.stringify(preferences)); } catch (error) { /* 保留本次设置。 */ }
        syncMusic();
        if (name === 'effects' && enabled) playSound('turn');
        if (name === 'effects' && !enabled) audio.stopEffects();
    }

    function face(code, interactive) {
        const card = cards.cardView(code);
        const element = document.createElement(interactive ? 'button' : 'div');
        element.className = 'face ' + card.color;
        element.setAttribute('aria-label', card.text);
        if (interactive) {
            element.type = 'button';
            element.dataset.code = code;
        } else element.setAttribute('role', 'img');

        const rank = document.createElement('span');
        rank.className = 'rank' + (card.joker ? ' joker-label' : (card.label === '10' ? ' ten' : ''));
        rank.textContent = card.label;
        const corner = document.createElement('span');
        corner.className = 'corner';
        corner.textContent = card.symbol;
        const center = document.createElement(card.joker ? 'img' : 'span');
        if (card.joker) {
            center.src = card.art.slice(1);
            center.alt = '';
            center.draggable = false;
        } else {
            center.className = 'center';
            center.textContent = card.symbol;
        }
        [rank, corner, center].forEach((part) => part.setAttribute('aria-hidden', 'true'));
        element.append(rank, corner, center);
        return element;
    }

    function fitCards() {
        function fit(container, maxWidth, maxReveal) {
            const count = container.children.length;
            const width = Math.min(maxWidth, Math.max(41, Math.round(container.clientWidth * 0.18)));
            const visible = count > 1 ? Math.max(0, Math.floor((container.clientWidth - width) / (count - 1))) : width;
            const overlap = Math.min(width, Math.max(width - visible, width - maxReveal, 0));
            container.style.setProperty('--card-width', width + 'px');
            container.style.setProperty('--overlap', overlap + 'px');
        }
        fit(ui.hand, 92, 66);
        fit(ui.played, 52, 52);
    }

    function isMyTurn() {
        return state && state.status === 'playing' && state.turn === seat;
    }

    function renderSelection() {
        const choice = Array.from(selected);
        const top = match.topCardsOf(state);
        const combo = cards.analyzeCombo(choice);
        const canBeat = !!combo && cards.canBeatCards(choice, top);
        let note = '点选你要出的牌，或用「提示」选一组';
        if (isMyTurn() && top.length && !candidates.length) note = '手上没有能压过的牌，可以不出';
        if (choice.length) {
            if (!combo) note = '这组牌无法组成合法牌型';
            else if (!canBeat) note = combo.label + ' · 压不过桌面';
            else note = combo.label + ' · ' + (isMyTurn() ? '可出牌' : '已预选，等待你的回合');
        }
        ui['selection-note'].textContent = state.status === 'finished' ? '' : note;
        ui['selection-note'].parentElement.classList.toggle('ready', canBeat && isMyTurn());
        ui.play.disabled = !canBeat || !isMyTurn();
        ui.pass.disabled = !isMyTurn() || !top.length;
        ui.hint.disabled = !isMyTurn() || !candidates.length;
        ui.clear.hidden = !choice.length;
        Array.from(ui.hand.children).forEach((element) => {
            const active = selected.has(element.dataset.code);
            element.classList.toggle('selected', active);
            element.setAttribute('aria-pressed', String(active));
        });
    }

    function renderRound() {
        const myTurn = isMyTurn();
        const finished = state.status === 'finished';
        const top = match.topCardsOf(state);
        const combo = cards.analyzeCombo(top);
        const history = state.history || [];
        const latest = history[history.length - 1];
        const passNote = latest && latest.type === 'pass';
        const opponentCount = match.handOf(state, opponent).length;
        const hand = cards.sortHand(match.handOf(state, seat));
        const wins = state.wins || {};
        ui.welcome.hidden = true;
        ui.opponent.hidden = false;
        ui['table-event'].hidden = false;
        ui.player.hidden = false;
        ui.round.textContent = '第 ' + state.round + ' 轮';
        ui.wins.textContent = wins[seat] || 0;
        ui.losses.textContent = wins[opponent] || 0;
        ui['opponent-note'].textContent = '手牌 ' + opponentCount + ' 张';
        ui['opponent-count'].textContent = opponentCount;
        ui['opponent-count'].classList.toggle('low', opponentCount <= 2);
        ui.opponent.classList.toggle('opponent-active', !myTurn && !finished);
        ui.player.classList.toggle('my-turn', myTurn);
        ui.player.firstElementChild.firstElementChild.classList.toggle('active', myTurn);
        ui['my-seat'].textContent = myTurn ? '轮到你' : playerName;
        ui['my-count'].textContent = '手牌 ' + hand.length + ' 张';
        ui.status.textContent = finished ? (state.winner === seat ? '本轮胜利' : '本轮落败') : (myTurn ? '轮到你出牌' : '对手思考中');
        ui.status.classList.toggle('emphasis', myTurn || state.winner === seat);
        ui['table-note'].textContent = combo
            ? (state.top.seat === seat ? playerName : opponentName) + (latest && latest.automatic ? '超时出牌 · ' : '出牌 · ') + combo.label
            : (passNote ? (latest.seat === seat ? playerName : opponentName) + (latest.automatic ? '超时不出 · ' : '不出 · ') : '') + (myTurn ? '你来领出' : '对手领出');
        ui['table-note'].classList.toggle('bomb', !!combo && (combo.type === 'bomb' || combo.type === 'rocket'));
        ui.next.hidden = !finished;
        ui.played.replaceChildren(...top.map((code) => face(code, false)));
        ui.hand.replaceChildren(...hand.map((code) => {
            const element = face(code, true);
            element.disabled = finished;
            return element;
        }));
        ui.timer.hidden = finished;
        ui['timer-label'].textContent = myTurn ? '你的出牌时间' : '对手出牌时间';
        ui.history.replaceChildren(...(history.length ? history.slice().reverse() : [null]).map((item) => {
            const row = document.createElement('li');
            if (!item) row.textContent = '本轮还没有出牌记录';
            else {
                const name = document.createElement('strong');
                name.textContent = item.seat === seat ? playerName : opponentName;
                row.append(name, match.moveText(item));
            }
            return row;
        }));
        const event = ui['table-event'];
        event.classList.remove('arrive');
        requestAnimationFrame(() => event.classList.add('arrive'));

        candidates = myTurn ? cards.findPlays(hand, top) : [];
        hintIndex = -1;
        renderSelection();
        fitCards();
    }

    function updateClock() {
        if (document.hidden) return;
        const now = Date.now();
        const seconds = match.secondsLeft(state, now);
        const message = seconds + ' 秒';
        if (ui['time-left'].textContent !== message) {
            ui['time-left'].textContent = message;
            ui['timer-fill'].style.width = (seconds / match.TURN_SECONDS * 100) + '%';
            ui.timer.classList.toggle('urgent', seconds <= 10);
        }
        if (!seconds) takeTurn(state.turn, [], now);
    }

    function scheduleTurn() {
        clearTimeout(botTimer);
        clearInterval(clockTimer);
        if (!state || state.status !== 'playing' || document.hidden) return;
        if (!isMyTurn()) {
            botTimer = setTimeout(() => takeTurn(opponent, match.practicePlay(state, opponent)), 950 + Math.random() * 350);
        }
        clockTimer = setInterval(updateClock, 200);
        updateClock();
    }

    function takeTurn(who, chosen, now) {
        const next = match.takeTurn(state, who, chosen, who === seat ? playerName : opponentName, now);
        if (!next) return;
        state = next;
        if (who === seat || state.status === 'finished') selected.clear();
        const played = match.topCardsOf(next);
        const combo = cards.analyzeCombo(played);
        const special = combo && (combo.type === 'bomb' || combo.type === 'rocket');
        if (state.status === 'finished') playSound(state.winner === seat ? 'win' : 'lose');
        else if (isMyTurn()) playSound('turn');
        else playSound(special ? 'bomb' : (played.length ? 'play' : 'pass'));
        renderRound();
        scheduleTurn();
    }

    function startRound() {
        state = match.startRound(state || {});
        selected.clear();
        syncMusic();
        if (isMyTurn()) playSound('turn');
        else {
            if (preferences.effects) audio.prepareTurn();
            playSound('deal');
        }
        renderRound();
        scheduleTurn();
        ui.status.tabIndex = -1;
        ui.status.focus({ preventScroll: true });
    }

    ui.start.addEventListener('click', startRound);
    ui.next.addEventListener('click', startRound);
    ui.play.addEventListener('click', () => { if (!ui.play.disabled) takeTurn(seat, Array.from(selected)); });
    ui.pass.addEventListener('click', () => { if (!ui.pass.disabled) takeTurn(seat, []); });
    ui.hint.addEventListener('click', () => {
        if (!isMyTurn() || !candidates.length) return;
        hintIndex = (hintIndex + 1) % candidates.length;
        selected.clear();
        candidates[hintIndex].forEach((code) => selected.add(code));
        playSound('select');
        renderSelection();
    });
    ui.clear.addEventListener('click', () => {
        selected.clear();
        hintIndex = -1;
        renderSelection();
    });
    ui.hand.addEventListener('click', (event) => {
        const element = event.target.closest('button[data-code]');
        if (!element || element.disabled) return;
        const code = element.dataset.code;
        if (selected.has(code)) selected.delete(code);
        else selected.add(code);
        hintIndex = -1;
        playSound('select');
        renderSelection();
    });

    const dialog = ui['audio-dialog'];
    ui['audio-button'].addEventListener('click', () => dialog.showModal());
    ['music', 'effects'].forEach((name) => {
        const input = ui[name + '-setting'];
        input.checked = preferences[name];
        input.addEventListener('change', () => setPreference(name, input.checked));
    });
    window.addEventListener('resize', fitCards);
    document.addEventListener('visibilitychange', () => {
        syncMusic();
        if (document.hidden) audio.stopEffects();
        scheduleTurn();
    });
})();
