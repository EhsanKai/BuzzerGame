// زنگ گوشی‌ها، سمت راوی: اتاق را باز می‌کند، گوشی تیم‌ها را وصل می‌کند و ترتیب زنگ‌ها را نگه می‌دارد.
// سمت گوشی در js/buzzer-phone.js است؛ اگر پیام‌ها را عوض کردید هر دو را با هم عوض کنید.
// پیام‌ها از js/buzzer-link.js می‌گذرند و ممکن است تکراری یا نامرتب برسند.
//
// مرحله‌ها: idle (سوالی باز نیست)، reading (زنگ‌ها قفل)، open (زنگ‌ها باز)،
// turn (نوبت جواب یک تیم)، done (تیمی برای جواب دادن نمانده یا جواب معلوم شده)
function createBuzzerHost({ getTeams, onChange, onFirstBuzz }) {
  const ROOM_KEY = "buzzergame-room";
  const MARGIN = 150; // حداقل صبر برای رسیدن پیام‌ها؛ کندی کندترین گوشی به آن اضافه می‌شود
  const MAX_WAIT = 1200;
  const GONE_AFTER = 7000; // گوشی‌ای که این مدت پیامی نفرستد قطع‌شده حساب می‌شود
  const startedAt = Date.now(); // اگر بازی دو جا باز باشد، گوشی‌ها به آخری گوش می‌دهند

  const host = { status: "off", code: loadCode() };
  let link = null;
  let seq = 0;
  const clients = new Map(); // شناسه‌ی گوشی ← { id, team, seen, joinSeq, rtt }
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

  // ---------- اتصال ----------
  function setStatus() {
    host.status = !link ? "off" : link.isUp() ? "ready" : "connecting";
    onChange();
  }

  host.start = () => {
    if (link) return;
    link = openBuzzerLink({ room: host.code, self: "host", onMessage: receive, onStatus: () => link && update() });
    setStatus();
  };

  host.stop = () => {
    link?.close();
    link = null;
    clients.clear();
    setStatus();
  };

  setInterval(() => {
    const gone = [...clients.values()].filter((c) => performance.now() - c.seen > GONE_AFTER);
    gone.forEach((c) => clients.delete(c.id));
    if (gone.length) update();
  }, 1000);

  // ---------- پیام‌ها ----------
  const clientOf = (team) => [...clients.values()].find((c) => c.team === team);

  function receive(msg) {
    if (typeof msg.id !== "string" || !/^\w{1,40}$/.test(msg.id)) return;
    let client = clients.get(msg.id);
    if (msg.t === "join") {
      if (!client) clients.set(msg.id, (client = { id: msg.id, team: null, joinSeq: 0, rtt: 0 }));
      client.seen = performance.now();
      if (!(msg.seq > client.joinSeq)) return;
      client.joinSeq = msg.seq;
      const owner = clientOf(msg.team);
      client.team = getTeams().includes(msg.team) && (!owner || owner === client) ? msg.team : null;
      update();
    } else if (!client) {
      // گوشی‌ای که نمی‌شناسیم (مثلاً بعد از رفرش این صفحه) باید دوباره خودش را معرفی کند
      send(msg.id, { t: "who" });
    } else {
      client.seen = performance.now();
      if (msg.t === "ping") {
        if (Number.isFinite(msg.rtt)) client.rtt = msg.rtt;
        send(msg.id, { t: "pong", t0: msg.t0, now: performance.now(), seq });
      } else if (msg.t === "buzz") buzz(client.team, msg);
    }
  }

  function send(id, msg) {
    link?.send(`phone/${id}`, { ...msg, host: startedAt });
  }

  // کندترین گوشی هم باید فرصت داشته باشد پیام را بگیرد یا زنگش برسد
  function patience() {
    return Math.min(MAX_WAIT, MARGIN + Math.max(0, ...[...clients.values()].map((c) => c.rtt)));
  }

  // وضعیت کامل هر بار برای همه فرستاده می‌شود تا گوشی‌ای که تازه وصل شده هم درست باشد
  function update() {
    const names = getTeams();
    clients.forEach((c) => {
      if (!names.includes(c.team)) c.team = null;
    });
    seq = Math.max(seq + 1, Date.now());
    clients.forEach((c) => {
      const rank = round.queue.findIndex((x) => x.team === c.team);
      send(c.id, {
        t: "state",
        seq,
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
    setStatus();
  }

  // ---------- زنگ‌ها ----------
  function setRound(phase, changes) {
    clearTimeout(settleId);
    settleId = null;
    round = { ...round, phase, ...changes };
    update();
  }

  function openRound() {
    // شناسه با رفرش صفحه هم تکراری نمی‌شود؛ زنگ‌ها کمی بعد، در یک لحظه روی همه‌ی گوشی‌ها باز می‌شوند
    setRound("open", { id: Date.now() + Math.random(), openAt: performance.now() + patience(), queue: [], turn: null });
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
      // کمی صبر می‌کنیم تا زنگ‌های زودتری که دیرتر می‌رسند جا نمانند
      settleId = setTimeout(() => setRound("turn", { turn: round.queue[0].team }), patience());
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
  host.linkCount = () => link?.count() || 0;
  host.round = () => round;
  host.isConnected = (team) => !!clientOf(team);
  return host;
}
