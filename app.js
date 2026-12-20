(function () {
  "use strict";

  const STORAGE_KEY = "ltm_study_state_v1";
  const LETTERS = ["A", "B", "C", "D"];
  const BROWSE_PAGE_SIZE = 50;

  const BANK = window.QUESTION_BANK;
  if (!BANK || !Array.isArray(BANK.questions) || !Array.isArray(BANK.topics)) {
    document.body.innerHTML =
      '<div style="padding:32px;font-family:sans-serif"><h2>Không tải được dữ liệu câu hỏi</h2><p>Vui lòng kiểm tra file <code>data/questions.js</code> hoặc chạy <code>node scripts/sync-gdocs.mjs</code>.</p></div>';
    return;
  }

  const QUESTIONS = BANK.questions;
  const TOPICS = BANK.topics;
  const QUESTION_BY_ID = new Map(QUESTIONS.map((q) => [q.id, q]));
  const TOPIC_BY_ID = new Map(TOPICS.map((t) => [t.id, t]));

  // Precompute normalized search strings for fast Vietnamese diacritic-insensitive matching
  const SEARCH_INDEX = new Map(
    QUESTIONS.map((q) => {
      const joined = `${q.id} ${q.docLabel} ${q.question} ${q.options.join(" ")}`;
      return [q.id, normalizeText(joined)];
    })
  );

  // ==================== HELPERS ====================
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function normalizeText(str) {
    return String(str)
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/đ/g, "d")
      .replace(/\s+/g, " ")
      .trim();
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function arraysEqualSorted(a, b) {
    if (a.length !== b.length) return false;
    const sa = a.slice().sort((x, y) => x - y);
    const sb = b.slice().sort((x, y) => x - y);
    return sa.every((v, idx) => v === sb[idx]);
  }

  function formatDuration(sec) {
    const s = Math.max(0, Math.floor(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = s % 60;
    if (h > 0) {
      return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
    }
    return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }

  function formatDateTime(iso) {
    try {
      const d = new Date(iso);
      return d.toLocaleString("vi-VN", {
        hour: "2-digit",
        minute: "2-digit",
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      });
    } catch {
      return iso;
    }
  }

  // ==================== STATE ====================
  function defaultPersistedState() {
    return {
      version: 1,
      theme: "light",
      answers: {}, // { [qId]: { status: 'correct'|'wrong', attempts, correctCount, lastSelected: number[], updatedAt } }
      bookmarks: [], // number[]
      flashcardMastered: [], // number[]
      examHistory: [], // { id, date, total, correct, wrong, skipped, score10, elapsedSec, topicLabel }
      prefs: {
        shuffleQ: false,
        shuffleA: false,
        showCount: true,
        autoNext: false,
        browseShowBold: true,
        fcShowOptions: true,
        fcShuffle: false,
        examShuffleOptions: true,
        examShowMultiHint: true,
        examSyncStats: true,
      },
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultPersistedState();
      const parsed = JSON.parse(raw);
      const base = defaultPersistedState();
      return {
        ...base,
        ...parsed,
        answers: parsed.answers && typeof parsed.answers === "object" ? parsed.answers : {},
        bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
        flashcardMastered: Array.isArray(parsed.flashcardMastered) ? parsed.flashcardMastered : [],
        examHistory: Array.isArray(parsed.examHistory) ? parsed.examHistory : [],
        prefs: { ...base.prefs, ...(parsed.prefs || {}) },
      };
    } catch {
      return defaultPersistedState();
    }
  }

  let state = loadState();

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage quota errors
    }
    updateHeaderMastery();
  }

  function isBookmarked(qId) {
    return state.bookmarks.includes(qId);
  }

  function toggleBookmark(qId) {
    const idx = state.bookmarks.indexOf(qId);
    if (idx >= 0) {
      state.bookmarks.splice(idx, 1);
      showToast("Đã bỏ đánh dấu câu hỏi");
    } else {
      state.bookmarks.push(qId);
      showToast("Đã đánh dấu câu hỏi");
    }
    saveState();
  }

  function recordAttempt(qId, isCorrect, selectedOrigIndices) {
    const prev = state.answers[qId] || {
      status: "unanswered",
      attempts: 0,
      correctCount: 0,
      lastSelected: [],
    };
    state.answers[qId] = {
      status: isCorrect ? "correct" : "wrong",
      attempts: prev.attempts + 1,
      correctCount: prev.correctCount + (isCorrect ? 1 : 0),
      lastSelected: selectedOrigIndices.slice().sort((a, b) => a - b),
      updatedAt: new Date().toISOString(),
    };
    if (isCorrect && !state.flashcardMastered.includes(qId)) {
      // keep flashcard mastery independent unless user clicks mastered
    }
    saveState();
  }

  // Runtime session state
  let currentMode = "practice";

  const practice = {
    topicId: 0,
    status: "all",
    query: "",
    list: [],
    index: 0,
    session: new Map(), // qId -> { selected: number[], submitted: boolean, revealed: boolean, isCorrect: boolean|null, order: number[] }
    autoNextTimer: null,
  };

  const exam = {
    stage: "setup", // 'setup' | 'active' | 'result'
    count: 40,
    timeMin: 30,
    selectedTopicIds: new Set(TOPICS.map((t) => t.id)),
    items: [], // { q, order, selected: number[], flagged: boolean }
    index: 0,
    startedAt: 0,
    remainingSec: 0,
    timerId: null,
    lastResult: null,
    reviewFilter: "all", // 'all' | 'wrong'
  };

  const fc = {
    topicId: 0,
    filter: "all",
    list: [],
    index: 0,
    flipped: false,
  };

  const browse = {
    topicId: 0,
    filter: "all",
    query: "",
    list: [],
    visibleCount: BROWSE_PAGE_SIZE,
  };

  // ==================== DOM HELPERS ====================
  const $ = (id) => document.getElementById(id);

  function showToast(msg) {
    const container = $("toastContainer");
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 2200);
  }

  let confirmCallback = null;
  function openConfirm(title, message, okLabel, onOk) {
    $("confirmTitle").textContent = title;
    $("confirmMessage").textContent = message;
    $("confirmOkBtn").textContent = okLabel || "Đồng ý";
    confirmCallback = onOk;
    $("confirmModal").hidden = false;
  }

  function closeConfirm() {
    $("confirmModal").hidden = true;
    confirmCallback = null;
  }

  function applyTheme(theme) {
    state.theme = theme === "dark" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", state.theme);
    $("themeIcon").textContent = state.theme === "dark" ? "☀️" : "🌙";
    saveState();
  }

  function updateHeaderMastery() {
    let correct = 0;
    for (const q of QUESTIONS) {
      if (state.answers[q.id]?.status === "correct") correct++;
    }
    $("headerMasteryText").textContent = `${correct}/${QUESTIONS.length}`;
  }

  function populateTopicSelect(selectEl) {
    const opts = [`<option value="0">Tất cả chủ đề (${QUESTIONS.length} câu)</option>`];
    for (const t of TOPICS) {
      opts.push(
        `<option value="${t.id}">${t.id}. ${escapeHtml(t.name)} (${t.count})</option>`
      );
    }
    selectEl.innerHTML = opts.join("");
  }

  function getOptionOrder(q, shouldShuffle, existingOrder) {
    if (existingOrder && existingOrder.length === q.options.length) {
      return existingOrder;
    }
    const base = [0, 1, 2, 3];
    return shouldShuffle ? shuffleArray(base) : base;
  }

  function getOrCreatePracticeEntry(q) {
    let entry = practice.session.get(q.id);
    if (!entry) {
      entry = {
        selected: [],
        submitted: false,
        revealed: false,
        isCorrect: null,
        order: getOptionOrder(q, state.prefs.shuffleA),
      };
      practice.session.set(q.id, entry);
    }
    return entry;
  }

  // ==================== NAVIGATION ====================
  function switchMode(mode) {
    currentMode = mode;
    closeAllDrawers();
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === mode);
    });
    document.querySelectorAll(".view").forEach((view) => {
      view.classList.toggle("active", view.id === `view-${mode}`);
    });

    if (mode === "practice") {
      renderPractice();
    } else if (mode === "exam") {
      renderExamView();
    } else if (mode === "flashcard") {
      renderFlashcard();
    } else if (mode === "browse") {
      renderBrowse();
    } else if (mode === "stats") {
      renderStats();
    }
  }

  function openDrawer(sidebarId) {
    $(sidebarId).classList.add("open");
    $("drawerBackdrop").hidden = false;
  }

  function closeAllDrawers() {
    $("practiceSidebar").classList.remove("open");
    $("examSidebar").classList.remove("open");
    $("drawerBackdrop").hidden = true;
  }

  // ==================== PRACTICE MODE ====================
  function buildPracticeList(resetIndex = true) {
    if (practice.autoNextTimer) {
      clearTimeout(practice.autoNextTimer);
      practice.autoNextTimer = null;
    }

    const qNorm = normalizeText(practice.query);
    let filtered = QUESTIONS.filter((q) => {
      if (practice.topicId > 0 && q.topicId !== practice.topicId) return false;
      const ans = state.answers[q.id];
      const st = ans?.status || "unanswered";
      if (practice.status === "unanswered" && st !== "unanswered") return false;
      if (practice.status === "wrong" && st !== "wrong") return false;
      if (practice.status === "correct" && st !== "correct") return false;
      if (practice.status === "bookmarked" && !isBookmarked(q.id)) return false;
      if (practice.status === "single" && q.type !== "single") return false;
      if (practice.status === "multi" && q.type !== "multi") return false;
      if (qNorm && !SEARCH_INDEX.get(q.id).includes(qNorm)) return false;
      return true;
    });

    if (state.prefs.shuffleQ) {
      filtered = shuffleArray(filtered);
    }

    practice.list = filtered;
    if (resetIndex) {
      practice.index = 0;
    } else if (practice.index >= practice.list.length) {
      practice.index = Math.max(0, practice.list.length - 1);
    }
    renderPractice();
  }

  function renderPractice() {
    $("practiceSummary").textContent = `${practice.list.length} câu`;
    renderPracticePalette();

    const container = $("practiceCardContainer");
    if (practice.list.length === 0) {
      container.innerHTML = `
        <div class="card empty-state">
          <div class="empty-icon">🔍</div>
          <h3>Không tìm thấy câu hỏi phù hợp</h3>
          <p>Thử đổi chủ đề, trạng thái lọc hoặc xóa từ khóa tìm kiếm.</p>
          <button type="button" class="btn btn-outline" id="practiceResetFiltersBtn">Đặt lại bộ lọc</button>
        </div>
      `;
      const resetBtn = $("practiceResetFiltersBtn");
      if (resetBtn) {
        resetBtn.addEventListener("click", () => {
          practice.topicId = 0;
          practice.status = "all";
          practice.query = "";
          $("practiceTopic").value = "0";
          $("practiceStatus").value = "all";
          $("practiceSearch").value = "";
          $("practiceSearchClear").hidden = true;
          buildPracticeList(true);
        });
      }
      return;
    }

    const q = practice.list[practice.index];
    const entry = getOrCreatePracticeEntry(q);
    const topic = TOPIC_BY_ID.get(q.topicId);
    const bookmarked = isBookmarked(q.id);
    const isMulti = q.type === "multi";
    const typeLabel = isMulti
      ? state.prefs.showCount
        ? `Chọn ${q.correct.length} đáp án`
        : "Chọn nhiều đáp án"
      : "Chọn 1 đáp án";
    const locked = entry.submitted || entry.revealed;

    const optionsHtml = entry.order
      .map((origIdx, dispIdx) => {
        const letter = LETTERS[dispIdx];
        const isSelected = entry.selected.includes(origIdx);
        const isCorrectOpt = q.correct.includes(origIdx);

        let cls = "opt-btn";
        let tagHtml = "";

        if (locked) {
          if (entry.revealed && !entry.submitted) {
            if (isCorrectOpt) {
              cls += " correct";
              tagHtml = '<span class="opt-tag">Đáp án đúng</span>';
            }
          } else {
            if (isSelected && isCorrectOpt) {
              cls += " correct";
              tagHtml = '<span class="opt-tag">Chính xác</span>';
            } else if (isSelected && !isCorrectOpt) {
              cls += " wrong";
              tagHtml = '<span class="opt-tag">Sai</span>';
            } else if (!isSelected && isCorrectOpt) {
              if (isMulti) {
                cls += " missed";
                tagHtml = '<span class="opt-tag">Đáp án đúng bị thiếu</span>';
              } else {
                cls += " correct";
                tagHtml = '<span class="opt-tag">Đáp án đúng</span>';
              }
            }
          }
        } else if (isSelected) {
          cls += " selected";
        }

        return `
          <button
            type="button"
            class="${cls}"
            data-disp-idx="${dispIdx}"
            data-orig-idx="${origIdx}"
            ${locked ? "disabled" : ""}
          >
            <span class="opt-key ${isMulti ? "checkbox-style" : ""}">${letter}</span>
            <span class="opt-text">${escapeHtml(q.options[origIdx])}</span>
            ${tagHtml}
          </button>
        `;
      })
      .join("");

    let feedbackHtml = "";
    if (entry.submitted) {
      const correctLetters = entry.order
        .map((origIdx, dispIdx) => (q.correct.includes(origIdx) ? LETTERS[dispIdx] : null))
        .filter(Boolean)
        .join(", ");
      if (entry.isCorrect) {
        feedbackHtml = `
          <div class="q-feedback ok">
            <span>✅ Chính xác! Đáp án đúng: ${escapeHtml(correctLetters)}</span>
            ${state.prefs.autoNext && practice.index < practice.list.length - 1 ? '<span class="small">Đang chuyển câu tiếp...</span>' : ""}
          </div>
        `;
      } else {
        feedbackHtml = `
          <div class="q-feedback bad">
            <span>❌ Chưa đúng. Đáp án đúng là: <strong>${escapeHtml(correctLetters)}</strong></span>
          </div>
        `;
      }
    } else if (entry.revealed) {
      const correctLetters = entry.order
        .map((origIdx, dispIdx) => (q.correct.includes(origIdx) ? LETTERS[dispIdx] : null))
        .filter(Boolean)
        .join(", ");
      feedbackHtml = `
        <div class="q-feedback info">
          <span>💡 Đáp án đúng: <strong>${escapeHtml(correctLetters)}</strong> (không tính vào thống kê)</span>
        </div>
      `;
    }

    container.innerHTML = `
      <article class="card q-card">
        <div class="q-meta">
          <span class="badge badge-id">#${q.id}</span>
          <span class="badge">${escapeHtml(q.docLabel)}</span>
          <span class="badge badge-topic">${escapeHtml(topic ? `${topic.id}. ${topic.name}` : "")}</span>
          <span class="badge ${isMulti ? "badge-multi" : "badge-single"}">${escapeHtml(typeLabel)}</span>
          <div class="q-meta-actions">
            <button type="button" class="bookmark-btn ${bookmarked ? "active" : ""}" id="practiceBookmarkBtn" title="Đánh dấu (B)">
              ${bookmarked ? "★ Đã đánh dấu" : "☆ Đánh dấu"}
            </button>
          </div>
        </div>

        <h2 class="q-stem">${escapeHtml(q.question)}</h2>

        <div class="q-options" id="practiceOptions">
          ${optionsHtml}
        </div>

        ${feedbackHtml}

        <div class="q-footer">
          <div class="q-footer-left">
            ${
              isMulti && !locked
                ? `<button type="button" class="btn btn-primary" id="practiceCheckBtn" ${entry.selected.length === 0 ? "disabled" : ""}>Kiểm tra đáp án (${entry.selected.length})</button>`
                : ""
            }
            ${
              !locked
                ? `<button type="button" class="btn btn-outline" id="practiceRevealBtn" title="Xem đáp án (R)">Xem đáp án</button>`
                : `<button type="button" class="btn btn-outline" id="practiceRetryBtn">Làm lại câu này</button>`
            }
          </div>

          <div class="q-footer-right">
            <span class="q-position">${practice.index + 1} / ${practice.list.length}</span>
            <button type="button" class="btn btn-outline" id="practicePrevBtn" ${practice.index === 0 ? "disabled" : ""}>← Trước</button>
            <button type="button" class="btn btn-primary" id="practiceNextBtn" ${practice.index >= practice.list.length - 1 ? "disabled" : ""}>Tiếp →</button>
          </div>
        </div>
      </article>
    `;

    // Bind events
    $("practiceBookmarkBtn").addEventListener("click", () => {
      toggleBookmark(q.id);
      renderPractice();
    });

    container.querySelectorAll(".opt-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const origIdx = Number(btn.dataset.origIdx);
        handlePracticeOptionClick(q, origIdx);
      });
    });

    const checkBtn = $("practiceCheckBtn");
    if (checkBtn) {
      checkBtn.addEventListener("click", () => submitPracticeMulti(q));
    }

    const revealBtn = $("practiceRevealBtn");
    if (revealBtn) {
      revealBtn.addEventListener("click", () => revealPracticeAnswer(q));
    }

    const retryBtn = $("practiceRetryBtn");
    if (retryBtn) {
      retryBtn.addEventListener("click", () => retryPracticeQuestion(q));
    }

    $("practicePrevBtn").addEventListener("click", () => goPracticeStep(-1));
    $("practiceNextBtn").addEventListener("click", () => goPracticeStep(1));
  }

  function handlePracticeOptionClick(q, origIdx) {
    const entry = getOrCreatePracticeEntry(q);
    if (entry.submitted || entry.revealed) return;

    if (q.type === "single") {
      entry.selected = [origIdx];
      entry.submitted = true;
      entry.isCorrect = arraysEqualSorted(entry.selected, q.correct);
      recordAttempt(q.id, entry.isCorrect, entry.selected);
      renderPractice();
      scheduleAutoNextIfNeeded(entry.isCorrect);
    } else {
      const pos = entry.selected.indexOf(origIdx);
      if (pos >= 0) entry.selected.splice(pos, 1);
      else entry.selected.push(origIdx);
      renderPractice();
    }
  }

  function submitPracticeMulti(q) {
    const entry = getOrCreatePracticeEntry(q);
    if (entry.submitted || entry.revealed || entry.selected.length === 0) return;
    entry.submitted = true;
    entry.isCorrect = arraysEqualSorted(entry.selected, q.correct);
    recordAttempt(q.id, entry.isCorrect, entry.selected);
    renderPractice();
    scheduleAutoNextIfNeeded(entry.isCorrect);
  }

  function revealPracticeAnswer(q) {
    const entry = getOrCreatePracticeEntry(q);
    if (entry.submitted || entry.revealed) return;
    entry.revealed = true;
    renderPractice();
  }

  function retryPracticeQuestion(q) {
    if (practice.autoNextTimer) {
      clearTimeout(practice.autoNextTimer);
      practice.autoNextTimer = null;
    }
    practice.session.set(q.id, {
      selected: [],
      submitted: false,
      revealed: false,
      isCorrect: null,
      order: getOptionOrder(q, state.prefs.shuffleA),
    });
    renderPractice();
  }

  function scheduleAutoNextIfNeeded(isCorrect) {
    if (!isCorrect || !state.prefs.autoNext) return;
    if (practice.index >= practice.list.length - 1) return;
    if (practice.autoNextTimer) clearTimeout(practice.autoNextTimer);
    practice.autoNextTimer = setTimeout(() => {
      practice.autoNextTimer = null;
      if (currentMode === "practice" && practice.index < practice.list.length - 1) {
        practice.index++;
        renderPractice();
      }
    }, 950);
  }

  function goPracticeStep(delta) {
    if (practice.autoNextTimer) {
      clearTimeout(practice.autoNextTimer);
      practice.autoNextTimer = null;
    }
    const next = practice.index + delta;
    if (next < 0 || next >= practice.list.length) return;
    practice.index = next;
    renderPractice();
  }

  function renderPracticePalette() {
    const grid = $("practicePalette");
    if (practice.list.length === 0) {
      grid.innerHTML = '<div class="muted small" style="grid-column:1/-1;text-align:center">Trống</div>';
      return;
    }

    const html = practice.list
      .map((q, idx) => {
        const ans = state.answers[q.id];
        const cls = ["p-tile"];
        if (idx === practice.index) cls.push("current");
        if (ans?.status === "correct") cls.push("correct");
        else if (ans?.status === "wrong") cls.push("wrong");
        if (isBookmarked(q.id)) cls.push("bookmarked");
        return `<button type="button" class="${cls.join(" ")}" data-pidx="${idx}" title="Câu #${q.id} (${escapeHtml(q.docLabel)})">${q.id}</button>`;
      })
      .join("");

    grid.innerHTML = html;
    grid.querySelectorAll(".p-tile").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (practice.autoNextTimer) {
          clearTimeout(practice.autoNextTimer);
          practice.autoNextTimer = null;
        }
        practice.index = Number(btn.dataset.pidx);
        closeAllDrawers();
        renderPractice();
      });
    });

    const curTile = grid.querySelector(".p-tile.current");
    if (curTile) {
      curTile.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  // ==================== EXAM MODE ====================
  function renderExamTopicCheckboxes() {
    const grid = $("examTopicGrid");
    grid.innerHTML = TOPICS.map((t) => {
      const checked = exam.selectedTopicIds.has(t.id) ? "checked" : "";
      return `
        <label class="topic-check-item">
          <input type="checkbox" value="${t.id}" ${checked} />
          <span class="topic-check-name">${t.id}. ${escapeHtml(t.name)}</span>
          <span class="topic-check-count">${t.count}</span>
        </label>
      `;
    }).join("");

    grid.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.addEventListener("change", () => {
        const id = Number(cb.value);
        if (cb.checked) exam.selectedTopicIds.add(id);
        else exam.selectedTopicIds.delete(id);
        updateExamAvailableCount();
      });
    });
    updateExamAvailableCount();
  }

  function getExamPool() {
    return QUESTIONS.filter((q) => exam.selectedTopicIds.has(q.topicId));
  }

  function updateExamAvailableCount() {
    const poolSize = getExamPool().length;
    $("examAvailableInfo").textContent = `(tối đa ${poolSize} câu từ chủ đề đã chọn)`;
    $("examCustomCount").max = String(Math.max(1, poolSize));
    $("startExamBtn").disabled = poolSize === 0;
  }

  function startExam() {
    const pool = getExamPool();
    if (pool.length === 0) {
      showToast("Vui lòng chọn ít nhất 1 chủ đề");
      return;
    }

    let targetCount = Number($("examCustomCount").value) || exam.count;
    targetCount = Math.max(1, Math.min(pool.length, targetCount));
    exam.count = targetCount;

    const chosen = shuffleArray(pool).slice(0, targetCount);
    const shouldShuffleOpts = $("examShuffleOptions").checked;
    state.prefs.examShuffleOptions = shouldShuffleOpts;
    state.prefs.examShowMultiHint = $("examShowMultiHint").checked;
    state.prefs.examSyncStats = $("examSyncStats").checked;
    saveState();

    exam.items = chosen.map((q) => ({
      q,
      order: getOptionOrder(q, shouldShuffleOpts),
      selected: [],
      flagged: false,
    }));
    exam.index = 0;
    exam.startedAt = Date.now();
    exam.remainingSec = exam.timeMin > 0 ? exam.timeMin * 60 : 0;
    exam.stage = "active";

    if (exam.timerId) clearInterval(exam.timerId);
    if (exam.timeMin > 0) {
      exam.timerId = setInterval(() => {
        exam.remainingSec--;
        updateExamTimerUi();
        if (exam.remainingSec <= 0) {
          clearInterval(exam.timerId);
          exam.timerId = null;
          showToast("Hết giờ! Đang tự động nộp bài...");
          finalizeExam();
        }
      }, 1000);
    }

    renderExamView();
  }

  function updateExamTimerUi() {
    const el = $("examTimer");
    if (exam.timeMin <= 0) {
      const elapsed = Math.floor((Date.now() - exam.startedAt) / 1000);
      el.textContent = `∞ ${formatDuration(elapsed)}`;
      el.classList.remove("urgent");
    } else {
      el.textContent = formatDuration(exam.remainingSec);
      el.classList.toggle("urgent", exam.remainingSec <= 60);
    }
  }

  function renderExamView() {
    $("examSetup").hidden = exam.stage !== "setup";
    $("examActive").hidden = exam.stage !== "active";
    $("examResult").hidden = exam.stage !== "result";

    if (exam.stage === "setup") {
      renderExamTopicCheckboxes();
    } else if (exam.stage === "active") {
      renderExamActive();
    } else if (exam.stage === "result") {
      renderExamResult();
    }
  }

  function renderExamActive() {
    const answeredCount = exam.items.filter((it) => it.selected.length > 0).length;
    const flaggedCount = exam.items.filter((it) => it.flagged).length;
    $("examProgressText").textContent = `${answeredCount} / ${exam.items.length} đã trả lời`;
    $("examFlaggedText").textContent = `${flaggedCount} gắn cờ`;
    updateExamTimerUi();

    const item = exam.items[exam.index];
    const q = item.q;
    const topic = TOPIC_BY_ID.get(q.topicId);
    const isMulti = q.type === "multi";
    const typeLabel = isMulti
      ? state.prefs.examShowMultiHint
        ? `Chọn ${q.correct.length} đáp án`
        : "Chọn nhiều đáp án"
      : "Chọn 1 đáp án";

    const optionsHtml = item.order
      .map((origIdx, dispIdx) => {
        const isSelected = item.selected.includes(origIdx);
        return `
          <button type="button" class="opt-btn ${isSelected ? "selected" : ""}" data-orig-idx="${origIdx}">
            <span class="opt-key ${isMulti ? "checkbox-style" : ""}">${LETTERS[dispIdx]}</span>
            <span class="opt-text">${escapeHtml(q.options[origIdx])}</span>
          </button>
        `;
      })
      .join("");

    $("examCardContainer").innerHTML = `
      <article class="card q-card">
        <div class="q-meta">
          <span class="badge badge-id">Câu ${exam.index + 1}/${exam.items.length}</span>
          <span class="badge badge-topic">${escapeHtml(topic ? `${topic.id}. ${topic.name}` : "")}</span>
          <span class="badge ${isMulti ? "badge-multi" : "badge-single"}">${escapeHtml(typeLabel)}</span>
          <div class="q-meta-actions">
            <button type="button" class="bookmark-btn ${item.flagged ? "active" : ""}" id="examFlagBtn">
              ${item.flagged ? "🚩 Đã gắn cờ" : "🏳️ Gắn cờ"}
            </button>
          </div>
        </div>

        <h2 class="q-stem">${escapeHtml(q.question)}</h2>
        <div class="q-options">${optionsHtml}</div>

        <div class="q-footer">
          <div class="q-footer-left">
            <button type="button" class="btn btn-outline" id="examClearChoiceBtn" ${item.selected.length === 0 ? "disabled" : ""}>Bỏ chọn</button>
          </div>
          <div class="q-footer-right">
            <button type="button" class="btn btn-outline" id="examPrevBtn" ${exam.index === 0 ? "disabled" : ""}>← Trước</button>
            <button type="button" class="btn btn-primary" id="examNextBtn" ${exam.index >= exam.items.length - 1 ? "disabled" : ""}>Tiếp →</button>
          </div>
        </div>
      </article>
    `;

    $("examFlagBtn").addEventListener("click", () => {
      item.flagged = !item.flagged;
      renderExamActive();
    });

    $("examCardContainer").querySelectorAll(".opt-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const origIdx = Number(btn.dataset.origIdx);
        if (q.type === "single") {
          item.selected = [origIdx];
        } else {
          const pos = item.selected.indexOf(origIdx);
          if (pos >= 0) item.selected.splice(pos, 1);
          else item.selected.push(origIdx);
        }
        renderExamActive();
      });
    });

    $("examClearChoiceBtn").addEventListener("click", () => {
      item.selected = [];
      renderExamActive();
    });
    $("examPrevBtn").addEventListener("click", () => {
      if (exam.index > 0) {
        exam.index--;
        renderExamActive();
      }
    });
    $("examNextBtn").addEventListener("click", () => {
      if (exam.index < exam.items.length - 1) {
        exam.index++;
        renderExamActive();
      }
    });

    renderExamPalette();
  }

  function renderExamPalette() {
    const grid = $("examPalette");
    grid.innerHTML = exam.items
      .map((it, idx) => {
        const cls = ["p-tile"];
        if (idx === exam.index) cls.push("current");
        if (it.flagged) cls.push("flagged");
        else if (it.selected.length > 0) cls.push("answered");
        return `<button type="button" class="${cls.join(" ")}" data-eidx="${idx}">${idx + 1}</button>`;
      })
      .join("");

    grid.querySelectorAll(".p-tile").forEach((btn) => {
      btn.addEventListener("click", () => {
        exam.index = Number(btn.dataset.eidx);
        closeAllDrawers();
        renderExamActive();
      });
    });
  }

  function requestSubmitExam() {
    const skipped = exam.items.filter((it) => it.selected.length === 0).length;
    const msg =
      skipped > 0
        ? `Bạn còn ${skipped} câu chưa trả lời. Bạn có chắc muốn nộp bài ngay bây giờ?`
        : "Bạn đã hoàn thành tất cả câu hỏi. Nộp bài để xem điểm ngay?";
    openConfirm("Xác nhận nộp bài", msg, "Nộp bài", () => finalizeExam());
  }

  function finalizeExam() {
    if (exam.timerId) {
      clearInterval(exam.timerId);
      exam.timerId = null;
    }
    const elapsedSec = Math.max(1, Math.floor((Date.now() - exam.startedAt) / 1000));
    let correct = 0;
    let wrong = 0;
    let skipped = 0;

    const topicBreakdown = new Map();
    const details = exam.items.map((it) => {
      const isSkipped = it.selected.length === 0;
      const isCorrect = !isSkipped && arraysEqualSorted(it.selected, it.q.correct);
      if (isSkipped) skipped++;
      else if (isCorrect) correct++;
      else wrong++;

      const tid = it.q.topicId;
      const tb = topicBreakdown.get(tid) || { topicId: tid, total: 0, correct: 0 };
      tb.total++;
      if (isCorrect) tb.correct++;
      topicBreakdown.set(tid, tb);

      if (state.prefs.examSyncStats && !isSkipped) {
        recordAttempt(it.q.id, isCorrect, it.selected);
      }

      return { ...it, isSkipped, isCorrect };
    });

    const total = exam.items.length;
    const score10 = Number(((correct / total) * 10).toFixed(2));
    const topicLabel =
      exam.selectedTopicIds.size === TOPICS.length
        ? "Tất cả chủ đề"
        : `${exam.selectedTopicIds.size} chủ đề`;

    const historyEntry = {
      id: Date.now(),
      date: new Date().toISOString(),
      total,
      correct,
      wrong,
      skipped,
      score10,
      elapsedSec,
      topicLabel,
    };

    state.examHistory.unshift(historyEntry);
    if (state.examHistory.length > 30) state.examHistory.length = 30;
    saveState();

    exam.lastResult = {
      ...historyEntry,
      details,
      topicBreakdown: Array.from(topicBreakdown.values()).sort((a, b) => a.topicId - b.topicId),
    };
    exam.reviewFilter = "all";
    exam.stage = "result";
    closeAllDrawers();
    renderExamView();
  }

  function renderExamResult() {
    const r = exam.lastResult;
    if (!r) return;
    const pass = r.score10 >= 5;

    const filteredDetails =
      exam.reviewFilter === "wrong"
        ? r.details.filter((d) => !d.isCorrect)
        : r.details;

    const breakdownRows = r.topicBreakdown
      .map((tb) => {
        const topic = TOPIC_BY_ID.get(tb.topicId);
        const pct = Math.round((tb.correct / tb.total) * 100);
        return `
          <tr>
            <td>${tb.topicId}. ${escapeHtml(topic ? topic.name : "")}</td>
            <td class="num">${tb.correct}/${tb.total}</td>
            <td class="num">${pct}%</td>
          </tr>
        `;
      })
      .join("");

    const reviewCards = filteredDetails
      .map((d) => {
        const idxInExam = r.details.indexOf(d) + 1;
        const topic = TOPIC_BY_ID.get(d.q.topicId);
        const statusBadge = d.isCorrect
          ? '<span class="badge" style="background:var(--success-soft);border-color:var(--success-border);color:var(--success-text)">✓ Đúng</span>'
          : d.isSkipped
            ? '<span class="badge" style="background:var(--warning-soft);border-color:var(--warning-border);color:var(--warning-text)">Bỏ qua</span>'
            : '<span class="badge" style="background:var(--danger-soft);border-color:var(--danger-border);color:var(--danger-text)">✗ Sai</span>';

        const opts = d.order
          .map((origIdx, dispIdx) => {
            const isSel = d.selected.includes(origIdx);
            const isCor = d.q.correct.includes(origIdx);
            let cls = "opt-btn";
            let tag = "";
            if (isSel && isCor) {
              cls += " correct";
              tag = '<span class="opt-tag">Đã chọn · Đúng</span>';
            } else if (isSel && !isCor) {
              cls += " wrong";
              tag = '<span class="opt-tag">Bạn chọn · Sai</span>';
            } else if (!isSel && isCor) {
              cls += d.q.type === "multi" && !d.isSkipped ? " missed" : " correct";
              tag = `<span class="opt-tag">${d.q.type === "multi" && !d.isSkipped ? "Đáp án đúng bị thiếu" : "Đáp án đúng"}</span>`;
            }
            return `
              <div class="${cls}">
                <span class="opt-key ${d.q.type === "multi" ? "checkbox-style" : ""}">${LETTERS[dispIdx]}</span>
                <span class="opt-text">${escapeHtml(d.q.options[origIdx])}</span>
                ${tag}
              </div>
            `;
          })
          .join("");

        return `
          <article class="card q-card">
            <div class="q-meta">
              <span class="badge badge-id">Câu ${idxInExam} (#${d.q.id})</span>
              <span class="badge badge-topic">${escapeHtml(topic ? `${topic.id}. ${topic.name}` : "")}</span>
              ${statusBadge}
            </div>
            <h3 class="q-stem" style="font-size:1rem">${escapeHtml(d.q.question)}</h3>
            <div class="q-options">${opts}</div>
          </article>
        `;
      })
      .join("");

    $("examResult").innerHTML = `
      <div class="card result-hero">
        <div class="score-circle ${pass ? "pass" : "fail"}">
          <span class="score-val">${r.score10.toFixed(2)}</span>
          <span class="score-max">/ 10 điểm</span>
        </div>
        <div>
          <h2 style="margin:0 0 6px">${pass ? "🎉 Hoàn thành bài thi!" : "💪 Cố gắng thêm nhé!"}</h2>
          <p class="muted small" style="margin:0">${escapeHtml(r.topicLabel)} · ${formatDateTime(r.date)} · ${state.prefs.examSyncStats ? "Đã đồng bộ vào thống kê" : "Không lưu vào thống kê"}</p>
          <div class="result-stats-grid">
            <div class="mini-stat">
              <div class="mini-stat-label">Đúng</div>
              <div class="mini-stat-val" style="color:var(--success)">${r.correct}/${r.total}</div>
            </div>
            <div class="mini-stat">
              <div class="mini-stat-label">Sai</div>
              <div class="mini-stat-val" style="color:var(--danger)">${r.wrong}</div>
            </div>
            <div class="mini-stat">
              <div class="mini-stat-label">Bỏ qua</div>
              <div class="mini-stat-val" style="color:var(--warning)">${r.skipped}</div>
            </div>
            <div class="mini-stat">
              <div class="mini-stat-label">Thời gian</div>
              <div class="mini-stat-val">${formatDuration(r.elapsedSec)}</div>
            </div>
          </div>
          <div style="margin-top:14px;display:flex;flex-wrap:wrap;gap:8px">
            <button type="button" class="btn btn-primary" id="examRetryNewBtn">Thi đề mới</button>
            <button type="button" class="btn btn-outline" id="examToPracticeWrongBtn">Ôn câu sai</button>
          </div>
        </div>
      </div>

      <div class="card stats-section">
        <h3>Kết quả theo chủ đề</h3>
        <div class="table-wrap">
          <table class="stats-table">
            <thead>
              <tr>
                <th>Chủ đề</th>
                <th class="num">Đúng / Tổng</th>
                <th class="num">Tỉ lệ</th>
              </tr>
            </thead>
            <tbody>${breakdownRows}</tbody>
          </table>
        </div>
      </div>

      <div class="card review-toolbar">
        <strong>Xem lại chi tiết (${filteredDetails.length} câu)</strong>
        <div class="pill-group">
          <button type="button" class="pill-opt ${exam.reviewFilter === "all" ? "active" : ""}" data-rfilter="all">Tất cả (${r.total})</button>
          <button type="button" class="pill-opt ${exam.reviewFilter === "wrong" ? "active" : ""}" data-rfilter="wrong">Chỉ câu sai / bỏ qua (${r.wrong + r.skipped})</button>
        </div>
      </div>

      <div class="review-list">
        ${reviewCards || '<div class="card empty-state"><div class="empty-icon">🏆</div><h3>Không có câu sai nào!</h3><p>Bạn trả lời đúng tuyệt đối tất cả câu hỏi.</p></div>'}
      </div>
    `;

    $("examRetryNewBtn").addEventListener("click", () => {
      exam.stage = "setup";
      renderExamView();
    });

    $("examToPracticeWrongBtn").addEventListener("click", () => {
      practice.topicId = 0;
      practice.status = "wrong";
      practice.query = "";
      $("practiceTopic").value = "0";
      $("practiceStatus").value = "wrong";
      $("practiceSearch").value = "";
      $("practiceSearchClear").hidden = true;
      buildPracticeList(true);
      switchMode("practice");
    });

    $("examResult").querySelectorAll("[data-rfilter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        exam.reviewFilter = btn.dataset.rfilter;
        renderExamResult();
      });
    });
  }

  // ==================== FLASHCARD MODE ====================
  function buildFlashcardList() {
    let list = QUESTIONS.filter((q) => {
      if (fc.topicId > 0 && q.topicId !== fc.topicId) return false;
      const ans = state.answers[q.id];
      if (fc.filter === "unmastered" && state.flashcardMastered.includes(q.id)) return false;
      if (fc.filter === "wrong" && ans?.status !== "wrong") return false;
      if (fc.filter === "bookmarked" && !isBookmarked(q.id)) return false;
      if (fc.filter === "multi" && q.type !== "multi") return false;
      return true;
    });
    if (state.prefs.fcShuffle) list = shuffleArray(list);
    fc.list = list;
    fc.index = 0;
    fc.flipped = false;
    renderFlashcard();
  }

  function renderFlashcard() {
    const stage = $("fcStage");
    if (fc.list.length === 0) {
      stage.innerHTML = `
        <div class="card empty-state">
          <div class="empty-icon">🗂️</div>
          <h3>Không có thẻ nào khớp bộ lọc</h3>
          <p>Thử chọn chủ đề khác hoặc chuyển nguồn thẻ về "Tất cả câu".</p>
        </div>
      `;
      return;
    }

    const q = fc.list[fc.index];
    const topic = TOPIC_BY_ID.get(q.topicId);
    const mastered = state.flashcardMastered.includes(q.id);
    const previewOpts = state.prefs.fcShowOptions
      ? `<ul class="fc-preview-opts">${q.options
          .map((opt, idx) => `<li><strong>${LETTERS[idx]}.</strong> ${escapeHtml(opt)}</li>`)
          .join("")}</ul>`
      : "";

    const answerItems = q.correct
      .map(
        (ci) =>
          `<div class="fc-answer-item">✓ ${LETTERS[ci]}. ${escapeHtml(q.options[ci])}</div>`
      )
      .join("");

    stage.innerHTML = `
      <div class="fc-progress-row">
        <span>Thẻ ${fc.index + 1} / ${fc.list.length}</span>
        <span>${mastered ? "✅ Đã thuộc" : "⏳ Đang học"} · Đã thuộc tổng: ${state.flashcardMastered.length}/${QUESTIONS.length}</span>
      </div>

      <div class="fc-scene">
        <div class="fc-card ${fc.flipped ? "flipped" : ""}" id="fcCard" role="button" tabindex="0" aria-label="Lật thẻ flashcard">
          <div class="card fc-face fc-front">
            <div class="q-meta" style="margin-bottom:0">
              <span class="badge badge-id">#${q.id}</span>
              <span class="badge">${escapeHtml(q.docLabel)}</span>
              <span class="badge badge-topic">${escapeHtml(topic ? `${topic.id}. ${topic.name}` : "")}</span>
              <span class="badge ${q.type === "multi" ? "badge-multi" : "badge-single"}">${q.type === "multi" ? `${q.correct.length} đáp án` : "1 đáp án"}</span>
            </div>
            <div class="fc-front-body">
              <h2 class="fc-question">${escapeHtml(q.question)}</h2>
              ${previewOpts}
            </div>
            <div class="fc-hint">Nhấn vào thẻ hoặc phím <kbd>Space</kbd> để xem đáp án</div>
          </div>

          <div class="card fc-face fc-back">
            <div class="q-meta" style="margin-bottom:0">
              <span class="badge badge-id">#${q.id}</span>
              <span class="badge" style="background:var(--success-soft);border-color:var(--success-border);color:var(--success-text)">Đáp án đúng (${q.correct.length})</span>
            </div>
            <div class="fc-front-body">
              <div class="muted small">${escapeHtml(q.question)}</div>
              <div class="fc-answer-list">${answerItems}</div>
            </div>
            <div class="fc-hint">Nhấn <kbd>Space</kbd> để quay lại mặt trước</div>
          </div>
        </div>
      </div>

      <div class="fc-controls">
        <button type="button" class="btn btn-outline" id="fcPrevBtn" ${fc.index === 0 ? "disabled" : ""}>← Thẻ trước</button>
        <button type="button" class="btn btn-danger" id="fcForgotBtn">Chưa nhớ (Ôn lại)</button>
        <button type="button" class="btn btn-success" id="fcMasteredBtn">Đã thuộc</button>
        <button type="button" class="btn btn-outline" id="fcNextBtn" ${fc.index >= fc.list.length - 1 ? "disabled" : ""}>Thẻ tiếp →</button>
      </div>
    `;

    $("fcCard").addEventListener("click", () => {
      fc.flipped = !fc.flipped;
      $("fcCard").classList.toggle("flipped", fc.flipped);
    });

    $("fcPrevBtn").addEventListener("click", () => {
      if (fc.index > 0) {
        fc.index--;
        fc.flipped = false;
        renderFlashcard();
      }
    });

    $("fcNextBtn").addEventListener("click", () => {
      if (fc.index < fc.list.length - 1) {
        fc.index++;
        fc.flipped = false;
        renderFlashcard();
      }
    });

    $("fcForgotBtn").addEventListener("click", () => {
      const mIdx = state.flashcardMastered.indexOf(q.id);
      if (mIdx >= 0) state.flashcardMastered.splice(mIdx, 1);
      recordAttempt(q.id, false, []);
      showToast("Đã thêm vào danh sách cần ôn");
      if (fc.index < fc.list.length - 1) fc.index++;
      fc.flipped = false;
      renderFlashcard();
    });

    $("fcMasteredBtn").addEventListener("click", () => {
      if (!state.flashcardMastered.includes(q.id)) {
        state.flashcardMastered.push(q.id);
      }
      saveState();
      showToast("Đã đánh dấu thuộc thẻ này!");
      if (fc.index < fc.list.length - 1) fc.index++;
      fc.flipped = false;
      renderFlashcard();
    });
  }

  // ==================== BROWSE MODE ====================
  function buildBrowseList() {
    const qNorm = normalizeText(browse.query);
    browse.list = QUESTIONS.filter((q) => {
      if (browse.topicId > 0 && q.topicId !== browse.topicId) return false;
      const st = state.answers[q.id]?.status || "unanswered";
      if (browse.filter === "wrong" && st !== "wrong") return false;
      if (browse.filter === "bookmarked" && !isBookmarked(q.id)) return false;
      if (browse.filter === "multi" && q.type !== "multi") return false;
      if (browse.filter === "single" && q.type !== "single") return false;
      if (qNorm && !SEARCH_INDEX.get(q.id).includes(qNorm)) return false;
      return true;
    });
    browse.visibleCount = BROWSE_PAGE_SIZE;
    renderBrowse();
  }

  function renderBrowse() {
    const showBold = state.prefs.browseShowBold;
    $("browseSummary").textContent = `${browse.list.length} câu`;

    const listEl = $("browseList");
    const moreEl = $("browseLoadMore");

    if (browse.list.length === 0) {
      listEl.innerHTML = `
        <div class="card empty-state">
          <div class="empty-icon">📭</div>
          <h3>Không có kết quả</h3>
          <p>Thử đổi bộ lọc hoặc từ khóa tìm kiếm khác.</p>
        </div>
      `;
      moreEl.innerHTML = "";
      return;
    }

    const slice = browse.list.slice(0, browse.visibleCount);
    listEl.innerHTML = slice
      .map((q) => {
        const topic = TOPIC_BY_ID.get(q.topicId);
        const bm = isBookmarked(q.id);
        const opts = q.options
          .map((opt, oi) => {
            const isCorrect = showBold && q.correct.includes(oi);
            return `
              <li class="browse-opt ${isCorrect ? "is-correct" : ""}">
                <span class="browse-opt-letter">${LETTERS[oi]}.</span>
                <span>${isCorrect ? `<strong>${escapeHtml(opt)}</strong>` : escapeHtml(opt)}</span>
              </li>
            `;
          })
          .join("");

        return `
          <article class="card browse-item">
            <div class="q-meta" style="margin-bottom:8px">
              <span class="badge badge-id">#${q.id}</span>
              <span class="badge">${escapeHtml(q.docLabel)}</span>
              <span class="badge badge-topic">${escapeHtml(topic ? `${topic.id}. ${topic.name}` : "")}</span>
              ${q.type === "multi" ? `<span class="badge badge-multi">${q.correct.length} đáp án</span>` : ""}
              <div class="q-meta-actions">
                <button type="button" class="bookmark-btn ${bm ? "active" : ""}" data-bm-id="${q.id}">
                  ${bm ? "★" : "☆"}
                </button>
              </div>
            </div>
            <div style="font-weight:600;white-space:pre-wrap">${escapeHtml(q.question)}</div>
            <ul class="browse-opts">${opts}</ul>
          </article>
        `;
      })
      .join("");

    listEl.querySelectorAll("[data-bm-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        toggleBookmark(Number(btn.dataset.bmId));
        renderBrowse();
      });
    });

    const remaining = browse.list.length - slice.length;
    if (remaining > 0) {
      moreEl.innerHTML = `<button type="button" class="btn btn-outline btn-lg" id="browseMoreBtn">Tải thêm ${Math.min(remaining, BROWSE_PAGE_SIZE)} câu (còn ${remaining} câu)</button>`;
      $("browseMoreBtn").addEventListener("click", () => {
        browse.visibleCount += BROWSE_PAGE_SIZE;
        renderBrowse();
      });
    } else {
      moreEl.innerHTML = "";
    }
  }

  // ==================== STATS MODE ====================
  function renderStats() {
    let attempted = 0;
    let correct = 0;
    let wrong = 0;
    for (const q of QUESTIONS) {
      const st = state.answers[q.id]?.status;
      if (st === "correct") {
        attempted++;
        correct++;
      } else if (st === "wrong") {
        attempted++;
        wrong++;
      }
    }
    const total = QUESTIONS.length;
    const progressPct = Math.round((attempted / total) * 100);
    const accuracyPct = attempted > 0 ? Math.round((correct / attempted) * 100) : 0;

    const topicRows = TOPICS.map((t) => {
      let tAttempted = 0;
      let tCorrect = 0;
      let tWrong = 0;
      for (const q of QUESTIONS) {
        if (q.topicId !== t.id) continue;
        const st = state.answers[q.id]?.status;
        if (st === "correct") {
          tAttempted++;
          tCorrect++;
        } else if (st === "wrong") {
          tAttempted++;
          tWrong++;
        }
      }
      const acc = tAttempted > 0 ? Math.round((tCorrect / tAttempted) * 100) : 0;
      return `
        <tr>
          <td><strong>${t.id}.</strong> ${escapeHtml(t.name)}</td>
          <td class="num">${t.count}</td>
          <td class="num">${tAttempted}</td>
          <td class="num" style="color:var(--success)">${tCorrect}</td>
          <td class="num" style="color:var(--danger)">${tWrong}</td>
          <td class="num">${tAttempted > 0 ? `${acc}%` : "—"}</td>
          <td style="white-space:nowrap">
            <button type="button" class="btn btn-outline btn-sm" data-go-topic="${t.id}">Luyện</button>
            ${tWrong > 0 ? `<button type="button" class="btn btn-danger btn-sm" data-go-wrong-topic="${t.id}">Ôn sai (${tWrong})</button>` : ""}
          </td>
        </tr>
      `;
    }).join("");

    const historyHtml =
      state.examHistory.length === 0
        ? '<p class="muted small" style="margin:0">Chưa có bài thi thử nào.</p>'
        : `
          <div class="table-wrap">
            <table class="stats-table">
              <thead>
                <tr>
                  <th>Thời gian</th>
                  <th>Phạm vi</th>
                  <th class="num">Đúng / Tổng</th>
                  <th class="num">Điểm (hệ 10)</th>
                  <th class="num">Thời lượng</th>
                </tr>
              </thead>
              <tbody>
                ${state.examHistory
                  .map(
                    (h) => `
                  <tr>
                    <td>${formatDateTime(h.date)}</td>
                    <td>${escapeHtml(h.topicLabel)}</td>
                    <td class="num">${h.correct}/${h.total}</td>
                    <td class="num" style="font-weight:700;color:${h.score10 >= 5 ? "var(--success)" : "var(--danger)"}">${h.score10.toFixed(2)}</td>
                    <td class="num">${formatDuration(h.elapsedSec)}</td>
                  </tr>
                `
                  )
                  .join("")}
              </tbody>
            </table>
          </div>
        `;

    $("statsContent").innerHTML = `
      <div class="stats-grid">
        <div class="card kpi-card">
          <span class="kpi-label">Đã làm</span>
          <span class="kpi-value">${attempted}/${total}</span>
          <span class="kpi-sub">Hoàn thành ${progressPct}% ngân hàng</span>
        </div>
        <div class="card kpi-card">
          <span class="kpi-label">Đã làm đúng</span>
          <span class="kpi-value" style="color:var(--success)">${correct}</span>
          <span class="kpi-sub">Flashcard đã thuộc: ${state.flashcardMastered.length}</span>
        </div>
        <div class="card kpi-card">
          <span class="kpi-label">Đang sai</span>
          <span class="kpi-value" style="color:var(--danger)">${wrong}</span>
          <span class="kpi-sub">Cần ôn lại</span>
        </div>
        <div class="card kpi-card">
          <span class="kpi-label">Tỉ lệ chính xác</span>
          <span class="kpi-value" style="color:var(--primary)">${attempted > 0 ? `${accuracyPct}%` : "—"}</span>
          <span class="kpi-sub">Đã đánh dấu: ${state.bookmarks.length} câu</span>
        </div>
      </div>

      <div class="card stats-section">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:8px">
          <h3 style="margin:0">Tiến độ tổng thể</h3>
          <span class="small muted">Nguồn: <a href="${escapeHtml(BANK.meta.sourceUrl)}" target="_blank" rel="noopener" style="color:var(--primary)">Google Doc (${escapeHtml(BANK.meta.sourceDocTitle)})</a></span>
        </div>
        <div class="progress-bar">
          <div class="progress-bar-fill" style="width:${progressPct}%"></div>
        </div>
      </div>

      <div class="card stats-section">
        <h3>Phân tích theo 14 chủ đề</h3>
        <div class="table-wrap">
          <table class="stats-table">
            <thead>
              <tr>
                <th>Chủ đề</th>
                <th class="num">Tổng</th>
                <th class="num">Đã làm</th>
                <th class="num">Đúng</th>
                <th class="num">Sai</th>
                <th class="num">Chính xác</th>
                <th>Hành động</th>
              </tr>
            </thead>
            <tbody>${topicRows}</tbody>
          </table>
        </div>
      </div>

      <div class="card stats-section">
        <h3>Lịch sử thi thử gần đây</h3>
        ${historyHtml}
      </div>

      <div class="card stats-section">
        <h3>Quản lý dữ liệu học tập</h3>
        <p class="muted small" style="margin:0 0 12px">Toàn bộ tiến độ được lưu tự động trên trình duyệt (localStorage). Bạn có thể xuất file JSON để sao lưu hoặc chuyển sang máy khác.</p>
        <div class="data-actions-row">
          <button type="button" class="btn btn-outline" id="exportDataBtn">⬇️ Xuất tiến độ JSON</button>
          <button type="button" class="btn btn-outline" id="importDataBtn">⬆️ Nhập tiến độ JSON</button>
          <input type="file" id="importDataFile" accept="application/json,.json" class="file-input-hidden" />
          <button type="button" class="btn btn-danger" id="resetDataBtn">🗑️ Xóa toàn bộ tiến độ</button>
        </div>
      </div>
    `;

    $("statsContent").querySelectorAll("[data-go-topic]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tid = Number(btn.dataset.goTopic);
        practice.topicId = tid;
        practice.status = "all";
        $("practiceTopic").value = String(tid);
        $("practiceStatus").value = "all";
        buildPracticeList(true);
        switchMode("practice");
      });
    });

    $("statsContent").querySelectorAll("[data-go-wrong-topic]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const tid = Number(btn.dataset.goWrongTopic);
        practice.topicId = tid;
        practice.status = "wrong";
        $("practiceTopic").value = String(tid);
        $("practiceStatus").value = "wrong";
        buildPracticeList(true);
        switchMode("practice");
      });
    });

    $("exportDataBtn").addEventListener("click", exportProgress);
    $("importDataBtn").addEventListener("click", () => $("importDataFile").click());
    $("importDataFile").addEventListener("change", handleImportProgress);
    $("resetDataBtn").addEventListener("click", () => {
      openConfirm(
        "Xóa toàn bộ tiến độ?",
        "Tất cả lịch sử làm bài, đánh dấu, thẻ đã thuộc và lịch sử thi thử sẽ bị xóa vĩnh viễn.",
        "Xóa tất cả",
        () => {
          const theme = state.theme;
          state = defaultPersistedState();
          state.theme = theme;
          practice.session.clear();
          saveState();
          buildPracticeList(true);
          buildFlashcardList();
          buildBrowseList();
          renderStats();
          showToast("Đã đặt lại toàn bộ tiến độ");
        }
      );
    });
  }

  function exportProgress() {
    const blob = new Blob([JSON.stringify(state, null, 2)], {
      type: "application/json;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `lap-trinh-mang-progress-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast("Đã xuất file JSON tiến độ");
  }

  function handleImportProgress(ev) {
    const file = ev.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const imported = JSON.parse(String(reader.result));
        if (!imported || typeof imported !== "object") {
          throw new Error("invalid");
        }
        const base = defaultPersistedState();
        state = {
          ...base,
          ...imported,
          answers: imported.answers && typeof imported.answers === "object" ? imported.answers : {},
          bookmarks: Array.isArray(imported.bookmarks) ? imported.bookmarks : [],
          flashcardMastered: Array.isArray(imported.flashcardMastered) ? imported.flashcardMastered : [],
          examHistory: Array.isArray(imported.examHistory) ? imported.examHistory : [],
          prefs: { ...base.prefs, ...(imported.prefs || {}) },
        };
        practice.session.clear();
        saveState();
        applyTheme(state.theme);
        syncPrefCheckboxes();
        buildPracticeList(true);
        buildFlashcardList();
        buildBrowseList();
        renderStats();
        showToast("Nhập tiến độ thành công!");
      } catch {
        showToast("File JSON không hợp lệ");
      } finally {
        ev.target.value = "";
      }
    };
    reader.readAsText(file, "utf-8");
  }

  // ==================== KEYBOARD SHORTCUTS ====================
  function handleKeydown(e) {
    const tag = (e.target?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    if (!$("confirmModal").hidden) {
      if (e.key === "Escape") closeConfirm();
      return;
    }

    if (currentMode === "practice" && practice.list.length > 0) {
      const q = practice.list[practice.index];
      const entry = getOrCreatePracticeEntry(q);
      const locked = entry.submitted || entry.revealed;

      let dispIdx = -1;
      if (["1", "2", "3", "4"].includes(e.key)) dispIdx = Number(e.key) - 1;
      else if (["a", "b", "c", "d"].includes(e.key.toLowerCase())) {
        // Reserve 'b' for bookmark if user is NOT pressing modifier and 'b' is pressed:
        // Plan specifies: 1–4 / A–D select option, B bookmark.
        // We check 'B' explicitly for bookmark below only when NOT expecting option B? Wait: handle cleanly:
        // If user presses exact lowercase/uppercase 'b', prefer bookmark ONLY when Ctrl/no conflict?
        // Actually users love 1-4 for options and B for bookmark. Let's make 1-4 select options A-D,
        // and B toggle bookmark; A/C/D also select options if pressed? Even clearer: A, C, D select, B bookmarks? No, that's confusing!
        // Best intuitive behavior: 1-4 ALWAYS select option 1-4; B ALWAYS bookmarks; R ALWAYS reveals;
        // Shift+A/B/C/D (or A/C/D when not B)? Let's map 1-4 strictly to options, and for letters:
        // B triggers bookmark (matching our shortcut hint), R reveals.
        dispIdx = -1;
      }

      if (e.key.toLowerCase() === "b" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        toggleBookmark(q.id);
        renderPractice();
        return;
      }

      if (e.key.toLowerCase() === "r" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (!locked) {
          e.preventDefault();
          revealPracticeAnswer(q);
        }
        return;
      }

      if (["1", "2", "3", "4"].includes(e.key)) {
        dispIdx = Number(e.key) - 1;
        if (!locked && dispIdx < entry.order.length) {
          e.preventDefault();
          handlePracticeOptionClick(q, entry.order[dispIdx]);
        }
        return;
      }

      if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPracticeStep(-1);
        return;
      }
      if (e.key === "ArrowRight") {
        e.preventDefault();
        goPracticeStep(1);
        return;
      }
      if (e.key === "Enter" || e.key === " ") {
        if (!locked && q.type === "multi" && entry.selected.length > 0) {
          e.preventDefault();
          submitPracticeMulti(q);
        } else if (locked && practice.index < practice.list.length - 1) {
          e.preventDefault();
          goPracticeStep(1);
        }
        return;
      }
    } else if (currentMode === "flashcard" && fc.list.length > 0) {
      if (e.key === " ") {
        e.preventDefault();
        fc.flipped = !fc.flipped;
        const card = $("fcCard");
        if (card) card.classList.toggle("flipped", fc.flipped);
      } else if (e.key === "ArrowLeft" && fc.index > 0) {
        e.preventDefault();
        fc.index--;
        fc.flipped = false;
        renderFlashcard();
      } else if (e.key === "ArrowRight" && fc.index < fc.list.length - 1) {
        e.preventDefault();
        fc.index++;
        fc.flipped = false;
        renderFlashcard();
      }
    }
  }

  // ==================== INIT ====================
  function syncPrefCheckboxes() {
    $("optShuffleQ").checked = Boolean(state.prefs.shuffleQ);
    $("optShuffleA").checked = Boolean(state.prefs.shuffleA);
    $("optShowCount").checked = Boolean(state.prefs.showCount);
    $("optAutoNext").checked = Boolean(state.prefs.autoNext);
    $("browseShowBold").checked = Boolean(state.prefs.browseShowBold);
    $("fcShowOptions").checked = Boolean(state.prefs.fcShowOptions);
    $("fcShuffle").checked = Boolean(state.prefs.fcShuffle);
    $("examShuffleOptions").checked = Boolean(state.prefs.examShuffleOptions);
    $("examShowMultiHint").checked = Boolean(state.prefs.examShowMultiHint);
    $("examSyncStats").checked = Boolean(state.prefs.examSyncStats);
  }

  function init() {
    $("brandSub").textContent = `${QUESTIONS.length} câu hỏi trắc nghiệm`;
    applyTheme(state.theme);
    syncPrefCheckboxes();
    updateHeaderMastery();

    populateTopicSelect($("practiceTopic"));
    populateTopicSelect($("fcTopic"));
    populateTopicSelect($("browseTopic"));

    // Navigation
    document.querySelectorAll(".nav-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchMode(btn.dataset.mode));
    });
    $("headerMasteryBtn").addEventListener("click", () => switchMode("stats"));
    $("themeToggle").addEventListener("click", () => {
      applyTheme(state.theme === "dark" ? "light" : "dark");
    });

    // Drawers & Modal
    $("togglePracticeDrawer").addEventListener("click", () => openDrawer("practiceSidebar"));
    $("closePracticeDrawer").addEventListener("click", closeAllDrawers);
    $("toggleExamDrawer").addEventListener("click", () => openDrawer("examSidebar"));
    $("closeExamDrawer").addEventListener("click", closeAllDrawers);
    $("drawerBackdrop").addEventListener("click", closeAllDrawers);

    $("confirmCancelBtn").addEventListener("click", closeConfirm);
    $("confirmOkBtn").addEventListener("click", () => {
      const cb = confirmCallback;
      closeConfirm();
      if (cb) cb();
    });
    $("confirmModal").addEventListener("click", (e) => {
      if (e.target === $("confirmModal")) closeConfirm();
    });

    // Practice controls
    $("practiceTopic").addEventListener("change", (e) => {
      practice.topicId = Number(e.target.value);
      buildPracticeList(true);
    });
    $("practiceStatus").addEventListener("change", (e) => {
      practice.status = e.target.value;
      buildPracticeList(true);
    });
    let searchTimer = null;
    $("practiceSearch").addEventListener("input", (e) => {
      const val = e.target.value;
      $("practiceSearchClear").hidden = !val;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        practice.query = val;
        buildPracticeList(true);
      }, 150);
    });
    $("practiceSearchClear").addEventListener("click", () => {
      $("practiceSearch").value = "";
      $("practiceSearchClear").hidden = true;
      practice.query = "";
      buildPracticeList(true);
    });

    $("optShuffleQ").addEventListener("change", (e) => {
      state.prefs.shuffleQ = e.target.checked;
      saveState();
      buildPracticeList(true);
    });
    $("optShuffleA").addEventListener("change", (e) => {
      state.prefs.shuffleA = e.target.checked;
      saveState();
      practice.session.clear();
      renderPractice();
    });
    $("optShowCount").addEventListener("change", (e) => {
      state.prefs.showCount = e.target.checked;
      saveState();
      renderPractice();
    });
    $("optAutoNext").addEventListener("change", (e) => {
      state.prefs.autoNext = e.target.checked;
      saveState();
    });

    // Exam setup controls
    document.querySelectorAll("#examCountPills .pill-opt").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#examCountPills .pill-opt").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        exam.count = Number(btn.dataset.count);
        $("examCustomCount").value = String(exam.count);
      });
    });
    $("examCustomCount").addEventListener("input", (e) => {
      const val = Number(e.target.value);
      if (val > 0) exam.count = val;
      document.querySelectorAll("#examCountPills .pill-opt").forEach((b) => {
        b.classList.toggle("active", Number(b.dataset.count) === val);
      });
    });
    document.querySelectorAll("#examTimePills .pill-opt").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("#examTimePills .pill-opt").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        exam.timeMin = Number(btn.dataset.time);
      });
    });
    $("examSelectAllTopics").addEventListener("click", () => {
      exam.selectedTopicIds = new Set(TOPICS.map((t) => t.id));
      renderExamTopicCheckboxes();
    });
    $("examClearAllTopics").addEventListener("click", () => {
      exam.selectedTopicIds.clear();
      renderExamTopicCheckboxes();
    });
    $("startExamBtn").addEventListener("click", startExam);
    $("submitExamBtn").addEventListener("click", requestSubmitExam);

    // Flashcard controls
    $("fcTopic").addEventListener("change", (e) => {
      fc.topicId = Number(e.target.value);
      buildFlashcardList();
    });
    $("fcFilter").addEventListener("change", (e) => {
      fc.filter = e.target.value;
      buildFlashcardList();
    });
    $("fcShowOptions").addEventListener("change", (e) => {
      state.prefs.fcShowOptions = e.target.checked;
      saveState();
      renderFlashcard();
    });
    $("fcShuffle").addEventListener("change", (e) => {
      state.prefs.fcShuffle = e.target.checked;
      saveState();
      buildFlashcardList();
    });

    // Browse controls
    $("browseTopic").addEventListener("change", (e) => {
      browse.topicId = Number(e.target.value);
      buildBrowseList();
    });
    $("browseFilter").addEventListener("change", (e) => {
      browse.filter = e.target.value;
      buildBrowseList();
    });
    let browseTimer = null;
    $("browseSearch").addEventListener("input", (e) => {
      const val = e.target.value;
      $("browseSearchClear").hidden = !val;
      clearTimeout(browseTimer);
      browseTimer = setTimeout(() => {
        browse.query = val;
        buildBrowseList();
      }, 150);
    });
    $("browseSearchClear").addEventListener("click", () => {
      $("browseSearch").value = "";
      $("browseSearchClear").hidden = true;
      browse.query = "";
      buildBrowseList();
    });
    $("browseShowBold").addEventListener("change", (e) => {
      state.prefs.browseShowBold = e.target.checked;
      saveState();
      renderBrowse();
    });

    document.addEventListener("keydown", handleKeydown);

    // Initial lists
    buildPracticeList(true);
    buildFlashcardList();
    buildBrowseList();
    renderExamTopicCheckboxes();
  }

  init();
})();
