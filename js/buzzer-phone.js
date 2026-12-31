// زنگ گوشی‌ها، سمت بازیکن. سمت راوی و توضیح مرحله‌ها در js/buzzer-host.js است.
(() => {
  const ID_KEY = "buzzergame-phone-id";
  const TEAM_KEY = "buzzergame-phone-team";
  const PENALTY = 1500; // قفل زنگ برای کسی که زودتر از باز شدن زده
  const LOST_AFTER = 6000;
  const NO_NETWORK_AFTER = 10000;
  const NO_ROOM_AFTER = 4000;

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
  let link = null;
  let hostId = 0; // کدام صفحه‌ی راوی؛ بعد از رفرش آن عوض می‌شود
  let startedAt = 0; // شروع آخرین تلاش برای وصل شدن
  let upAt = 0; // از کی به سرویس واسط وصل‌ایم؛ صفر یعنی نیستیم
  let seq = 0;
  let state = null; // آخرین وضعیت رسیده از راوی
  let samples = []; // { rtt, offset } برای هماهنگ کردن ساعت با راوی
  let lastPong = 0;
  let newestPing = 0;
  let rtts = []; // سرعت رسیدن اولین جواب هر ping؛ جواب‌های تکراری سرویس‌های کندتر مهم نیستند
  let missed = 0;
  let pressed = null; // شناسه‌ی دوری که در آن زنگ زده‌ایم
  let penaltyUntil = 0;
  let openTimer = null;

  // ---------- اتصال ----------
  function toCode(text) {
    return text.replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[٠-٩]/g, (d) => "٠١٢٣٤٥٦٧٨٩".indexOf(d)).replace(/\D/g, "");
  }

  function connect() {
    link?.close();
    link = null;
    clearTimeout(openTimer);
    state = null;
    samples = [];
    hostId = upAt = 0;
    if (!code) return show("code");
    show("connecting");
    startedAt = performance.now();
    link = openBuzzerLink({ room: code, self: `phone/${myId}`, onMessage: receive, onStatus });
  }

  function onStatus() {
    if (!link?.isUp()) upAt = 0;
    else {
      upAt ||= performance.now();
      join();
    }
  }

  // هر ثانیه: یا حال راوی را می‌پرسیم، یا اگر هنوز وصل نیستیم دوباره خودمان را معرفی می‌کنیم
  setInterval(() => {
    if (!link) return;
    const now = performance.now();
    if (state && now - lastPong > LOST_AFTER) {
      state = null;
      samples = [];
      startedAt = now;
      if (upAt) upAt = now;
      show("connecting", "اتصال قطع شد. دوباره تلاش می‌کنیم…");
    }
    if (state) return ping();
    join();
    if (upAt && now - upAt > NO_ROOM_AFTER)
      show("connecting", `اتاقی با کد ${code} پیدا نشد. از راوی بخواهید صفحه‌ی بازی را باز نگه دارد و زنگ گوشی‌ها را روشن کند، یا کد را بررسی کنید.`);
    else if (!upAt && now - startedAt > NO_NETWORK_AFTER)
      show("connecting", "به سرویس زنگ وصل نشدیم. اینترنت گوشی را بررسی کنید، یا یک بار با وای‌فای و یک بار با اینترنت خود گوشی امتحان کنید.");
  }, 1000);

  function send(msg) {
    link?.send("host", { ...msg, id: myId });
  }

  function join() {
    seq = Math.max(seq + 1, Date.now());
    send({ t: "join", seq, team: wanted });
  }

  function ping() {
    send({ t: "ping", t0: performance.now(), rtt: rtts.length ? Math.max(...rtts) : undefined });
  }

  function receive(msg) {
    // اگر بازی دو جا باز باشد فقط به آخری گوش می‌دهیم
    if (!(msg.host >= hostId)) return;
    if (msg.host > hostId) {
      hostId = msg.host;
      samples = [];
      state = null;
    }
    const now = performance.now();
    if (msg.t === "who") join();
    else if (msg.t === "pong") {
      lastPong = now;
      const rtt = now - msg.t0;
      samples.push({ rtt, offset: msg.now - (msg.t0 + now) / 2 });
      samples = samples.slice(-20);
      if (msg.t0 > newestPing) {
        newestPing = msg.t0;
        rtts = [...rtts, rtt].slice(-8);
        // اگر وضعیت تازه‌ی راوی به ما نرسیده باشد دوباره می‌خواهیم
        missed = state && msg.seq > state.seq ? missed + 1 : 0;
        if (missed >= 2) join();
      }
    } else if (msg.t === "state") {
      if (state && msg.seq <= state.seq) return;
      const first = !state;
      state = msg;
      if (first) {
        lastPong = now;
        for (let i = 0; i < 5; i++) setTimeout(ping, i * 150);
      }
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
      // چند بار فرستاده می‌شود تا گم شدن یک پیام زنگ را از بین نبرد؛ راوی تکراری‌ها را کنار می‌گذارد
      const buzz = { t: "buzz", round: state.round, at: hostNow() };
      send(buzz);
      setTimeout(send, 200, buzz);
      setTimeout(send, 600, buzz);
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
    join();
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
    connect();
  };

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    // ساعت بعضی گوشی‌ها هنگام خواب می‌ایستد، پس دوباره هماهنگ می‌کنیم
    samples = [];
    if (state) ping();
    if (state?.team) keepAwake();
  });
  window.addEventListener("hashchange", start);

  function start() {
    code = toCode(location.hash);
    connect();
  }
  start();
})();
