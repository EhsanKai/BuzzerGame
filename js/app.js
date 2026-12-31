(() => {
  const STORAGE_KEY = "buzzergame-state";
  const EDITS_KEY = "buzzergame-question-edits";
  const SET_KEY = "buzzergame-question-set";
  const QUESTION_TIME = 30; // ثانیه

  const $ = (id) => document.getElementById(id);
  const fa = (n) => Number(n).toLocaleString("fa-IR");
  const LETTERS = ["الف", "ب", "ج", "د"];

  // سری‌های پیش‌فرض در QUESTION_SETS هستند؛ سوال‌های واردشده یک سری جدا با شناسه‌ی "imported" می‌شوند
  let questionSet = loadQuestionSet();
  let categories; // دسته‌های سری انتخاب‌شده، بعد از خواندن state مقدار می‌گیرد
  const totalQuestions = () => categories.length * POINTS.length;

  function loadQuestionSet() {
    try {
      return validateSet(JSON.parse(localStorage.getItem(SET_KEY)));
    } catch {
      return null;
    }
  }

  // قوانین بازی پیشرفته؛ قانون تازه را اینجا اضافه کنید
  const ADVANCED = {
    specialCount: 3, // تعداد سوال‌های ویژه که تصادفی انتخاب می‌شوند
    correctMultiplier: 2, // ضریب امتیاز جواب درست در سوال ویژه
    wrongPenalty: 1, // ضریب امتیاز منفی جواب غلط در سوال ویژه
  };
  const ADVANCED_RULES = [
    `${fa(ADVANCED.specialCount)} سوال به‌صورت تصادفی «سوال ویژه» ⭐ می‌شوند و تا باز نشوند معلوم نیستند.`,
    `در سوال ویژه، جواب درست ${fa(ADVANCED.correctMultiplier)} برابر امتیاز دارد.`,
    "در سوال ویژه، تیمی که غلط جواب بدهد به اندازه‌ی امتیاز سوال امتیاز منفی می‌گیرد.",
  ];

  // state.used: کلید "دسته-ردیف" ← { winner: اندیس تیم درست یا -1, wrong: اندیس تیم‌های غلط }
  // state.special: کلید سوال‌های ویژه‌ی بازی پیشرفته
  let state = load() || freshState();
  let current = null; // { c, r, attempts, editing }
  let timer = { left: 0, id: null, running: false };
  let newCtl = null; // AbortController سوال جایگزینی که الان در حال ساخته شدن است
  const rejected = {}; // متن سوال‌هایی که کنار گذاشته شده‌اند، برای هر دسته

  function freshState() {
    return { phase: "setup", teams: [], used: {}, special: [], settings: defaultSettings() };
  }

  function defaultSettings() {
    return { timer: true, secondChance: false, advanced: false, buzzers: false, setId: QUESTION_SETS[0].id };
  }

  function categoriesFor(id) {
    if (id === "imported" && questionSet) return questionSet.categories;
    return (QUESTION_SETS.find((x) => x.id === id) || QUESTION_SETS[0]).categories;
  }

  function load() {
    try {
      const s = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (!s || !Array.isArray(s.teams) || !s.used) return null;
      s.settings = { ...defaultSettings(), ...s.settings };
      s.special = Array.isArray(s.special) ? s.special : [];
      // نسخه‌های قبلی سری انتخابی نداشتند: اگر سوالی وارد شده بود همان در حال استفاده بود
      if (!s.settings.setId || (s.settings.setId === "imported" && !questionSet))
        s.settings.setId = questionSet && !s.settings.setId ? "imported" : QUESTION_SETS[0].id;
      // نسخه‌های قبلی فقط اندیس تیم برنده را نگه می‌داشتند
      for (const k in s.used) if (typeof s.used[k] === "number") s.used[k] = { winner: s.used[k], wrong: [] };
      return s;
    } catch {
      return null;
    }
  }

  categories = categoriesFor(state.settings.setId);

  // سوال‌های ویرایش‌شده برای هر سری جدا ذخیره می‌شوند تا در بازی‌های بعدی هم بمانند
  let edits = {};
  try {
    edits = JSON.parse(localStorage.getItem(EDITS_KEY)) || {};
  } catch {}
  // نسخه‌های قبلی ویرایش‌ها را بدون سری نگه می‌داشتند (کلیدهایی مثل "0-1")
  if (Object.keys(edits).some((k) => /^\d+-\d+$/.test(k))) {
    edits = { [questionSet ? "imported" : QUESTION_SETS[0].id]: edits };
  }
  const setEdits = () => (edits[state.settings.setId] ||= {});

  function saveEdits() {
    try {
      localStorage.setItem(EDITS_KEY, JSON.stringify(edits));
    } catch {}
  }

  function getQuestion(c, r) {
    return setEdits()[`${c}-${r}`] || categories[c].questions[r];
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {}
  }

  const isSpecial = (key) => state.special.includes(key);

  const buzzer = createBuzzerHost({
    getTeams: () => state.teams.map((t) => t.name),
    onChange: () => renderBuzzers(),
    onFirstBuzz: () => {
      beep();
      stopTimer();
      updateTimer();
    },
  });

  // امتیاز هر تیم از روی نتیجه‌ی سوال‌ها حساب می‌شود، نه با جمع و تفریق تک‌تک
  function recalcScores() {
    state.teams.forEach((t) => (t.score = 0));
    for (const key in state.used) {
      const base = POINTS[Number(key.split("-")[1])];
      const { winner, wrong } = state.used[key];
      const special = isSpecial(key);
      const team = (i) => state.teams[i];
      if (winner >= 0 && team(winner)) team(winner).score += special ? base * ADVANCED.correctMultiplier : base;
      if (special) wrong.forEach((i) => team(i) && (team(i).score -= base * ADVANCED.wrongPenalty));
    }
  }

  function resetGame() {
    state.used = {};
    state.special = [];
    if (state.settings.advanced) {
      const keys = categories.flatMap((_, c) => POINTS.map((_, r) => `${c}-${r}`));
      for (let i = 0; i < ADVANCED.specialCount && keys.length; i++) {
        state.special.push(keys.splice(Math.floor(Math.random() * keys.length), 1)[0]);
      }
    }
    recalcScores();
  }

  function showScreen(name) {
    $("setup").classList.toggle("hidden", name !== "setup");
    $("board-screen").classList.toggle("hidden", name !== "board");
    $("end-screen").classList.toggle("hidden", name !== "end");
    state.phase = name;
    save();
    if (name === "setup") renderSetup();
    if (name === "board") renderBoard();
    if (name === "end") renderEnd();
  }

  // ---------- مرحله‌ی تیم‌ها ----------
  function renderSetup() {
    const list = $("team-list");
    list.innerHTML = "";
    state.teams.forEach((t, i) => {
      const li = document.createElement("li");
      const name = document.createElement("span");
      name.textContent = `${fa(i + 1)}. ${t.name}`;
      const del = document.createElement("button");
      del.className = "icon-btn";
      del.title = "حذف";
      del.textContent = "🗑";
      del.onclick = () => {
        state.teams.splice(i, 1);
        save();
        renderSetup();
      };
      li.append(name, del);
      list.append(li);
    });
    renderSetInfo();
    buzzer.refresh(); // فهرست تیم‌ها روی گوشی‌ها
    $("opt-timer").checked = state.settings.timer;
    $("opt-second").checked = state.settings.secondChance;
    $("opt-advanced").checked = state.settings.advanced;
    $("adv-rules").classList.toggle("hidden", !state.settings.advanced);
    updateSiteLink();
    const enough = state.teams.length >= 2;
    $("start-btn").disabled = !enough;
    $("setup-hint").classList.toggle("hidden", enough);
  }

  $("team-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const input = $("team-input");
    const name = input.value.trim();
    if (!name) return;
    const dup = state.teams.some((t) => t.name === name);
    $("dup-hint").classList.toggle("hidden", !dup);
    if (dup) return;
    state.teams.push({ name, score: 0 });
    input.value = "";
    input.focus();
    save();
    renderSetup();
  });

  // ---------- وارد کردن سوال ----------
  // ی و ک عربی را به فارسی تبدیل می‌کند
  function clean(v) {
    return typeof v === "string" ? v.replace(/ي/g, "ی").replace(/ك/g, "ک").trim() : "";
  }

  // متن را می‌خواند، حتی اگر داخل ```json یا همراه توضیح باشد
  function parseJson(text) {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start < 0 || end < start) throw new Error("متن JSON پیدا نشد. مطمئن شوید کل خروجی را کپی کرده‌اید.");
    try {
      return JSON.parse(text.slice(start, end + 1));
    } catch (e) {
      throw new Error("متن JSON خراب است و خوانده نشد. از هوش مصنوعی بخواهید خروجی را به‌صورت JSON معتبر تکرار کند.");
    }
  }

  function parseSet(text) {
    return validateSet(parseJson(text), true);
  }

  // سوال مرتب‌شده را برمی‌گرداند و اگر ایرادی داشته باشد خطای قابل‌فهم پرتاب می‌کند
  function validateQuestion(item) {
    const q = clean(item && item.q);
    if (!q) throw new Error("متن سوال خالی است.");
    const options = Array.isArray(item.options) ? item.options.map(clean) : [];
    if (options.length !== 4 || options.some((o) => !o)) throw new Error("باید دقیقاً ۴ گزینه‌ی پر داشته باشد.");
    if (new Set(options).size !== 4) throw new Error("گزینه‌ها تکراری هستند.");
    const out = { q, options };
    const note = clean(item.note);
    if (note) out.note = note;
    return out;
  }

  // اگر strict باشد، به‌جای null خطای قابل‌فهم پرتاب می‌کند
  function validateSet(data, strict = false) {
    const fail = (msg) => {
      if (strict) throw new Error(msg);
      return null;
    };
    if (!data || !Array.isArray(data.categories)) return fail("فیلد «categories» پیدا نشد.");
    if (data.categories.length < 1 || data.categories.length > 12)
      return fail("تعداد دسته‌ها باید بین ۱ تا ۱۲ باشد.");
    const cats = [];
    for (const [ci, cat] of data.categories.entries()) {
      const where = `دسته‌ی ${fa(ci + 1)}`;
      const name = clean(cat && cat.name);
      if (!name) return fail(`${where}: نام دسته خالی است.`);
      if (!Array.isArray(cat.questions) || cat.questions.length !== POINTS.length)
        return fail(`دسته‌ی «${name}» باید دقیقاً ${fa(POINTS.length)} سوال داشته باشد.`);
      const questions = [];
      for (const [qi, item] of cat.questions.entries()) {
        try {
          questions.push(validateQuestion(item));
        } catch (e) {
          return fail(`دسته‌ی «${name}»، سوال ${fa(POINTS[qi])} امتیازی: ${e.message}`);
        }
      }
      const out = { name, icon: clean(cat.icon) || "❓", questions };
      // سوال‌های ذخیره اختیاری‌اند؛ اگر ایراد داشته باشند فقط کنار گذاشته می‌شوند
      if (Array.isArray(cat.spares)) {
        out.spares = POINTS.map((_, i) => {
          try {
            return validateQuestion(cat.spares[i]);
          } catch {
            return null;
          }
        });
      }
      cats.push(out);
    }
    return { title: clean(data.title), categories: cats };
  }

  // سوال‌های واردشده را ذخیره و انتخاب می‌کند؛ با null حذفشان می‌کند و به سری اول برمی‌گردد
  function setQuestionSet(set) {
    questionSet = set;
    try {
      if (set) localStorage.setItem(SET_KEY, JSON.stringify(set));
      else localStorage.removeItem(SET_KEY);
    } catch {}
    // ویرایش‌های قبلی مال سوال‌های واردشده‌ی دیگری بودند
    delete edits.imported;
    saveEdits();
    selectSet(set ? "imported" : QUESTION_SETS[0].id);
  }

  function selectSet(id) {
    state.settings.setId = id;
    categories = categoriesFor(id);
    resetGame();
    save();
    updateSiteLink();
  }

  function renderSetInfo() {
    const list = $("set-list");
    list.innerHTML = "";
    const options = QUESTION_SETS.map((x) => ({ id: x.id, title: x.title, cats: x.categories }));
    if (questionSet)
      options.push({ id: "imported", title: `واردشده${questionSet.title ? `: «${questionSet.title}»` : ""}`, cats: questionSet.categories });
    options.forEach((o) => {
      const label = document.createElement("label");
      label.className = "check set-option";
      const input = document.createElement("input");
      input.type = "radio";
      input.name = "question-set";
      input.value = o.id;
      input.checked = o.id === state.settings.setId;
      input.onchange = () => selectSet(o.id);
      const text = document.createElement("span");
      text.textContent = o.title;
      const count = document.createElement("span");
      count.className = "muted small";
      count.textContent = ` (${fa(o.cats.length)} دسته، ${fa(o.cats.length * POINTS.length)} سوال)`;
      text.append(count);
      label.append(input, text);
      list.append(label);
    });
    $("set-reset").classList.toggle("hidden", !questionSet);
    $("set-reset").textContent = "حذف سوال‌های واردشده";
    $("set-reset").dataset.armed = "";
  }

  function toggleImport(show) {
    $("import-panel").classList.toggle("hidden", !show);
    $("import-open").classList.toggle("hidden", show);
    $("import-error").classList.add("hidden");
    if (!show) {
      $("import-text").value = "";
      $("import-file").value = "";
    }
  }

  function importText(text) {
    try {
      setQuestionSet(parseSet(text));
      toggleImport(false);
      renderSetup();
    } catch (e) {
      $("import-error").textContent = e.message;
      $("import-error").classList.remove("hidden");
    }
  }

  $("import-open").onclick = () => toggleImport(true);
  $("import-cancel").onclick = () => toggleImport(false);
  $("import-go").onclick = () => importText($("import-text").value);
  $("import-file").onchange = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      $("import-text").value = reader.result;
      importText(reader.result);
    };
    reader.readAsText(file);
  };

  // برای جلوگیری از کلیک اشتباه، بازگشت به پیش‌فرض دو بار زدن لازم دارد
  $("set-reset").onclick = () => {
    const btn = $("set-reset");
    if (!btn.dataset.armed) {
      btn.dataset.armed = "1";
      btn.textContent = "سوال‌های واردشده پاک می‌شوند. دوباره بزنید";
      return;
    }
    setQuestionSet(null);
    renderSetup();
  };

  $("opt-timer").onchange = (e) => {
    state.settings.timer = e.target.checked;
    save();
  };
  $("opt-second").onchange = (e) => {
    state.settings.secondChance = e.target.checked;
    save();
  };

  $("opt-advanced").onchange = (e) => {
    state.settings.advanced = e.target.checked;
    $("adv-rules").classList.toggle("hidden", !e.target.checked);
    save();
  };
  $("opt-buzzers").onchange = (e) => {
    state.settings.buzzers = e.target.checked;
    save();
    if (e.target.checked) {
      buzzer.start();
      toggleJoin(true);
    } else buzzer.stop();
  };
  ADVANCED_RULES.forEach((rule) => {
    const li = document.createElement("li");
    li.textContent = rule;
    $("adv-rules").append(li);
  });

  $("start-btn").onclick = () => {
    resetGame();
    showScreen("board");
  };

  // ---------- زنگ گوشی‌ها ----------
  // از روی فایل، گوشی‌ها نشانی‌ای برای باز کردن ندارند و صفحه‌ی claude.ai هم اتصال به بیرون را می‌بندد
  const buzzersSupported = location.protocol.startsWith("http") && !window.claude;
  const buzzersOn = () => buzzersSupported && state.settings.buzzers;

  function toggleJoin(show) {
    $("join-modal").classList.toggle("hidden", !show);
    if (show) renderBuzzers();
  }
  $("join-open").onclick = () => toggleJoin(true);
  $("buzz-btn").onclick = () => toggleJoin(true);
  $("join-close").onclick = () => toggleJoin(false);

  function renderBuzzers() {
    const names = state.teams.map((t) => t.name);
    const count = names.filter(buzzer.isConnected).length;
    const summary = `${fa(count)} از ${fa(names.length)} تیم وصل است`;
    $("opt-buzzers").checked = buzzersOn();
    $("opt-buzzers").disabled = !buzzersSupported;
    $("buzz-unsupported").classList.toggle("hidden", buzzersSupported);
    $("buzz-setup").classList.toggle("hidden", !buzzersOn());
    $("buzz-setup-status").textContent = summary;
    $("buzz-btn").classList.toggle("hidden", !buzzersOn());
    $("buzz-btn").textContent = `🔔 ${fa(count)} از ${fa(names.length)}`;
    renderJoin(names);
    renderBuzzPanel(count);
  }

  function renderJoin(names) {
    if ($("join-modal").classList.contains("hidden")) return;
    const url = new URL("buzz.html", location.href);
    url.search = "";
    url.hash = buzzer.code;
    if ($("join-qr").dataset.url !== url.href) {
      const qr = qrcode(0, "M");
      qr.addData(url.href);
      qr.make();
      $("join-qr").innerHTML = qr.createSvgTag({ scalable: true, margin: 8 });
      $("join-qr").dataset.url = url.href;
    }
    $("join-url").href = url.href;
    $("join-url").textContent = url.host + url.pathname;
    $("join-code").textContent = [...buzzer.code].map(fa).join("");
    $("join-status").textContent =
      buzzer.status === "ready" ? `اتاق باز است (${fa(buzzer.linkCount())} از ${fa(BUZZER_BROKERS.length)} سرویس واسط وصل). گوشی‌ها فقط اینترنت لازم دارند.` : "در حال باز کردن اتاق… (اینترنت لازم است)";
    const list = $("join-teams");
    list.innerHTML = "";
    names.forEach((name) => {
      const li = document.createElement("li");
      const on = buzzer.isConnected(name);
      li.className = on ? "on" : "";
      const n = document.createElement("span");
      n.textContent = name;
      const s = document.createElement("span");
      s.textContent = on ? "✓ وصل" : "منتظر…";
      li.append(n, s);
      list.append(li);
    });
  }

  function renderBuzzPanel(count) {
    const active = !!(buzzersOn() && current && !current.editing && !current.revealed);
    $("m-buzz").classList.toggle("hidden", !active);
    // کنار «باز کردن زنگ‌ها» کم‌رنگ می‌شود تا جواب اشتباهی لو نرود
    $("m-reveal").classList.toggle("btn-primary", !active);
    $("m-reveal").classList.toggle("btn-ghost", active);
    if (!active) return;
    const { phase, turn, queue, out } = buzzer.round();
    $("m-buzz").classList.toggle("turn", phase === "turn");
    $("m-buzz-status").textContent = !count
      ? "هیچ گوشی‌ای وصل نیست."
      : { open: "🔔 زنگ‌ها باز است…", turn: `🔔 نوبت «${turn}»`, done: "تیم دیگری برای جواب دادن نمانده." }[phase] || "زنگ‌ها قفل است. سوال را بخوانید و بعد بازشان کنید.";
    $("m-buzz-open").classList.toggle("hidden", phase !== "reading" || !count);
    $("m-buzz-next").classList.toggle("hidden", phase !== "turn");
    $("m-buzz-reset").classList.toggle("hidden", phase === "reading");
    const list = $("m-buzz-queue");
    list.innerHTML = "";
    if (phase !== "turn") return;
    queue.forEach((x, i) => {
      const li = document.createElement("li");
      const b = document.createElement("button");
      b.type = "button";
      b.className = x.team === turn ? "on" : out.has(x.team) ? "out" : "";
      b.disabled = out.has(x.team);
      b.title = "نوبت را به این تیم بده";
      b.onclick = () => buzzer.giveTurn(x.team);
      const name = document.createElement("span");
      name.className = "name";
      name.textContent = `${fa(i + 1)}. ${x.team}`;
      const gap = document.createElement("span");
      gap.className = "gap";
      if (i) gap.textContent = gapText(x.at - queue[i - 1].at, x.at - queue[0].at);
      b.append(name, gap);
      li.append(b);
      list.append(li);
    });
  }

  // دقت هماهنگی ساعت گوشی‌ها چند صدم ثانیه است؛ فاصله‌ی کمتر از آن را راوی قضاوت می‌کند
  function gapText(fromPrevious, fromFirst) {
    const seconds = (fromFirst / 1000).toLocaleString("fa-IR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return fromPrevious < 50 ? "تقریباً هم‌زمان با قبلی" : `${seconds} ثانیه بعد`;
  }

  // ---------- بردن بازی به سایت ----------
  // سوال‌های ساخته‌شده در claude.ai (با ویرایش‌ها) و تیم‌ها، فشرده در خود لینک به سایت می‌روند
  const SITE_URL = "https://ehsankai.github.io/BuzzerGame/";
  const LINK_PREFIX = "#game=";

  async function pipe(bytes, stream) {
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
  }

  async function encodeGame() {
    const id = state.settings.setId;
    const game = { teams: state.teams.map((t) => t.name) };
    if (id !== "imported" && !Object.keys(setEdits()).length) game.setId = id;
    else
      game.set = {
        title: id === "imported" ? questionSet.title : QUESTION_SETS.find((x) => x.id === id).title,
        categories: categories.map((cat, c) => ({ ...cat, questions: cat.questions.map((_, r) => getQuestion(c, r)) })),
      };
    const bytes = await pipe(new TextEncoder().encode(JSON.stringify(game)), new CompressionStream("deflate-raw"));
    let text = "";
    bytes.forEach((b) => (text += String.fromCharCode(b)));
    return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  async function decodeGame(text) {
    const raw = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    const bytes = await pipe(Uint8Array.from(raw, (ch) => ch.charCodeAt(0)), new DecompressionStream("deflate-raw"));
    return JSON.parse(new TextDecoder().decode(bytes));
  }

  async function updateSiteLink() {
    if (buzzersSupported) return;
    try {
      $("site-link").href = SITE_URL + LINK_PREFIX + (await encodeGame());
    } catch {
      $("site-link").href = SITE_URL;
    }
  }

  $("site-copy").onclick = async () => {
    try {
      await navigator.clipboard.writeText($("site-link").href);
      $("site-copy").textContent = "✓ کپی شد";
    } catch {
      $("site-copy").textContent = "کپی نشد";
    }
    setTimeout(() => ($("site-copy").textContent = "کپی لینک"), 2000);
  };

  // بازی‌ای که با لینک آمده جای بازی فعلی این مرورگر را می‌گیرد
  async function openLinkedGame() {
    if (!location.hash.startsWith(LINK_PREFIX)) return;
    const text = location.hash.slice(LINK_PREFIX.length);
    history.replaceState(null, "", location.pathname + location.search);
    try {
      const game = await decodeGame(text);
      if (game.set) setQuestionSet(validateSet(game.set, true));
      else if (QUESTION_SETS.some((x) => x.id === game.setId)) selectSet(game.setId);
      const names = (Array.isArray(game.teams) ? game.teams : []).map((n) => clean(n).slice(0, 30)).filter(Boolean);
      if (names.length) state.teams = [...new Set(names)].map((name) => ({ name, score: 0 }));
      resetGame();
      if (current) closeModal();
      if (buzzersSupported) {
        state.settings.buzzers = true;
        buzzer.start();
      }
      showScreen("setup");
    } catch {
      showScreen("setup");
      toggleImport(true);
      $("import-error").textContent = "لینک بازی ناقص است و سوال‌ها خوانده نشد. لینک را دوباره از claude.ai باز یا کپی کنید.";
      $("import-error").classList.remove("hidden");
    }
  }
  window.addEventListener("hashchange", openLinkedGame);

  let audio = null;
  function beep() {
    try {
      audio ||= new AudioContext();
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = "square";
      osc.frequency.value = 660;
      gain.gain.setValueAtTime(0.15, audio.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.4);
      osc.connect(gain).connect(audio.destination);
      osc.start();
      osc.stop(audio.currentTime + 0.4);
    } catch {}
  }

  $("m-buzz-open").onclick = () => {
    buzzer.open();
    if (state.settings.timer) startTimer();
  };
  $("m-buzz-next").onclick = () => {
    if (buzzer.pass() && state.settings.timer) startTimer();
  };
  $("m-buzz-reset").onclick = () => {
    buzzer.read();
    resetTimer();
  };

  // ---------- جدول ----------
  // در صفحه‌های باریک (گوشی) جدول چرخانده می‌شود: هر دسته یک ردیف
  const narrow = window.matchMedia("(max-width: 700px)");
  narrow.addEventListener("change", () => state.phase === "board" && renderBoard());

  function catHead(cat) {
    const h = document.createElement("div");
    h.className = "cat-head";
    h.innerHTML = `<span class="ico"></span><span class="nm"></span>`;
    h.querySelector(".ico").textContent = cat.icon;
    h.querySelector(".nm").textContent = cat.name;
    return h;
  }

  function cell(c, r) {
    const btn = document.createElement("button");
    btn.className = "cell";
    const key = `${c}-${r}`;
    if (key in state.used) {
      btn.classList.add("used");
      btn.title = "ویرایش امتیاز این سوال";
      const w = state.used[key].winner;
      const name = w >= 0 && state.teams[w] ? state.teams[w].name : "—";
      btn.textContent = isSpecial(key) ? `⭐ ${name}` : name;
    } else {
      btn.textContent = fa(POINTS[r]);
    }
    btn.onclick = () => openQuestion(c, r);
    return btn;
  }

  function renderBoard() {
    const board = $("board");
    board.innerHTML = "";
    board.classList.toggle("rotated", narrow.matches);

    if (narrow.matches) {
      categories.forEach((cat, c) => {
        board.append(catHead(cat));
        POINTS.forEach((_, r) => board.append(cell(c, r)));
      });
    } else {
      board.style.setProperty("--cols", categories.length);
      categories.forEach((cat) => board.append(catHead(cat)));
      POINTS.forEach((_, r) => categories.forEach((_, c) => board.append(cell(c, r))));
    }

    renderScores();
    const left = totalQuestions() - Object.keys(state.used).length;
    $("remaining").textContent = `${fa(left)} سوال باقی مانده`;
  }

  function renderScores() {
    const sb = $("scoreboard");
    sb.innerHTML = "";
    const max = Math.max(...state.teams.map((t) => t.score));
    const anyLead = state.teams.some((t) => t.score !== max);
    state.teams.forEach((t) => {
      const d = document.createElement("div");
      d.className = "score-card" + (anyLead && t.score === max ? " leader" : "") + (t.score < 0 ? " negative" : "");
      const n = document.createElement("div");
      n.className = "name";
      n.textContent = t.name;
      const p = document.createElement("div");
      p.className = "pts";
      p.textContent = fa(t.score);
      d.append(n, p);
      sb.append(d);
    });
  }

  function toggleEndConfirm(show) {
    $("end-btn").classList.toggle("hidden", show);
    $("end-confirm").classList.toggle("hidden", !show);
  }
  $("end-btn").onclick = () => toggleEndConfirm(true);
  $("end-no").onclick = () => toggleEndConfirm(false);
  $("end-yes").onclick = () => {
    toggleEndConfirm(false);
    showScreen("end");
  };

  // ---------- پنجره‌ی سوال ----------
  function openQuestion(c, r) {
    // سوالی که قبلاً جواب داده شده در حالت ویرایش باز می‌شود
    const key = `${c}-${r}`;
    const editing = key in state.used;
    current = { c, r, attempts: 0, editing };
    const cat = categories[c];
    const item = getQuestion(c, r);
    showPane("view");
    $("m-new-error").classList.add("hidden");
    $("m-cat").textContent = `${cat.icon} ${cat.name}`;
    const special = isSpecial(key);
    const base = POINTS[r];
    $("m-points").textContent = special ? `${fa(base)} × ${fa(ADVANCED.correctMultiplier)}` : `${fa(base)} امتیاز`;
    $("m-special").classList.toggle("hidden", !special);
    $("m-special-rules").textContent = `جواب درست: ${fa(base * ADVANCED.correctMultiplier)}+ امتیاز · جواب غلط: ${fa(base * ADVANCED.wrongPenalty)}− امتیاز`;
    $("m-question").textContent = item.q;
    $("m-answer").textContent = item.options[0];
    $("m-note").textContent = item.note || "";
    $("m-note").classList.toggle("hidden", !item.note);

    // گزینه‌ی اول جواب درست است؛ ترتیب را به‌هم می‌ریزیم
    const order = item.options.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const opts = $("m-options");
    opts.innerHTML = "";
    order.forEach((oi, pos) => {
      const b = document.createElement("button");
      b.className = "option";
      b.dataset.correct = oi === 0 ? "1" : "";
      const letter = document.createElement("span");
      letter.className = "letter";
      letter.textContent = LETTERS[pos];
      const text = document.createElement("span");
      text.textContent = item.options[oi];
      b.append(letter, text);
      b.onclick = () => pick(b);
      opts.append(b);
    });
    $("m-answer-box").classList.add("hidden");
    $("m-reveal").classList.remove("hidden");
    $("m-timer-row").classList.toggle("hidden", !state.settings.timer);
    $("m-retry").classList.add("hidden");

    const prev = editing ? state.used[key] : null;
    if (special) renderSpecialResult(prev);
    else renderTeamButtons(prev);

    $("modal").classList.remove("hidden");
    if (editing) {
      reveal(null);
      if (special) {
        $("m-who").textContent = "✏️ نتیجه را اصلاح کنید و «ثبت امتیاز» را بزنید.";
      } else {
        const w = prev.winner;
        const name = w >= 0 && state.teams[w] ? `«${state.teams[w].name}»` : "هیچ تیمی";
        $("m-who").textContent = `✏️ امتیاز این سوال الان مال ${name} است. به کدام تیم برسد؟`;
      }
    } else {
      $("m-who").textContent = special ? "کدام تیم درست و کدام تیم غلط جواب داد؟" : "کدام تیم درست جواب داد؟";
      buzzer.read();
      // با زنگ گوشی، تایمر بعد از خواندن سوال و با باز شدن زنگ‌ها شروع می‌شود
      if (buzzersOn()) resetTimer();
      else if (state.settings.timer) startTimer();
    }
  }

  // سوال معمولی: با یک کلیک تیمی که درست جواب داده انتخاب می‌شود
  function renderTeamButtons(prev) {
    const teams = $("m-teams");
    teams.className = "team-buttons";
    teams.innerHTML = "";
    const owner = prev ? prev.winner : null;
    state.teams.forEach((t, i) => {
      const b = document.createElement("button");
      b.className = "btn" + (owner === i ? " current" : "");
      b.textContent = t.name;
      b.onclick = () => award({ winner: i, wrong: [] });
      teams.append(b);
    });
    const none = document.createElement("button");
    none.className = "btn none" + (owner === -1 ? " current" : "");
    none.textContent = "هیچ تیمی 🙅";
    none.onclick = () => award({ winner: -1, wrong: [] });
    teams.append(none);
  }

  // سوال ویژه: برای هر تیم «درست» یا «غلط» زده می‌شود؛ فقط یک تیم می‌تواند درست باشد
  function renderSpecialResult(prev) {
    const teams = $("m-teams");
    teams.className = "special-result";
    teams.innerHTML = "";
    const result = { winner: prev ? prev.winner : -1, wrong: prev ? [...prev.wrong] : [] };
    const rows = state.teams.map((t, i) => {
      const row = document.createElement("div");
      row.className = "result-row";
      const name = document.createElement("span");
      name.className = "result-name";
      name.textContent = t.name;
      const ok = document.createElement("button");
      ok.className = "btn small-btn mark-ok";
      ok.textContent = "✓ درست";
      const bad = document.createElement("button");
      bad.className = "btn small-btn mark-bad";
      bad.textContent = "✗ غلط";
      ok.onclick = () => {
        result.winner = result.winner === i ? -1 : i;
        result.wrong = result.wrong.filter((x) => x !== i);
        paint();
      };
      bad.onclick = () => {
        if (result.wrong.includes(i)) result.wrong = result.wrong.filter((x) => x !== i);
        else result.wrong.push(i);
        if (result.winner === i) result.winner = -1;
        paint();
      };
      row.append(name, ok, bad);
      teams.append(row);
      return { ok, bad, i };
    });
    function paint() {
      rows.forEach(({ ok, bad, i }) => {
        ok.classList.toggle("on", result.winner === i);
        bad.classList.toggle("on", result.wrong.includes(i));
      });
    }
    paint();
    const submit = document.createElement("button");
    submit.className = "btn btn-primary";
    submit.textContent = "ثبت امتیاز";
    submit.onclick = () => award({ winner: result.winner, wrong: [...result.wrong].sort((a, b) => a - b) });
    teams.append(submit);
  }

  function closeModal() {
    newCtl?.abort();
    stopTimer();
    $("modal").classList.add("hidden");
    current = null;
    buzzer.idle();
  }

  $("m-close").onclick = closeModal;

  // name: "view" خود سوال، "edit" فرم راستی‌آزمایی، "new" ساختن سوال جایگزین
  function showPane(name) {
    $("m-view").classList.toggle("hidden", name !== "view");
    $("m-edit").classList.toggle("hidden", name !== "edit");
    $("m-new").classList.toggle("hidden", name !== "new");
    $("m-edit-btn").classList.toggle("hidden", name !== "view");
    // سوالی که امتیازش ثبت شده دیگر عوض نمی‌شود
    $("m-new-btn").classList.toggle("hidden", name !== "view" || current.editing);
  }

  // ---------- ویرایش سوال ----------

  $("m-edit-btn").onclick = () => {
    const { c, r } = current;
    const item = getQuestion(c, r);
    stopTimer();
    if (!current.editing) buzzer.lock();
    $("e-q").value = item.q;
    $("e-note").value = item.note || "";
    const box = $("e-options");
    box.innerHTML = "";
    item.options.forEach((opt, i) => {
      const row = document.createElement("label");
      row.className = "edit-option";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "e-correct";
      radio.value = i;
      radio.checked = i === 0;
      radio.title = "جواب درست";
      const input = document.createElement("input");
      input.type = "text";
      input.id = `e-opt-${i}`;
      input.value = opt;
      row.append(radio, input);
      box.append(row);
    });
    $("e-error").classList.add("hidden");
    $("e-reset").classList.toggle("hidden", !setEdits()[`${c}-${r}`]);
    updateSearchLink();
    showPane("edit");
  };

  // متن سوال و جواب درست، همان‌طور که الان در فرم نوشته شده
  function verifyText() {
    const q = $("e-q").value.trim();
    const checked = document.querySelector('input[name="e-correct"]:checked');
    const answer = checked ? $(`e-opt-${checked.value}`).value.trim() : "";
    return answer ? `${q} جواب: ${answer}` : q;
  }

  function updateSearchLink() {
    $("e-search").href = "https://www.google.com/search?q=" + encodeURIComponent(verifyText());
  }
  $("m-edit").addEventListener("input", updateSearchLink);
  $("m-edit").addEventListener("change", updateSearchLink);

  $("m-edit").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = $("e-q").value.trim();
    const opts = [0, 1, 2, 3].map((i) => $(`e-opt-${i}`).value.trim());
    const correct = Number(document.querySelector('input[name="e-correct"]:checked').value);
    let err = "";
    if (!q) err = "متن سوال خالی است.";
    else if (opts.some((o) => !o)) err = "همه‌ی چهار گزینه باید پر شوند.";
    else if (new Set(opts).size < 4) err = "گزینه‌ها نباید تکراری باشند.";
    $("e-error").textContent = err;
    $("e-error").classList.toggle("hidden", !err);
    if (err) return;

    // جواب درست همیشه گزینه‌ی اول ذخیره می‌شود
    const options = [opts[correct], ...opts.filter((_, i) => i !== correct)];
    const item = { q, options };
    const note = $("e-note").value.trim();
    if (note) item.note = note;
    const { c, r } = current;
    setEdits()[`${c}-${r}`] = item;
    saveEdits();
    openQuestion(c, r);
  });

  $("e-cancel").onclick = () => openQuestion(current.c, current.r);

  $("e-reset").onclick = () => {
    const { c, r } = current;
    delete setEdits()[`${c}-${r}`];
    saveEdits();
    openQuestion(c, r);
  };

  // با فرصت دوم، اولین جواب غلط فقط همان گزینه را رد می‌کند و نوبت به تیم بعدی می‌رسد
  function pick(b) {
    if (!b.dataset.correct && state.settings.secondChance && current.attempts === 0) {
      current.attempts++;
      b.disabled = true;
      b.classList.add("wrong");
      $("m-retry").classList.remove("hidden");
      if (buzzersOn() && buzzer.round().turn) buzzer.pass();
      if (state.settings.timer) startTimer();
      return;
    }
    reveal(b);
  }

  // picked: گزینه‌ای که انتخاب شده (یا null برای «نمایش جواب»)
  function reveal(picked) {
    stopTimer();
    $("m-options").querySelectorAll(".option").forEach((b) => {
      b.disabled = true;
      if (b.dataset.correct) b.classList.add("correct");
      else if (b === picked) b.classList.add("wrong");
    });
    $("m-reveal").classList.add("hidden");
    $("m-retry").classList.add("hidden");
    $("m-timer-row").classList.add("hidden");
    $("m-answer-box").classList.remove("hidden");
    current.revealed = true;
    if (!current.editing) {
      // تیمی که نوبتش بود در دکمه‌های امتیاز مشخص می‌شود
      const turn = state.teams.findIndex((t) => t.name === buzzer.round().turn);
      if (turn >= 0) $("m-teams").children[turn].classList.add("buzzed");
      buzzer.done();
    }
  }

  $("m-reveal").onclick = () => reveal(null);

  function award(result) {
    const { c, r, editing } = current;
    state.used[`${c}-${r}`] = result;
    recalcScores();
    save();
    closeModal();
    if (!editing && Object.keys(state.used).length >= totalQuestions()) showScreen("end");
    else renderBoard();
  }

  // ---------- زمان‌سنج ----------
  function startTimer() {
    stopTimer();
    timer.left = QUESTION_TIME;
    timer.running = true;
    updateTimer();
    timer.id = setInterval(tick, 1000);
  }

  function tick() {
    if (!timer.running) return;
    timer.left--;
    updateTimer();
    if (timer.left <= 0) {
      stopTimer();
      $("m-timer-btn").textContent = "⟳ دوباره";
      if (buzzer.round().phase === "open") buzzer.lock();
    }
  }

  function stopTimer() {
    clearInterval(timer.id);
    timer.id = null;
    timer.running = false;
  }

  // تایمر پر و متوقف
  function resetTimer() {
    stopTimer();
    timer.left = QUESTION_TIME;
    updateTimer();
  }

  function updateTimer() {
    $("m-timer").textContent = fa(timer.left);
    const fill = $("m-timer-fill");
    fill.style.width = `${(timer.left / QUESTION_TIME) * 100}%`;
    fill.classList.toggle("warn", timer.left <= 10);
    $("m-timer-btn").textContent = timer.running ? "⏸ توقف" : "▶ ادامه";
  }

  $("m-timer-btn").onclick = () => {
    if (timer.left <= 0) return startTimer();
    if (timer.running) {
      stopTimer();
    } else {
      timer.running = true;
      timer.id = setInterval(tick, 1000);
    }
    updateTimer();
  };

  document.addEventListener("keydown", (e) => {
    // اگر منو روی سوال باز باشد، Escape فقط منو را می‌بندد
    if (e.key === "Escape") toggleJoin(false);
    if (e.key === "Escape" && current && $("drawer").classList.contains("hidden")) closeModal();
  });

  // ---------- پایان بازی ----------
  function renderEnd() {
    const ranked = state.teams
      .map((t) => ({ ...t }))
      .sort((a, b) => b.score - a.score);
    const top = ranked.length ? ranked[0].score : 0;
    const winners = ranked.filter((t) => t.score === top);

    let title;
    if (ranked.every((t) => t.score === 0)) title = "هیچ تیمی امتیاز نگرفت!";
    else if (winners.length > 1) title = `تساوی! ${winners.map((w) => w.name).join(" و ")}`;
    else title = `برنده: ${winners[0].name} 🎉`;
    $("winner-title").textContent = title;

    const ol = $("ranking");
    ol.innerHTML = "";
    ranked.forEach((t, i) => {
      const li = document.createElement("li");
      if (winners.length < ranked.length && t.score === top) li.className = "first";
      const n = document.createElement("span");
      // رتبه‌ی تیم‌های هم‌امتیاز یکسان است
      const rank = ranked.findIndex((x) => x.score === t.score) + 1;
      n.textContent = `${fa(rank)}. ${t.name}`;
      const p = document.createElement("span");
      p.className = "pts";
      p.textContent = `${fa(t.score)} امتیاز`;
      li.append(n, p);
      ol.append(li);
    });
  }

  $("back-btn").onclick = () => showScreen("board");

  $("restart-btn").onclick = () => {
    // تیم‌ها نگه داشته می‌شوند تا بشود سریع دوباره بازی کرد
    resetGame();
    showScreen("setup");
  };

  // ---------- منو ----------
  function openDrawer(open) {
    $("drawer").classList.toggle("hidden", !open);
    $("drawer-backdrop").classList.toggle("hidden", !open);
    $("menu-btn").setAttribute("aria-expanded", String(open));
  }
  $("menu-btn").onclick = () => openDrawer(true);
  $("drawer-close").onclick = () => openDrawer(false);
  $("drawer-backdrop").onclick = () => openDrawer(false);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") openDrawer(false);
  });

  // ---------- تنظیمات هوش مصنوعی ----------
  const AI_KEY = "buzzergame-ai";
  const LAST_GEN_KEY = "buzzergame-last-generated";
  const DEFAULT_TOPICS = "تاریخ، جغرافیا، علوم، ادبیات، ورزش، سینما و هنر، فناوری، طبیعت و حیوانات";
  let ai = {
    key: "",
    model: "anthropic/claude-sonnet-4.5",
    online: false,
    engine: "openrouter",
    count: 8,
    topics: DEFAULT_TOPICS,
    audience: "بزرگسالان فارسی‌زبان ایرانی با معلومات عمومی متوسط",
    spares: false,
    title: "مجموعه‌ی جدید",
  };
  try {
    ai = { ...ai, ...JSON.parse(localStorage.getItem(AI_KEY)) };
  } catch {}

  function saveAi() {
    try {
      localStorage.setItem(AI_KEY, JSON.stringify(ai));
    } catch {}
  }

  function showStatus(id, text, kind) {
    const el = $(id);
    el.textContent = text;
    el.className = `${el.className.split(" ")[0]} small ${kind || ""}`;
    el.classList.toggle("hidden", !text);
  }

  $("or-key").value = ai.key;
  $("or-model").value = ai.model;
  $("or-online").checked = ai.online;
  $("gen-count").value = ai.count;
  $("gen-topics").value = ai.topics;
  $("gen-audience").value = ai.audience;
  $("gen-title").value = ai.title;
  $("gen-spares").checked = ai.spares;

  $("or-key-toggle").onclick = () => {
    const input = $("or-key");
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    $("or-key-toggle").textContent = show ? "پنهان" : "نمایش";
  };

  $("or-save").onclick = () => {
    ai.key = $("or-key").value.trim();
    ai.model = $("or-model").value.trim() || "anthropic/claude-sonnet-4.5";
    ai.online = $("or-online").checked;
    $("or-model").value = ai.model;
    saveAi();
    if (!ai.key) showStatus("or-status", "کلید خالی است.", "error");
    else if (!ai.key.startsWith("sk-or-")) showStatus("or-status", "ذخیره شد، ولی کلیدهای OpenRouter معمولاً با sk-or- شروع می‌شوند. دوباره بررسی کنید.", "error");
    else showStatus("or-status", "✓ ذخیره شد.", "ok");
  };

  $("or-clear").onclick = () => {
    ai.key = "";
    $("or-key").value = "";
    saveAi();
    showStatus("or-status", "کلید حذف شد.", "");
  };

  // ---------- تولید سوال ----------
  // گزینه‌ی Claude فقط وقتی دیده می‌شود که بازی داخل claude.ai باز شده باشد
  let sampleFn = null;
  window.claude?.use?.("sample")?.then((fn) => {
    if (!fn) return;
    sampleFn = fn;
    $("gen-engine").classList.remove("hidden");
    $("gen-hint").classList.add("hidden");
    if (!ai.key) ai.engine = "claude";
    document.querySelector(`input[name="gen-engine"][value="${ai.engine}"]`).checked = true;
  });
  document.querySelectorAll('input[name="gen-engine"]').forEach((r) => {
    r.onchange = () => {
      ai.engine = r.value;
      saveAi();
    };
  });

  function buildPrompt() {
    const settings = [
      `- **تعداد دسته‌ها:** ${fa(ai.count)}`,
      `- **موضوع دسته‌ها:** ${ai.topics || "به انتخاب خودت"}`,
      `- **مخاطب:** ${ai.audience || "بزرگسالان فارسی‌زبان"}`,
      `- **عنوان مجموعه:** ${ai.title || "مجموعه‌ی جدید"}`,
      "- **سوال‌هایی که نباید تکرار شوند:** سوال‌های خیلی کلیشه‌ای و معروف (مثل پایتخت فرانسه، نویسنده‌ی شاهنامه، نماد شیمیایی طلا)",
    ].join("\n");
    const prompt = GENERATION_PROMPT.replace(
      /## تنظیمات درخواست[\s\S]*?\n---/,
      `## تنظیمات درخواست\n\n${settings}\n\n---`
    );
    if (!ai.spares) return prompt;
    return `${prompt}
**سوال‌های ذخیره:** علاوه بر \`questions\`، هر دسته یک آرایه‌ی \`spares\` هم داشته باشد: ۵ سوال دیگر با همان قالب، همان قواعد و همان ترتیب امتیاز (۲۰۰ تا ۱۰۰۰)، با موضوع و جواب متفاوت از سوال‌های اصلی. اگر سوالی وسط بازی رد شود، سوال ذخیره‌ی هم‌امتیازش جای آن می‌آید.
`;
  }

  // تعداد دسته‌هایی که تا الان نوشته شده، برای نمایش پیشرفت
  function progressText(text) {
    const done = (text.match(/"name"\s*:/g) || []).length;
    return done ? `✍️ در حال نوشتن… دسته‌ی ${fa(done)} از ${fa(ai.count)}` : "✍️ در حال نوشتن…";
  }

  async function generateWithOpenRouter(prompt, signal, onText) {
    if (!ai.key)
      throw new Error("اینجا کلید OpenRouter لازم است. بدون کلید، بازی را از لینک claude.ai باز کنید و با حساب Claude خودتان سوال بسازید.");
    let model = ai.model;
    if (ai.online && !model.endsWith(":online")) model += ":online";
    let res;
    try {
      res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        signal,
        headers: {
          Authorization: `Bearer ${ai.key}`,
          "Content-Type": "application/json",
          "X-Title": "BuzzerGame",
        },
        body: JSON.stringify({
          model,
          stream: true,
          temperature: 0.7,
          messages: [{ role: "user", content: prompt }],
        }),
      });
    } catch (e) {
      if (e.name === "AbortError") throw e;
      throw new Error(
        "اتصال به OpenRouter برقرار نشد. اینترنت را بررسی کنید. اگر بازی را از لینک claude.ai باز کرده‌اید، آن لینک اجازه‌ی اتصال به سایت‌های دیگر را نمی‌دهد؛ گزینه‌ی Claude را انتخاب کنید یا فایل index.html را مستقیم باز کنید."
      );
    }
    if (!res.ok) {
      let msg = "";
      try {
        msg = (await res.json()).error?.message || "";
      } catch {}
      if (res.status === 401) throw new Error("کلید OpenRouter نامعتبر است.");
      if (res.status === 402) throw new Error("اعتبار حساب OpenRouter کافی نیست. حسابتان را شارژ کنید.");
      if (res.status === 429) throw new Error("درخواست‌ها زیاد بوده. کمی صبر کنید و دوباره امتحان کنید.");
      if (res.status === 400 || res.status === 404) throw new Error(`مدل «${model}» پیدا نشد یا درخواست را نپذیرفت. نام مدل را بررسی کنید. ${msg}`);
      throw new Error(`خطای OpenRouter (${res.status}): ${msg}`);
    }

    // پاسخ به‌صورت جریانی (SSE) می‌آید
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let text = "";
    let finish = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.startsWith("data: ")) continue;
        const data = line.slice(6).trim();
        if (data === "[DONE]") continue;
        let chunk;
        try {
          chunk = JSON.parse(data);
        } catch {
          continue;
        }
        if (chunk.error) throw new Error(`خطای OpenRouter: ${chunk.error.message || ""}`);
        const choice = chunk.choices?.[0];
        if (choice?.delta?.content) {
          text += choice.delta.content;
          onText(text);
        }
        if (choice?.finish_reason) finish = choice.finish_reason;
      }
    }
    return { text, truncated: finish === "length" };
  }

  async function generateWithClaude(prompt, signal, onText, modelTier = "complex") {
    try {
      return await sampleFn(prompt, {
        signal,
        modelTier,
        cache: false,
        onText: ({ text }) => onText(text),
      });
    } catch (e) {
      if (e.code === "cancelled") throw Object.assign(new Error(), { name: "AbortError" });
      const msgs = {
        not_granted: "اجازه‌ی استفاده از Claude داده نشد.",
        sampling_disabled: "استفاده از Claude برای این حساب فعال نیست.",
        rate_limited: "به سقف استفاده رسیده‌اید. کمی بعد دوباره امتحان کنید.",
        session_expired: "دوباره وارد حساب claude.ai شوید.",
        refused: "Claude این درخواست را انجام نداد. تنظیمات را تغییر دهید و دوباره امتحان کنید.",
      };
      throw new Error(msgs[e.code] || "اتصال به Claude قطع شد. دوباره امتحان کنید.");
    }
  }

  const usesClaude = () => sampleFn && ai.engine === "claude";

  // ---------- سوال جایگزین ----------
  function buildQuestionPrompt(c, r) {
    const cat = categories[c];
    const avoid = new Set([
      ...cat.questions.map((x) => x.q),
      ...cat.questions.map((_, i) => getQuestion(c, i).q),
      ...(rejected[cat.name] || []),
    ]);
    // قواعد دقت و نگارش همان قواعد question_generation.md است
    const rules = GENERATION_PROMPT.match(/## قواعد دقت[\s\S]*?(?=## فرمت خروجی)/)?.[0] || "";
    return `برای یک بازی تیمی به سبک «جئوپاردی» فقط **یک** سوال چهارگزینه‌ای فارسی بساز.

- **دسته:** ${cat.name}
- **امتیاز (سختی):** ${fa(POINTS[r])}
- **مخاطب:** ${ai.audience || "بزرگسالان فارسی‌زبان"}

این سوال‌ها قبلاً استفاده یا رد شده‌اند. سوال تازه باید موضوع و جواب دیگری داشته باشد:
${[...avoid].map((q) => `- ${q}`).join("\n")}

${rules}
## فرمت خروجی

فقط یک شیء JSON معتبر، بدون هیچ متن دیگری. در \`options\` گزینه‌ی اول همیشه جواب درست است و \`note\` اختیاری است:

{ "q": "متن سوال؟", "options": ["جواب درست", "گزینه‌ی غلط", "گزینه‌ی غلط", "گزینه‌ی غلط"], "note": "توضیح کوتاه" }`;
  }

  // سوال آماده برای وقتی که هوش مصنوعی در دسترس نیست: سوال ذخیره‌ی همین دسته،
  // یا سوال هم‌امتیاز از دسته‌ی هم‌نام در سری‌های دیگر
  function findSpare(c, r) {
    const cat = categories[c];
    const seen = new Set([...cat.questions.map((_, i) => getQuestion(c, i).q), cat.questions[r].q, ...(rejected[cat.name] || [])]);
    const others = [...QUESTION_SETS, ...(questionSet ? [questionSet] : [])]
      .filter((set) => set.categories !== categories)
      .flatMap((set) => set.categories.filter((x) => x.name === cat.name));
    return [cat.spares?.[r], ...others.flatMap((x) => [x.questions[r], x.spares?.[r]])].find((x) => x && !seen.has(x.q));
  }

  function replaceQuestion(c, r, item) {
    (rejected[categories[c].name] ||= []).push(getQuestion(c, r).q);
    setEdits()[`${c}-${r}`] = item;
    saveEdits();
    openQuestion(c, r);
  }

  $("m-new-btn").onclick = async () => {
    const { c, r } = current;
    if (!usesClaude() && !ai.key) {
      const spare = findSpare(c, r);
      if (spare) return replaceQuestion(c, r, spare);
      openDrawer(true);
      showStatus("or-status", "سوال ذخیره‌ای برای این خانه نمانده. برای ساختن سوال جدید در سایت، کلید OpenRouter را وارد و ذخیره کنید.", "error");
      return;
    }
    const ctl = (newCtl = new AbortController());
    if (!current.revealed) buzzer.lock();
    stopTimer();
    updateTimer();
    showPane("new");
    const started = Date.now();
    const tickStatus = () => {
      $("m-new-status").textContent = `🎲 در حال ساختن سوال جدید… (${fa(Math.round((Date.now() - started) / 1000))} ثانیه)`;
    };
    tickStatus();
    const clock = setInterval(tickStatus, 1000);
    try {
      const run = usesClaude() ? generateWithClaude : generateWithOpenRouter;
      const res = await run(buildQuestionPrompt(c, r), ctl.signal, () => {}, "default");
      if (ctl.signal.aborted) return;
      let item;
      try {
        item = validateQuestion(parseJson(res.text));
      } catch (e) {
        throw new Error(`خروجی هوش مصنوعی ایراد داشت: ${e.message} دوباره امتحان کنید.`);
      }
      replaceQuestion(c, r, item);
    } catch (e) {
      if (ctl.signal.aborted) return;
      showPane("view");
      $("m-new-error").textContent = e.message;
      $("m-new-error").classList.remove("hidden");
    } finally {
      clearInterval(clock);
      if (newCtl === ctl) newCtl = null;
    }
  };

  // همان سوال قبلی برمی‌گردد و تایمر از همان‌جا که مانده بود با «ادامه» جلو می‌رود
  $("m-new-stop").onclick = () => {
    newCtl?.abort();
    showPane("view");
  };

  let genCtl = null;
  let generated = null; // { set, raw }
  try {
    const last = JSON.parse(localStorage.getItem(LAST_GEN_KEY));
    if (last) generated = { set: validateSet(last.set), raw: last.raw };
    if (!generated.set) generated = null;
  } catch {
    generated = null;
  }

  function renderGenerated() {
    $("gen-result").classList.toggle("hidden", !generated);
    if (!generated) return;
    const { set } = generated;
    const total = set.categories.length * POINTS.length;
    $("gen-summary").textContent = `✓ «${set.title || "مجموعه‌ی جدید"}»: ${fa(set.categories.length)} دسته، ${fa(total)} سوال`;
    const ul = $("gen-cats");
    ul.innerHTML = "";
    set.categories.forEach((c) => {
      const li = document.createElement("li");
      li.textContent = `${c.icon} ${c.name}`;
      ul.append(li);
    });
    $("gen-warn").classList.toggle("hidden", state.phase === "setup");
  }

  $("gen-go").onclick = async () => {
    ai.count = Math.min(12, Math.max(1, parseInt($("gen-count").value, 10) || 8));
    ai.topics = $("gen-topics").value.trim();
    ai.audience = $("gen-audience").value.trim();
    ai.title = $("gen-title").value.trim();
    ai.key = $("or-key").value.trim() || ai.key;
    ai.model = $("or-model").value.trim() || ai.model;
    ai.online = $("or-online").checked;
    ai.spares = $("gen-spares").checked;
    $("gen-count").value = ai.count;
    saveAi();

    genCtl = new AbortController();
    $("gen-go").disabled = true;
    $("gen-stop").classList.remove("hidden");
    let started = Date.now();
    let text = "";
    const tickStatus = () => {
      if (!text) showStatus("gen-status", `🤔 هوش مصنوعی در حال فکر کردن است… (${fa(Math.round((Date.now() - started) / 1000))} ثانیه). ممکن است چند دقیقه طول بکشد.`, "");
    };
    tickStatus();
    const clock = setInterval(tickStatus, 1000);
    const onText = (t) => {
      text = t;
      showStatus("gen-status", progressText(t), "");
    };

    try {
      const run = usesClaude() ? generateWithClaude : generateWithOpenRouter;
      const res = await run(buildPrompt(), genCtl.signal, onText);
      text = res.text;
      if (res.truncated) throw new Error("خروجی نیمه‌کاره ماند (خیلی طولانی بود). تعداد دسته‌ها را کمتر کنید و دوباره امتحان کنید.");
      let set;
      try {
        set = parseSet(text);
      } catch (e) {
        throw new Error(`خروجی هوش مصنوعی ایراد داشت: ${e.message} دوباره امتحان کنید.`);
      }
      generated = { set, raw: text };
      try {
        localStorage.setItem(LAST_GEN_KEY, JSON.stringify(generated));
      } catch {}
      showStatus("gen-status", "", "");
      renderGenerated();
    } catch (e) {
      if (e.name === "AbortError") showStatus("gen-status", "متوقف شد.", "");
      else showStatus("gen-status", e.message, "error");
    } finally {
      clearInterval(clock);
      $("gen-go").disabled = false;
      $("gen-stop").classList.add("hidden");
      genCtl = null;
    }
  };

  $("gen-stop").onclick = () => genCtl?.abort();

  $("gen-apply").onclick = () => {
    if (!generated) return;
    setQuestionSet(generated.set);
    generated = null;
    try {
      localStorage.removeItem(LAST_GEN_KEY);
    } catch {}
    renderGenerated();
    openDrawer(false);
    showScreen("setup");
  };

  $("gen-copy").onclick = async () => {
    if (!generated) return;
    try {
      await navigator.clipboard.writeText(generated.raw);
      $("gen-copy").textContent = "✓ کپی شد";
    } catch {
      $("gen-copy").textContent = "کپی نشد";
    }
    setTimeout(() => ($("gen-copy").textContent = "کپی متن خروجی"), 2000);
  };

  renderGenerated();
  if (buzzersOn()) buzzer.start();

  showScreen(state.phase === "board" || state.phase === "end" ? state.phase : "setup");
  openLinkedGame();
})();
