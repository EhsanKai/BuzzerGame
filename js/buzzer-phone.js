// زنگ گوشی‌ها، سمت بازیکن. سمت راوی و توضیح مرحله‌ها در js/buzzer-host.js است.
(() => {
  const PREFIX = "buzzergame-"; // در buzzer-host.js هم هست
  const ID_KEY = "buzzergame-phone-id";
  const TEAM_KEY = "buzzergame-phone-team";
  const PENALTY = 1500; // قفل زنگ برای کسی که زودتر از باز شدن زده
  const CONNECT_TIMEOUT = 12000;
  const LOST_AFTER = 4000;

  const $ = (id) => document.getElementById(id);
  const fa = (n) => Number(n).toLocaleString("fa-IR");
  const store = {
    get(key) {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem(key, value);
      } catch {}
    },
  };

  let myId = store.get(ID_KEY);
  if (!myId) store.set(ID_KEY, (myId = Math.random().toString(36).slice(2) + Date.now().toString(36)));
  let wanted = store.get(TEAM_KEY); // تیمی که انتخاب شده؛ بعد از هر قطع و وصل دوباره همان گرفته می‌شود

  let code = "";
  let peer = null;
  let conn = null;
  let timers = [];
  let state = null; // آخرین وضعیت رسیده از راوی
  let samples = []; // { rtt, offset } برای هماهنگ کردن ساعت با راوی
  let lastPong = 0;
  let pressed = null; // شناسه‌ی دوری که در آن زنگ زده‌ایم
  let penaltyUntil = 0;
  let openTimer = null;

  // ---------- اتصال ----------
  function toCode(text) {
    return text.replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/\D/g, "");
  }

  function cleanup() {
    timers.forEach(clearTimeout); // با clearInterval یکی است
    timers = [];
    clearTimeout(openTimer);
    const p = peer;
    peer = conn = state = null;
    samples = [];
    p?.destroy();
  }

  function connect() {
    cleanup();
    if (!code) return show("code");
    const p = (peer = new Peer());
    timers.push(setTimeout(() => fail("timeout"), CONNECT_TIMEOUT));
    p.on("open", () => {
      if (peer !== p || conn) return;
      const c = (conn = p.connect(PREFIX + code, { reliable: true, serialization: "json" }));
      c.on("open", () => peer === p && connected());
      c.on("data", (msg) => peer === p && receive(msg));
      c.on("close", () => peer === p && fail("lost"));
      c.on("error", () => peer === p && fail("lost"));
    });
    p.on("error", (e) => {
      // بعد از وصل شدن به راوی، قطع شدن سرور معرفی مهم نیست
      if (peer === p && !state) fail(e.type);
    });
  }

  function connected() {
    timers.forEach(clearTimeout);
    timers = [];
    lastPong = performance.now();
    send({ t: "join", id: myId, team: wanted });
    for (let i = 0; i < 5; i++) timers.push(setTimeout(ping, i * 120));
    timers.push(
      setInterval(() => {
        if (performance.now() - lastPong > LOST_AFTER) fail("lost");
        else ping();
      }, 1000)
    );
  }

  function fail(reason) {
    cleanup();
    const messages = {
      "peer-unavailable": `اتاقی با کد ${code} باز نیست. از راوی بخواهید زنگ گوشی‌ها را روشن کند، یا کد را بررسی کنید.`,
      timeout: "اتصال برقرار نشد. مطمئن شوید این گوشی و دستگاه راوی روی یک وای‌فای هستند و VPN خاموش است.",
      lost: "اتصال قطع شد.",
      "browser-incompatible": "این مرورگر پشتیبانی نمی‌شود. با کروم یا سافاری باز کنید.",
    };
    show("connecting", `${messages[reason] || "اینترنت در دسترس نیست."} دوباره تلاش می‌کنیم…`);
    timers.push(setTimeout(connect, reason === "lost" ? 300 : 2500));
  }

  function send(msg) {
    if (conn?.open) conn.send(msg);
  }

  function ping() {
    send({ t: "ping", t0: performance.now() });
  }

  function receive(msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.t === "pong") {
      const now = (lastPong = performance.now());
      const rtt = now - msg.t0;
      samples.push({ rtt, offset: msg.now - (msg.t0 + now) / 2 });
      samples = samples.slice(-12);
    } else if (msg.t === "state") {
      state = msg;
      render();
    }
  }

  // ساعت راوی؛ دقیق‌ترین نمونه آن است که سریع‌تر رفته و برگشته
  function hostNow() {
    if (!samples.length) return null;
    return performance.now() + samples.reduce((a, b) => (b.rtt < a.rtt ? b : a)).offset;
  }

  // ---------- زنگ ----------
  function isOpen() {
    const now = hostNow();
    return state.phase === "open" && (now === null || now >= state.openAt);
  }

  function press() {
    if (!state || !state.team || state.out || performance.now() < penaltyUntil) return;
    if (state.phase === "reading" || (state.phase === "open" && !isOpen())) {
      penaltyUntil = performance.now() + PENALTY;
      setTimeout(render, PENALTY + 10);
    } else if (isOpen() && pressed !== state.round) {
      pressed = state.round;
      send({ t: "buzz", round: state.round, at: hostNow() });
      navigator.vibrate?.(80);
    }
    render();
  }

  function look(opened) {
    const s = state;
    if (performance.now() < penaltyUntil && s.phase !== "turn") return ["early", "زود زدید!", "یک لحظه صبر کنید"];
    if (s.phase === "turn" && s.turn === s.team) return ["mine", "نوبت شماست!", "جواب بدهید"];
    if (s.out && s.phase !== "idle" && s.phase !== "done") return ["wait", "این سوال تمام شد", "منتظر سوال بعدی"];
    if (s.phase === "turn") return ["wait", `نوبت «${s.turn}»`, s.rank ? `شما نفر ${fa(s.rank)} هستید` : ""];
    if (s.phase === "open" && pressed === s.round) return ["sent", "زنگ زدید", ""];
    if (opened) return ["open", "بزن!", ""];
    if (s.phase === "reading" || s.phase === "open") return ["locked", "صبر کنید", "راوی دارد سوال را می‌خواند"];
    return ["wait", "آماده باشید", "منتظر سوال بعدی"];
  }

  function show(name, message = "") {
    $("code-view").hidden = name !== "code";
    $("connecting-view").hidden = name !== "connecting";
    $("team-view").hidden = name !== "team";
    $("buzz-view").hidden = name !== "buzz";
    $("connecting-text").textContent = message || "در حال وصل شدن…";
  }

  function render() {
    if (!state) return;
    if (!state.team) return renderTeams();
    show("buzz");
    $("my-team").textContent = state.team;
    const opened = isOpen(); // فقط یک بار حساب می‌شود تا باز شدن زنگ وسط render جا نیفتد
    const [kind, title, detail] = look(opened);
    $("buzz").className = `buzz ${kind}`;
    $("buzz-title").textContent = title;
    $("buzz-detail").textContent = detail;
    // باز شدن زنگ روی همه‌ی گوشی‌ها در یک لحظه‌ی مشخص است، نه لحظه‌ی رسیدن پیام
    clearTimeout(openTimer);
    if (state.phase === "open" && !opened) openTimer = setTimeout(render, Math.max(1, state.openAt - hostNow()));
  }

  function renderTeams() {
    show("team");
    const list = $("team-list");
    list.innerHTML = "";
    state.teams.forEach((t) => {
      const b = document.createElement("button");
      b.className = "btn";
      b.disabled = t.taken;
      b.textContent = t.taken ? `${t.name} (گرفته شده)` : t.name;
      b.onclick = () => choose(t.name);
      list.append(b);
    });
    $("no-teams").hidden = state.teams.length > 0;
  }

  function choose(team) {
    wanted = team;
    store.set(TEAM_KEY, team || "");
    send({ t: "join", id: myId, team });
    keepAwake();
  }

  // تا وقتی صفحه باز است گوشی نخوابد
  function keepAwake() {
    navigator.wakeLock?.request("screen").catch(() => {});
  }

  $("buzz").addEventListener("pointerdown", press);
  $("buzz").addEventListener("keydown", (e) => {
    if (!e.repeat && (e.key === " " || e.key === "Enter")) press();
  });
  $("buzz").addEventListener("contextmenu", (e) => e.preventDefault());
  $("change-team").onclick = () => choose(null);
  $("change-code").onclick = () => {
    code = "";
    connect();
  };
  $("code-form").onsubmit = (e) => {
    e.preventDefault();
    code = toCode($("code-input").value);
    if (!code) return;
    history.replaceState(null, "", `#${code}`);
    show("connecting");
    connect();
  };

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    // ساعت بعضی گوشی‌ها هنگام خواب می‌ایستد، پس دوباره هماهنگ می‌کنیم
    samples = [];
    ping();
    if (state?.team) keepAwake();
  });
  window.addEventListener("hashchange", start);

  function start() {
    code = toCode(location.hash);
    show(code ? "connecting" : "code");
    connect();
  }
  start();
})();
