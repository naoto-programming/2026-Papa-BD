const PHASE_NAMES = { move: '移動フェーズ', select: '選択フェーズ', resolve: '解決中' };

// ==================== P2P通信マネージャー ====================
class P2PManager {
  constructor() {
    this.peer = null;
    this.connections = new Map();
    this.isHost = false;
    this.roomId = null;
    this.localId = null;
    this.onMessage = null;
    this.onPlayerJoin = null;
    this.onPlayerLeave = null;
  }

  async init() {
    // PeerJS風の簡易P2P（実際はWebRTC + シグナリングサーバーが必要）
    // ここではローカルネットワーク内の発見をシミュレート
    this.localId = 'user_' + Math.random().toString(36).substring(2, 8);
    return true;
  }

  async createRoom(roomName, settings) {
    this.isHost = true;
    this.roomId = roomName + '_' + Math.random().toString(36).substring(2, 6);
    // ローカルストレージに部屋情報を保存（同じWi-Fi内の端末で共有）
    const roomData = {
      id: this.roomId,
      name: roomName,
      host: this.localId,
      hostName: settings.hostName,
      mapSize: settings.mapSize,
      maxPlayers: settings.maxPlayers,
      turnTime: settings.turnTime,
      players: [{ id: this.localId, name: settings.hostName, isHost: true }],
      created: Date.now()
    };
    localStorage.setItem('gridbattle_room_' + this.roomId, JSON.stringify(roomData));
    // 部屋リストに追加
    this.updateRoomList(roomData);
    return this.roomId;
  }

  async searchRooms() {
    const rooms = [];
    // localStorageから部屋を検索（同じWi-Fi = 同じlocalStorageを共有しないので、
    // 実際のP2PではBroadcastChannelやmDNSを使用）
    // ここではシミュレーション：同じオリジン内の部屋を検索
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('gridbattle_room_')) {
        try {
          const room = JSON.parse(localStorage.getItem(key));
          // 5分以内に作成された部屋のみ
          if (Date.now() - room.created < 300000) {
            rooms.push(room);
          } else {
            localStorage.removeItem(key);
          }
        } catch (e) {}
      }
    }
    return rooms;
  }

  async joinRoom(roomId, playerName) {
    this.roomId = roomId;
    const roomData = JSON.parse(localStorage.getItem('gridbattle_room_' + roomId));
    if (!roomData) return false;
    if (roomData.players.length >= roomData.maxPlayers) return false;
    roomData.players.push({ id: this.localId, name: playerName, isHost: false });
    localStorage.setItem('gridbattle_room_' + roomId, JSON.stringify(roomData));
    // ホストに通知（実際のP2PではDataChannelで送信）
    this.simulateNotifyHost(roomId, { type: 'join', playerId: this.localId, playerName });
    return true;
  }

  simulateNotifyHost(roomId, message) {
    // ローカルストレージを使った簡易通知システム
    const notifications = JSON.parse(localStorage.getItem('gridbattle_notify_' + roomId) || '[]');
    notifications.push({ ...message, timestamp: Date.now() });
    localStorage.setItem('gridbattle_notify_' + roomId, JSON.stringify(notifications));
  }

  checkNotifications() {
    if (!this.roomId || !this.isHost) return [];
    const key = 'gridbattle_notify_' + this.roomId;
    const notifications = JSON.parse(localStorage.getItem(key) || '[]');
    // 新しい通知のみ取得
    const newNotifications = notifications.filter(n => !n.processed);
    newNotifications.forEach(n => n.processed = true);
    localStorage.setItem(key, JSON.stringify(notifications));
    return newNotifications;
  }

  updateRoomList(roomData) {
    const listKey = 'gridbattle_roomlist';
    const list = JSON.parse(localStorage.getItem(listKey) || '[]');
    list.push(roomData);
    localStorage.setItem(listKey, JSON.stringify(list));
  }

  getRoomData() {
    if (!this.roomId) return null;
    return JSON.parse(localStorage.getItem('gridbattle_room_' + this.roomId));
  }

  updateRoomData(roomData) {
    if (!this.roomId) return;
    localStorage.setItem('gridbattle_room_' + this.roomId, JSON.stringify(roomData));
  }

  broadcast(data) {
    // 全参加者に送信（実際のP2Pでは各接続に送信）
    const msgKey = 'gridbattle_msg_' + this.roomId + '_' + Date.now();
    localStorage.setItem(msgKey, JSON.stringify({ sender: this.localId, data, timestamp: Date.now() }));
    // 古いメッセージを削除
    this.cleanupMessages();
  }

   receiveMessages() {
     const messages = [];
     for (let i = 0; i < localStorage.length; i++) {
       const key = localStorage.key(i);
       if (key && key.startsWith('gridbattle_msg_' + this.roomId)) {
         try {
           const msg = JSON.parse(localStorage.getItem(key));
           if (msg.sender !== this.localId) {
             messages.push(msg);
           }
         } catch (e) {}
       }
     }
     return messages.sort((a, b) => a.timestamp - b.timestamp);
   }

   getReceivedActions(turnNumber) {
     const actions = new Map();
     const messages = this.receiveMessages();
     for (const msg of messages) {
       if (msg.data.type === 'action' && msg.data.turn === turnNumber) {
         actions.set(msg.data.playerId, msg.data.action);
       }
     }
     return actions;
   }

   broadcastAction(playerId, action, turnNumber) {
     this.broadcast({ type: 'action', playerId, action, turn: turnNumber, timestamp: Date.now() });
   }

   cleanupMessages() {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && key.startsWith('gridbattle_msg_')) {
        try {
          const msg = JSON.parse(localStorage.getItem(key));
          if (Date.now() - msg.timestamp > 60000) {
            localStorage.removeItem(key);
          }
        } catch (e) {}
      }
    }
  }

  leaveRoom() {
    if (this.roomId) {
      const roomData = this.getRoomData();
      if (roomData) {
        roomData.players = roomData.players.filter(p => p.id !== this.localId);
        if (roomData.players.length === 0) {
          localStorage.removeItem('gridbattle_room_' + this.roomId);
        } else {
          this.updateRoomData(roomData);
        }
      }
    }
    this.roomId = null;
    this.isHost = false;
  }
}

// ==================== メインアプリケーション ====================
class GameApp {
  constructor() {
    this.game = new GameManager();
    this.p2p = new P2PManager();
    this.canvas = document.getElementById('game-canvas');
    this.renderer = new GameRenderer(this.canvas, this.game);
    this.selectedAction = null;
    this.selectedDirection = null;
    this.turnTimer = null;
    this.timeLeft = 10;
    this.isMyTurn = false;
    this.pendingAction = null;
    this.currentPhase = 'idle';
    this.roomCheckInterval = null;
    this.setupEventListeners();
    this.p2p.init();
  }

  setupEventListeners() {
    // モードタブ切り替え
    document.querySelectorAll('.mode-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.mode-tab').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        const mode = tab.dataset.mode;
        document.getElementById('host-panel').style.display = mode === 'host' ? 'block' : 'none';
        document.getElementById('join-panel').style.display = mode === 'join' ? 'block' : 'none';
        document.getElementById('local-panel').style.display = mode === 'local' ? 'block' : 'none';
      });
    });

    // ホスト：部屋作成
    document.getElementById('create-room-btn').addEventListener('click', () => this.createRoom());
    document.getElementById('host-start-btn').addEventListener('click', () => this.startHostGame());

    // 参加：部屋検索
    document.getElementById('search-room-btn').addEventListener('click', () => this.searchRooms());

    // ローカル：ゲーム開始
    document.getElementById('start-local-btn').addEventListener('click', () => this.startLocalGame());

    // リスタート
    document.getElementById('restart-btn').addEventListener('click', () => location.reload());

    // アクションボタン
    document.querySelectorAll('.action-btn').forEach(btn => {
      btn.addEventListener('click', () => { if (this.currentPhase !== 'select' || this.pendingAction) return; this.selectAction(btn.dataset.action); });
    });
    document.querySelectorAll('.dir-btn').forEach(btn => {
      btn.addEventListener('click', () => { if (this.currentPhase !== 'select' || this.pendingAction) return; this.selectDirection(btn.dataset.dir); });
    });

    window.addEventListener('resize', () => { this.renderer.resize(); this.renderer.draw(); });
  }

  // ==================== ホスト機能 ====================
  async createRoom() {
    const name = document.getElementById('host-name').value || 'プレイヤー1';
    const mapSize = parseInt(document.getElementById('host-map-size').value);
    const maxPlayers = parseInt(document.getElementById('host-player-count').value);
    const turnTime = parseInt(document.getElementById('host-turn-time').value);

    const roomId = await this.p2p.createRoom(name + 'の部屋', {
      hostName: name,
      mapSize,
      maxPlayers,
      turnTime
    });

    document.getElementById('host-room-name').textContent = name + 'の部屋';
    document.getElementById('host-max-players').textContent = maxPlayers;
    document.getElementById('host-player-count-display').textContent = '1';
    document.getElementById('host-room-info').style.display = 'block';
    document.getElementById('create-room-btn').style.display = 'none';

    this.log('部屋を作成しました: ' + name + 'の部屋', 'p2p');

    // 参加者チェック開始
    this.roomCheckInterval = setInterval(() => this.checkJoinRequests(), 1000);
  }

  checkJoinRequests() {
    const notifications = this.p2p.checkNotifications();
    const roomData = this.p2p.getRoomData();
    if (!roomData) return;

    for (const n of notifications) {
      if (n.type === 'join') {
        this.log(n.playerName + ' が参加しました', 'p2p');
      }
    }

    // 参加者リスト更新
    const list = document.getElementById('host-players-list');
    list.innerHTML = '';
    roomData.players.forEach(p => {
      const chip = document.createElement('span');
      chip.style.cssText = 'padding:3px 8px;border-radius:4px;background:#1a1a25;border:1px solid #2a2a3a;font-size:11px;';
      chip.textContent = (p.isHost ? '👑 ' : '') + p.name;
      list.appendChild(chip);
    });

    document.getElementById('host-player-count-display').textContent = roomData.players.length;

    // 2人以上で開始可能
    if (roomData.players.length >= 2) {
      document.getElementById('host-start-btn').style.display = 'block';
    }
  }

   startHostGame() {
     const roomData = this.p2p.getRoomData();
     if (!roomData || roomData.players.length < 2) return;

     clearInterval(this.roomCheckInterval);
     document.getElementById('setup-overlay').classList.add('hidden');
     document.getElementById('p2p-panel').classList.add('show');
     document.getElementById('p2p-status').textContent = 'ホスト: ' + roomData.name;

     const names = roomData.players.map(p => p.name);
     // P2P対戦では全プレイヤーが人間プレイヤー
     const humanIds = roomData.players.map((p, idx) => 'p' + idx);
     const hostIndex = 'p0'; // ホストは常にp0

     this.game.setupGame(names, roomData.mapSize, 'normal', humanIds, this.p2p, roomData.turnTime);
     this.game.localPlayerId = hostIndex;
     this.renderer.resize();
     this.renderer.draw();
     this.updatePlayerBar();

     // 初期プレイヤー位置情報を保存
     const initialPositions = {};
     for (const [id, player] of this.game.players) {
       initialPositions[id] = player.pos;
     }

     // 全プレイヤーにゲーム開始情報を送信
     for (let i = 0; i < roomData.players.length; i++) {
       const playerData = roomData.players[i];
       if (playerData.id !== this.p2p.localId) {
         this.p2p.broadcast({
           type: 'game_start',
           players: names,
           mapSize: roomData.mapSize,
            turnTime: roomData.turnTime,
            seed: this.game.seed,
           yourIndex: 'p' + i,
           initialPositions: initialPositions
         });
       }
     }

     this.startTurn();
   }

  // ==================== 参加機能 ====================
  async searchRooms() {
    const name = document.getElementById('join-name').value || 'プレイヤー2';
    document.getElementById('search-status').style.display = 'block';
    document.getElementById('room-list').style.display = 'none';
    document.getElementById('no-rooms').style.display = 'none';

    const rooms = await this.p2p.searchRooms();
    document.getElementById('search-status').style.display = 'none';

    if (rooms.length === 0) {
      document.getElementById('no-rooms').style.display = 'block';
      return;
    }

    const list = document.getElementById('room-list');
    list.innerHTML = '';
    list.style.display = 'block';

    rooms.forEach(room => {
      const item = document.createElement('div');
      item.className = 'room-item';
      item.innerHTML = `
        <div>
          <div class="room-name">${room.name}</div>
          <div class="room-info">${room.mapSize}×${room.mapSize} | ${room.players.length}/${room.maxPlayers}人 | ${room.turnTime}秒</div>
        </div>
        <button class="room-join-btn">参加</button>
      `;
      item.querySelector('.room-join-btn').addEventListener('click', () => this.joinRoom(room.id, name));
      list.appendChild(item);
    });
  }

  async joinRoom(roomId, playerName) {
    const success = await this.p2p.joinRoom(roomId, playerName);
    if (!success) {
      alert('参加できませんでした（満員か存在しません）');
      return;
    }

    document.getElementById('setup-overlay').classList.add('hidden');
    document.getElementById('p2p-panel').classList.add('show');
    document.getElementById('p2p-status').textContent = '参加中: ' + roomId;

    this.log('部屋に参加しました: ' + roomId, 'p2p');

    // ホストの開始を待つ
    this.waitForHostStart();
  }

  waitForHostStart() {
    const check = () => {
      const messages = this.p2p.receiveMessages();
      for (const msg of messages) {
        if (msg.data.type === 'game_start') {
          this.startP2PGame(msg.data);
          return;
        }
      }
      setTimeout(check, 500);
    };
    check();
  }

   startP2PGame(data) {
     const names = data.players;
     // 自分のプレイヤーインデックスを正しく設定
     const myIndex = data.yourIndex;
     // 全プレイヤーが人間プレイヤー
     const humanIds = names.map((_, idx) => 'p' + idx);
     this.game.setupGame(names, data.mapSize, 'normal', humanIds, this.p2p, data.turnTime);
     this.game.localPlayerId = myIndex;
      // ホストが送ったシードを受け取って移動を同期
      if (data.seed) this.game.seed = data.seed;

     // ホストから受け取った初期位置情報を適用
     if (data.initialPositions) {
       for (const [id, pos] of Object.entries(data.initialPositions)) {
         const player = this.game.players.get(id);
         if (player) player.pos = pos;
       }
     }

      this.renderer.resize();
      this.renderer.draw();
      this.updatePlayerBar();
      // クライアントはホストのターン実行メッセージを待つリスナーを立ち上げる
      if (this.game.isP2P && !this.game.isHost) this.startListeningTurnExecute();
      this.startTurn();
   }

  // ==================== ローカル対戦 ====================
  startLocalGame() {
    const name = document.getElementById('local-name').value || 'プレイヤー1';
    const mapSize = parseInt(document.getElementById('local-map-size').value);
    const playerCount = parseInt(document.getElementById('local-player-count').value);
    const difficulty = document.getElementById('local-difficulty').value;

    const names = [name];
    for (let i = 1; i < playerCount; i++) names.push(`CPU${i}`);

    document.getElementById('setup-overlay').classList.add('hidden');
    this.game.setupGame(names, mapSize, difficulty, ['p0'], null, 10);
    this.renderer.resize();
    this.renderer.draw();
    this.updatePlayerBar();
    this.startTurn();
  }

  // ==================== UI更新 ====================
  updatePlayerBar() {
    const panel = document.getElementById('players-info');
    panel.innerHTML = '';
    for (const [id, player] of this.game.players) {
      const colorIdx = parseInt(id.slice(1)) % PLAYER_COLORS.length;
      const isLocal = player.id === this.game.localPlayerId;
      const isHuman = this.game.humanPlayers.has(id);
      const div = document.createElement('div');
      div.className = 'player-info-item' + (isLocal ? ' active' : '');
      div.innerHTML = `
        <div class="player-info-name">
          <div class="player-info-color" style="background:${PLAYER_COLORS[colorIdx]}"></div>
          ${player.name}${isLocal ? ' <small style="color:#ff4757;">(あなた)</small>' : ''}
        </div>
        <div class="player-info-stats">
          <div class="stat-line"><span class="stat-label">⚡ MP</span><span class="stat-value">${player.mp}/10</span></div>
          <div class="stat-line"><span class="stat-label">🔥 ST</span><span class="stat-value">${player.stamina}/10</span></div>
          <div class="stat-line"><span class="stat-label">★ スコア</span><span class="stat-value">${player.score}</span></div>
        </div>
      `;
      panel.appendChild(div);
    }
    
    // アクションパネルのMP/ST表示を更新
    const localPlayer = this.game.players.get(this.game.localPlayerId);
    if (localPlayer) {
      document.getElementById('mp-display').textContent = `${localPlayer.mp}/10`;
      document.getElementById('st-display').textContent = `${localPlayer.stamina}/10`;
    }
  }

  selectAction(action) {
    const player = this.game.players.get(this.game.localPlayerId);
    if (!player) return;
    
    // MP/STチェック
    const costs = { charge: { mp: 0, st: 0 }, shoot: { mp: 3, st: 0 }, guard: { mp: 1, st: 0 }, reflect: { mp: 3, st: 3 } };
    const cost = costs[action];
    let errorMsg = null;
    
    if (player.mp < cost.mp) {
      errorMsg = `MPが${cost.mp - player.mp}足りないので使えません`;
    } else if (player.stamina < cost.st) {
      errorMsg = `STが${cost.st - player.stamina}足りないので使えません`;
    }
    
    if (errorMsg) {
      document.getElementById('error-text').textContent = errorMsg;
      document.getElementById('error-message').classList.remove('hidden');
      return;
    }
    
    this.selectedAction = action;
    document.querySelectorAll('.action-btn').forEach(btn => btn.classList.toggle('selected', btn.dataset.action === action));
    const needsDir = action === 'shoot';
    const dirPad = document.getElementById('direction-pad');
    if (needsDir) { dirPad.classList.add('show'); this.selectedDirection = null; document.querySelectorAll('.dir-btn').forEach(btn => btn.classList.remove('selected')); }
    else { dirPad.classList.remove('show'); this.selectedDirection = null; this.confirmAction(); }
  }

  selectDirection(dir) {
    this.selectedDirection = dir;
    document.querySelectorAll('.dir-btn').forEach(btn => btn.classList.toggle('selected', btn.dataset.dir === dir));
    this.confirmAction();
  }

   confirmAction() {
     this.pendingAction = { type: this.selectedAction, direction: this.selectedDirection };
     document.querySelectorAll('.action-btn, .dir-btn').forEach(btn => btn.disabled = true);
     this.log(`あなた: ${this.getActionName(this.pendingAction)}`, 'system');
     this.updatePlayerBar();

     // P2Pの場合は行動を送信
     if (this.game.isP2P && this.game.p2p) {
       this.game.p2p.broadcastAction(this.game.localPlayerId, this.pendingAction, this.game.currentTurn);
        // ホストは全員の行動を集めてから解決する
        if (this.game.isHost) {
          this.waitForActionsAndExecuteTurn();
        } else {
          // クライアントはホストの 'turn_execute' を待つ
          document.querySelectorAll('.action-btn, .dir-btn').forEach(btn => btn.disabled = true);
        }
        return;
      }

      // P2Pでない単独プレイは従来どおりすぐ解決
      setTimeout(() => this.resolveTurn(), 300);
   }

  waitForActionsAndExecuteTurn() {
    // ホスト側：全プレイヤーの行動を集め、turn_execute をブロードキャストして解決する
    const expected = this.game.players.size;
    const actionsMap = new Map();
    if (this.pendingAction) actionsMap.set(this.game.localPlayerId, this.pendingAction);
    const start = Date.now();
    const timeout = (this.game.turnTime || 10) * 1000 + 800;

    const poll = () => {
      const rec = this.game.p2p.getReceivedActions(this.game.currentTurn);
      for (const [pid, act] of rec) {
        actionsMap.set(pid, act);
      }
      if (actionsMap.size >= expected || Date.now() - start > timeout) {
        // 足りない分はチャージで埋める
        for (const [id] of this.game.players) if (!actionsMap.has(id)) actionsMap.set(id, { type: 'charge' });

        // plain object に変換
        const actionsObj = {};
        for (const [id, a] of actionsMap) actionsObj[id] = a;

        // autoMoves は performMovePhase で決定され this.currentAutoMoves に保存されている
        const autoMovesObj = {};
        if (this.currentAutoMoves) {
          for (const [id, d] of this.currentAutoMoves) autoMovesObj[id] = d;
        }

        const payload = { type: 'turn_execute', turn: this.game.currentTurn, actions: actionsObj, autoMoves: autoMovesObj, seed: this.game.seed };
        this.game.p2p.broadcast(payload);
        // ホスト自身も処理
        this.processTurnExecution(payload);
        return;
      }
      setTimeout(poll, 250);
    };
    poll();
  }

  startListeningTurnExecute() {
    // クライアント側：ホストからの turn_execute を待ち、受信したら処理する
    const check = () => {
      if (!this.game || !this.game.p2p) return;
      const msgs = this.game.p2p.receiveMessages();
      for (const m of msgs) {
        if (m.data && m.data.type === 'turn_execute' && m.data.turn === this.game.currentTurn) {
          this.processTurnExecution(m.data);
          // 継続的に待ち受ける（次のターンも受け取るため）
          break;
        }
      }
      setTimeout(check, 300);
    };
    check();
  }

  processTurnExecution(data) {
    // data: { turn, actions: {pid:action}, autoMoves: {pid:dir}, seed }
    const autoMoves = new Map();
    if (data.autoMoves) for (const k of Object.keys(data.autoMoves)) autoMoves.set(k, data.autoMoves[k]);
    const actions = new Map();
    if (data.actions) for (const k of Object.keys(data.actions)) actions.set(k, data.actions[k]);

    const seed = data.seed || (this.game.seed || (Date.now().toString() + this.game.currentTurn));
    // 既に performMovePhase() 側で位置を更新済みのため、resolveTurn には autoMoves を渡して解決のみ行う
    const result = this.game.resolveTurn(autoMoves, actions, seed);
    this.renderer.startAnimation(result);

    for (const hit of result.hits) {
      const target = this.game.players.get(hit.targetId);
      const shooter = this.game.players.get(hit.shooterId);
      if (hit.blocked) this.log(`🛡️ ${target.name} が ${shooter.name}の弾をガード！`, 'block');
      else if (hit.isReflected) this.log(`🔁 ${target.name} が弾をリフレクト！ → ${shooter.name}に返却`, 'reflect');
      else this.log(`💥 ${shooter.name} が ${target.name} に命中！`, 'hit');
    }
    for (const [id, change] of result.mpChanges) {
      if (change > 0) {
        const p = this.game.players.get(id);
        this.log(`${p.name} がチャージ (MP+${change})`, 'charge');
      }
    }

    setTimeout(() => {
      this.updatePlayerBar();
      this.renderer.draw();
      if (this.game.currentTurn >= this.game.maxTurns) setTimeout(() => this.endGame(), 400);
      else setTimeout(() => this.startTurn(), 600);
    }, 1800);
  }

  getActionName(action) {
    const names = { charge: 'チャージ', shoot: '射撃', guard: 'ガード', reflect: 'リフレクト' };
    const dirNames = { up: '上', down: '下', left: '左', right: '右' };
    let name = names[action.type] || action.type;
    if (action.direction) name += `(${dirNames[action.direction]})`;
    return name;
  }

  // ==================== ターン管理 ====================
  startTurn() {
    this.currentPhase = 'move'; // 移動フェーズから開始
    this.selectedAction = null; this.selectedDirection = null; this.pendingAction = null;
    document.querySelectorAll('.action-btn, .dir-btn').forEach(btn => { btn.disabled = true; btn.classList.remove('selected'); });
    document.getElementById('direction-pad').classList.remove('show');
    document.getElementById('phase-text').textContent = PHASE_NAMES.move; // フェーズ表示も移動フェーズに
    document.getElementById('phase-display-large').style.borderColor = '#70a1ff'; // 色も移動フェーズに

    const notif = document.getElementById('turn-notification');
    notif.textContent = `ターン ${this.game.currentTurn + 1}`;
    notif.classList.add('show');
    setTimeout(() => notif.classList.remove('show'), 600);

    this.timeLeft = this.game.turnTime;
    this.updateTimer();
    this.performMovePhase(); // 移動フェーズを実行
  }

  performMovePhase() {
    // 全プレイヤーの自動移動を一括決定（決定論的）
    const autoMoves = this.game.computeAutoMoves();
    this.currentAutoMoves = autoMoves; // 次フェーズでホストが他プレイヤーへ送信するために保持

    const moveNotice = document.getElementById('auto-move-notice');
    moveNotice.classList.add('show');
    setTimeout(() => moveNotice.classList.remove('show'), 1200);

    for (const [id, move] of autoMoves) {
      const p = this.game.players.get(id);
      const dir = typeof move === 'string' ? move : move.dir;
      const dist = typeof move === 'string' ? 1 : move.dist;
      const dirNames = { up: '上', down: '下', left: '左', right: '右' };
      this.log(`${p.name} が${dirNames[dir]}に${dist}マス移動`, 'move');
    }

    this.renderer.playerPrevPos.clear();
    for (const [id, player] of this.game.players) this.renderer.playerPrevPos.set(id, { ...player.pos });

    // TurnResolverのresolveAutoMovesに移動処理を委譲
    // ここでは移動アニメーションのために、移動前の位置を保存し、移動後の位置を計算する
    // 実際のプレイヤー位置の更新はresolveAutoMovesで行われる
    const tempPlayers = new Map();
    for (const [id, player] of this.game.players) {
      tempPlayers.set(id, { ...player }); // プレイヤーのディープコピー
    }
    const resolver = new TurnResolver(tempPlayers, this.game.mapSize, this.game.seed + '_move_phase');
    const dummyResult = { movements: new Map() }; // movementsだけが必要
    resolver.resolveAutoMoves(autoMoves, dummyResult);

    // アニメーションのために、移動後の位置をゲームのプレイヤーオブジェクトに反映
    for (const [id, newPos] of dummyResult.movements) {
      this.game.players.get(id).pos = newPos;
    }


    this.renderer.moveArrows = autoMoves;
    this.renderer.animationPhase = 'movement';
    this.renderer.animationProgress = 0;

    // 移動後の一直線アラインメントを更新（次ターンの移動選択で考慮するため）
    this.game.updateLastAlignedTargets();

    this.animateMove(() => {
      this.renderer.moveArrows.clear();
      this.renderer.animationPhase = 'idle';
      this.startSelectPhase();
    });
  }

  animateMove(callback) {
    const startTime = performance.now();
    const duration = 400;
    const animate = (now) => {
      const elapsed = now - startTime;
      this.renderer.animationProgress = Math.min(elapsed / duration, 1);
      this.renderer.draw();
      if (this.renderer.animationProgress < 1) requestAnimationFrame(animate);
      else { this.renderer.draw(); callback(); }
    };
    requestAnimationFrame(animate);
  }

  startSelectPhase() {
    this.currentPhase = 'select';
    document.getElementById('phase-text').textContent = PHASE_NAMES.select;
    document.getElementById('phase-display-large').style.borderColor = '#ff4757';
    document.querySelectorAll('.action-btn, .dir-btn').forEach(btn => { btn.disabled = false; btn.classList.remove('selected'); });
    document.getElementById('direction-pad').classList.remove('show');
    this.isMyTurn = true;
    this.timeLeft = this.game.turnTime;
    this.updateTimer();

    // 正確なカウントダウン（requestAnimationFrame を使用）
    if (this.turnTimer) { cancelAnimationFrame(this.turnTimer); this.turnTimer = null; }
    const start = performance.now();
    const durationMs = this.game.turnTime * 1000;
    const end = start + durationMs;
    const tick = (now) => {
      const remaining = Math.max(0, end - now);
      this.timeLeft = remaining / 1000;
      this.updateTimer();
      if (this.timeLeft <= 3) document.getElementById('timer').classList.add('urgent');
      if (remaining <= 0) {
        document.getElementById('timer').classList.remove('urgent');
        this.pendingAction = this.pendingAction || { type: 'charge' };
        this.log('時間切れ: チャージになりました', 'system');
        this.updatePlayerBar();
        // クライアントはホストの turn_execute を待つ（または単独解決）
        if (this.game.isP2P && this.game.p2p && !this.game.isHost) {
          // 送信済みならホスト待ち、未送信なら送信して待つ
          if (!this.pendingActionSent) {
            if (this.game.p2p) this.game.p2p.broadcastAction(this.game.localPlayerId, this.pendingAction, this.game.currentTurn);
            this.pendingActionSent = true;
          }
          // do nothing else; host will broadcast turn_execute
        } else if (this.game.isP2P && this.game.isHost) {
          // host: proceed to gather and execute
          this.waitForActionsAndExecuteTurn();
        } else {
          this.resolveTurn();
        }
        this.turnTimer = null;
        return;
      }
      this.turnTimer = requestAnimationFrame(tick);
    };
    this.turnTimer = requestAnimationFrame(tick);
  }

  updateTimer() {
    document.getElementById('timer').textContent = Math.max(0, this.timeLeft).toFixed(1);
    document.getElementById('turn-info').textContent = `ターン ${this.game.currentTurn + 1} / ${this.game.maxTurns}`;
  }

   resolveTurn() {
     clearInterval(this.turnTimer);
     this.currentPhase = 'resolve';
     this.isMyTurn = false;
      document.getElementById('phase-text').textContent = PHASE_NAMES.resolve;
      document.getElementById('phase-display-large').style.borderColor = '#ffa502';
     document.querySelectorAll('.action-btn, .dir-btn').forEach(btn => btn.disabled = true);

     const autoMoves = new Map();
     const actions = new Map();

     // 自分の行動
     actions.set(this.game.localPlayerId, this.pendingAction);

     // P2P対戦の場合：他プレイヤーの行動を受け取る
     if (this.game.isP2P && this.game.p2p) {
       const receivedActions = this.game.p2p.getReceivedActions(this.game.currentTurn);
       for (const [playerId, action] of receivedActions) {
         actions.set(playerId, action);
       }
     }

     // CPUまたは他プレイヤーの行動
     for (const [id, player] of this.game.players) {
       if (id !== this.game.localPlayerId) {
         if (this.game.humanPlayers.has(id)) {
           // P2P: 他の人間プレイヤーの行動を受け取った場合は使用、なければ待つ
           if (!actions.has(id)) {
             // 行動がまだ受け取られていない場合はランダムを使用
             const a = this.game.getCPUAction(id);
             actions.set(id, a);
             this.log(`${player.name}: ${this.getActionName(a)}`, 'system');
           } else {
             this.log(`${player.name}: ${this.getActionName(actions.get(id))}`, 'system');
           }
         } else {
           const a = this.game.getCPUAction(id);
           actions.set(id, a);
           this.log(`${player.name}: ${this.getActionName(a)}`);
         }
       }
     }

     const seed = Date.now().toString() + this.game.currentTurn;
     const result = this.game.resolveTurn(this.currentAutoMoves || new Map(), actions, seed);
     this.renderer.startAnimation(result);

      for (const hit of result.hits) {
        const target = this.game.players.get(hit.targetId);
        const shooter = this.game.players.get(hit.shooterId);
        if (hit.blocked) this.log(`🛡️ ${target.name} が ${shooter.name}の弾をガード！`, 'block');
        else if (hit.isReflected) this.log(`🔁 ${target.name} が弾をリフレクト！ → ${shooter.name}に返却`, 'reflect');
        else this.log(`💥 ${shooter.name} が ${target.name} に命中！`, 'hit');
      }
     for (const [id, change] of result.mpChanges) {
       if (change > 0) {
         const p = this.game.players.get(id);
         this.log(`${p.name} がチャージ (MP+${change})`, 'charge');
       }
     }

     setTimeout(() => {
       this.updatePlayerBar();
       this.renderer.draw();
       if (this.game.currentTurn >= this.game.maxTurns) setTimeout(() => this.endGame(), 400);
       else setTimeout(() => this.startTurn(), 600);
     }, 1800);
   }

  endGame() {
    const rankings = this.game.getRankings();
    const list = document.getElementById('result-list');
    list.innerHTML = '';
    const medals = ['🥇', '🥈', '🥉', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟'];
    rankings.forEach((p, i) => {
      const row = document.createElement('div');
      row.className = 'result-row';
      row.innerHTML = `<span class="result-rank">${medals[i] || (i + 1)}</span><span class="result-name">${p.name}</span><span class="result-stats">得点:${p.score} | 被弾:${p.hitCount} | 発射:${p.shotCount}</span>`;
      list.appendChild(row);
    });
    document.getElementById('result-overlay').classList.remove('hidden');
  }

  log(msg, type = '') {
    const panel = document.getElementById('log-panel');
    const entry = document.createElement('div');
    entry.className = 'log-entry' + (type ? ' log-' + type : '');
    entry.textContent = `[T${this.game.currentTurn + 1}] ${msg}`;
    panel.appendChild(entry);
    panel.scrollTop = panel.scrollHeight;
    while (panel.children.length > 50) panel.removeChild(panel.firstChild);
  }
}

window.addEventListener('DOMContentLoaded', () => { new GameApp(); });
