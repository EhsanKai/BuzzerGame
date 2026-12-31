// زنگ گوشی‌ها، سمت راوی: اتاق را باز می‌کند، گوشی تیم‌ها را وصل می‌کند و ترتیب زنگ‌ها را نگه می‌دارد.
// سمت گوشی در js/buzzer-phone.js است؛ اگر پیام‌ها را عوض کردید هر دو را با هم عوض کنید.
//
// مرحله‌ها: idle (سوالی باز نیست)، reading (زنگ‌ها قفل)، open (زنگ‌ها باز)،
// turn (نوبت جواب یک تیم)، done (تیمی برای جواب دادن نمانده یا جواب معلوم شده)
function createBuzzerHost({ getTeams, onChange, onFirstBuzz }) {
  const PREFIX = "buzzergame-"; // در buzzer-phone.js هم هست
  const ROOM_KEY = "buzzergame-room";
  const OPEN_DELAY = 150; // زنگ‌ها کمی بعد از دستور راوی، در یک لحظه روی همه‌ی گوشی‌ها باز می‌شوند
  const SETTLE_TIME = 250; // بعد از اولین زنگ این‌قدر صبر می‌کنیم تا زنگ‌های زودتری که دیرتر رسیده‌اند جا نمانند
  const GONE_AFTER = 5000; // گوشی‌ای که این مدت پیامی نفرستد قطع‌شده حساب می‌شود

  const host = { status: "off", code: loadCode() };
  let peer = null;
  let retryId = null;
  let busyTries = 0;
  const clients = new Set(); // { conn, id, team, seen }
  let round = { phase: "idle", id: 0, openAt: 0, queue: [], turn: null, out: new Set() };
  let settleId = null;

  function newCode() {
    return String(Math.floor(10000 + Math.random() * 90000));
  }

  // کد اتاق می‌ماند تا بعد از رفرش صفحه، گوشی‌ها خودشان دوباره وصل شوند
  function loadCode() {
    let code = null;
    try {
      code = localStorage.getItem(ROOM_KEY);
    } catch {}
    return /^\d{5}$/.test(code) ? code : saveCode(newCode());
  }

  function saveCode(code) {
    try {
      localStorage.setItem(ROOM_KEY, code);
    } catch {}
    return code;
  }

  function setStatus(status) {
    host.status = status;
    onChange();
  }

  function loadPeer() {
    if (window.Peer) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "js/vendor/peerjs.min.js";
      s.onload = resolve;
      s.onerror = () => {
        s.remove();
        reject(new Error("peerjs"));
      };
      document.head.append(s);
    });
  }

  // ---------- اتصال ----------
  host.start = async () => {
    if (host.status !== "off") return;
    setStatus("connecting");
    try {
      await loadPeer();
    } catch {
      if (host.status !== "off") retry();
      return;
    }
    if (host.status !== "off" && !peer) connect();
  };

  host.stop = () => {
    clearTimeout(retryId);
    const p = peer;
    peer = null;
    [...clients].forEach(drop);
    p?.destroy();
    setStatus("off");
  };

  function connect() {
    const p = (peer = new Peer(PREFIX + host.code));
    p.on("open", () => {
      if (peer !== p) return;
      busyTries = 0;
      setStatus("ready");
    });
    p.on("connection", (conn) => peer === p && accept(conn));
    p.on("disconnected", () => peer === p && retry());
    p.on("error", (e) => {
      if (peer !== p) return;
      if (e.type === "unavailable-id") {
        // بعد از رفرش، کد قبلی چند ثانیه مشغول می‌ماند؛ اگر آزاد نشد کد تازه می‌گیریم
        if (++busyTries >= 5) {
          busyTries = 0;
          host.code = saveCode(newCode());
        }
        retry();
      } else if (p.destroyed || p.disconnected) retry();
    });
  }

  // گوشی‌هایی که وصل‌اند با قطع شدن سرور معرفی قطع نمی‌شوند
  function retry() {
    setStatus("connecting");
    clearTimeout(retryId);
    retryId = setTimeout(() => {
      if (host.status === "off") return;
      if (!window.Peer) {
        host.status = "off";
        host.start();
      } else if (!peer || peer.destroyed) connect();
      else if (peer.disconnected) peer.reconnect();
    }, 2000);
  }

  function accept(conn) {
    const client = { conn, id: null, team: null, seen: performance.now() };
    clients.add(client);
    conn.on("data", (msg) => {
      client.seen = performance.now();
      if (msg && typeof msg === "object") receive(client, msg);
    });
    conn.on("close", () => leave(client));
    conn.on("error", () => leave(client));
  }

  function drop(client) {
    clients.delete(client);
    client.conn.close();
  }

  function leave(client) {
    if (clients.delete(client)) update();
  }

  setInterval(() => {
    const gone = [...clients].filter((c) => performance.now() - c.seen > GONE_AFTER);
    gone.forEach(drop);
    if (gone.length) update();
  }, 1000);

  // ---------- پیام‌ها ----------
  const clientOf = (team) => [...clients].find((c) => c.team === team);

  function receive(client, msg) {
    if (msg.t === "ping") {
      send(client, { t: "pong", t0: msg.t0, now: performance.now() });
    } else if (msg.t === "join") {
      client.id = String(msg.id);
      // اتصال قبلی همین گوشی که هنوز قطع‌شده حساب نشده
      [...clients].filter((c) => c !== client && c.id === client.id).forEach(drop);
      const owner = clientOf(msg.team);
      client.team = getTeams().includes(msg.team) && (!owner || owner === client) ? msg.team : null;
      update();
    } else if (msg.t === "buzz") {
      buzz(client.team, msg);
    }
  }

  function send(client, msg) {
    if (client.conn.open) client.conn.send(msg);
  }

  // وضعیت کامل هر بار برای همه فرستاده می‌شود تا گوشی‌ای که تازه وصل شده هم درست باشد
  function update() {
    const names = getTeams();
    clients.forEach((c) => {
      if (!names.includes(c.team)) c.team = null;
    });
    clients.forEach((c) => {
      const rank = round.queue.findIndex((x) => x.team === c.team);
      send(c, {
        t: "state",
        teams: names.map((name) => ({ name, taken: !!clientOf(name) && c.team !== name })),
        team: c.team,
        phase: round.phase,
        round: round.id,
        openAt: round.openAt,
        turn: round.turn,
        rank: rank + 1,
        out: round.out.has(c.team),
      });
    });
    onChange();
  }

  // ---------- زنگ‌ها ----------
  function setRound(phase, changes) {
    clearTimeout(settleId);
    settleId = null;
    round = { ...round, phase, ...changes };
    update();
  }

  function openRound() {
    // شناسه با رفرش صفحه هم تکراری نمی‌شود
    setRound("open", { id: Date.now() + Math.random(), openAt: performance.now() + OPEN_DELAY, queue: [], turn: null });
  }

  function buzz(team, msg) {
    if (!team || msg.round !== round.id || (round.phase !== "open" && round.phase !== "turn")) return;
    if (round.out.has(team) || round.queue.some((x) => x.team === team)) return;
    // زمان فشردن را گوشی با ساعت راوی می‌فرستد؛ زمان‌های نشدنی اصلاح می‌شوند
    const now = performance.now();
    const at = Number.isFinite(msg.at) ? Math.min(Math.max(msg.at, round.openAt), now) : now;
    const first = !round.queue.length;
    round.queue.push({ team, at });
    round.queue.sort((a, b) => a.at - b.at);
    if (first) {
      onFirstBuzz();
      settleId = setTimeout(() => setRound("turn", { turn: round.queue[0].team }), SETTLE_TIME);
    } else if (round.phase === "turn") update();
  }

  host.idle = () => setRound("idle", { queue: [], turn: null, out: new Set() });
  host.read = () => setRound("reading", { queue: [], turn: null, out: new Set() });
  host.lock = () => setRound("reading", { queue: [], turn: null });
  host.done = () => setRound("done", {});
  host.open = openRound;
  host.giveTurn = (team) => setRound("turn", { turn: team });

  // نوبت از تیم فعلی گرفته می‌شود: نفر بعدی صف، یا باز شدن دوباره‌ی زنگ برای بقیه.
  // اگر تیمی نمانده باشد false برمی‌گرداند.
  host.pass = () => {
    round.out.add(round.turn);
    const next = round.queue.find((x) => !round.out.has(x.team));
    if (next) host.giveTurn(next.team);
    else if (getTeams().some((t) => clientOf(t) && !round.out.has(t))) openRound();
    else {
      setRound("done", { turn: null });
      return false;
    }
    return true;
  };

  host.refresh = update;
  host.round = () => round;
  host.isConnected = (team) => !!clientOf(team);
  return host;
}
