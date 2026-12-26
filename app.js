(function () {
  "use strict";

  const STORAGE_KEY = "ltm_study_state_v1";
  const LETTERS = ["A", "B", "C", "D"];

  const BANK = window.QUESTION_BANK;
  if (!BANK || !Array.isArray(BANK.questions) || !Array.isArray(BANK.topics)) {
    document.body.innerHTML =
      '<div style="padding:32px;font-family:sans-serif"><h2>Không tải được dữ liệu câu hỏi</h2><p>Vui lòng kiểm tra file <code>data/questions.js</code> hoặc chạy <code>node scripts/sync-gdocs.mjs</code>.</p></div>';
    return;
  }

  const QUESTIONS = BANK.questions;
  const TOPICS = BANK.topics;
  const EXPLANATIONS = window.QUESTION_EXPLANATIONS || {};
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

  // ==================== STATE ====================
  function defaultPersistedState() {
    return {
      version: 1,
      theme: "light",
      answers: {}, // { [qId]: { status: 'correct'|'wrong', attempts, correctCount, lastSelected: number[], updatedAt } }
      bookmarks: [], // number[]
      prefs: {
        shuffleQ: false,
        shuffleA: false,
        showCount: true,
        autoNext: false,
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
    saveState();
  }

  // Runtime practice state
  const practice = {
    topicId: 0,
    status: "all",
    query: "",
    list: [],
    index: 0,
    // Holds ONLY the active question's transient attempt state so revisiting any question is always fresh
    currentEntry: null, // { qId, selected: number[], submitted: boolean, revealed: boolean, isCorrect: boolean|null, order: number[] }
    autoNextTimer: null,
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

  function resetCurrentEntry(q) {
    if (!q) {
      practice.currentEntry = null;
      return null;
    }
    const base = [0, 1, 2, 3];
    const order = state.prefs.shuffleA ? shuffleArray(base) : base;
    practice.currentEntry = {
      qId: q.id,
      selected: [],
      submitted: false,
      revealed: false,
      isCorrect: null,
      order,
    };
    return practice.currentEntry;
  }

  function ensureCurrentEntry(q) {
    if (!practice.currentEntry || practice.currentEntry.qId !== q.id) {
      return resetCurrentEntry(q);
    }
    return practice.currentEntry;
  }

  function openDrawer() {
    $("practiceSidebar").classList.add("open");
    $("drawerBackdrop").hidden = false;
  }

  function closeDrawer() {
    $("practiceSidebar").classList.remove("open");
    $("drawerBackdrop").hidden = true;
  }

  function clearAutoNext() {
    if (practice.autoNextTimer) {
      clearTimeout(practice.autoNextTimer);
      practice.autoNextTimer = null;
    }
  }

  // ==================== STATS FOR CURRENT SET & TOPIC ====================
  function getListCounts(list) {
    let correct = 0;
    let wrong = 0;
    let unanswered = 0;
    for (const q of list) {
      const st = state.answers[q.id]?.status;
      if (st === "correct") correct++;
      else if (st === "wrong") wrong++;
      else unanswered++;
    }
    return { total: list.length, correct, wrong, unanswered, done: correct + wrong };
  }

  function getCurrentTopicWrongCount() {
    let wrong = 0;
    for (const q of QUESTIONS) {
      if (practice.topicId > 0 && q.topicId !== practice.topicId) continue;
      if (state.answers[q.id]?.status === "wrong") wrong++;
    }
    return wrong;
  }

  // ==================== PRACTICE LOGIC ====================
  function buildPracticeList(resetIndex = true) {
    clearAutoNext();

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

    // Always open the active question fresh when list changes
    resetCurrentEntry(practice.list[practice.index] || null);
    renderPractice();
  }

  function reviewWrongQuestions() {
    clearAutoNext();
    practice.status = "wrong";
    practice.query = "";
    $("practiceStatus").value = "wrong";
    $("practiceSearch").value = "";
    $("practiceSearchClear").hidden = true;
    buildPracticeList(true);
    closeDrawer();
  }

  function retakeCurrentSet() {
    clearAutoNext();
    if (practice.list.length === 0) {
      buildPracticeList(true);
      return;
    }

    const listToReset = practice.list.slice();
    const answeredInList = listToReset.filter((q) => Boolean(state.answers[q.id])).length;
    const isStatusFilteredToResult =
      practice.status === "wrong" || practice.status === "correct";

    const executeRetake = () => {
      for (const q of listToReset) {
        delete state.answers[q.id];
      }
      saveState();
      if (isStatusFilteredToResult) {
        practice.status = "all";
        $("practiceStatus").value = "all";
      }
      buildPracticeList(true);
      showToast("Đã đặt lại — bắt đầu làm lại!");
    };

    if (answeredInList > 0) {
      const extraNote = isStatusFilteredToResult
        ? " Sau khi đặt lại, bộ lọc sẽ chuyển về \"Tất cả\" để không bị trống."
        : "";
      openConfirm(
        "Thi lại phần này?",
        `Đặt lại kết quả Đúng/Sai của ${listToReset.length} câu đang chọn (${answeredInList} câu đã làm) để làm lại từ đầu?${extraNote}`,
        "Thi lại",
        executeRetake
      );
    } else {
      buildPracticeList(true);
      showToast("Bắt đầu làm lại từ câu đầu tiên");
    }
  }

  function resetAllProgress() {
    openConfirm(
      "Làm lại toàn bộ 537 câu?",
      "Xóa toàn bộ lịch sử Đúng/Sai và đánh dấu để bắt đầu lại từ đầu?",
      "Làm lại tất cả",
      () => {
        clearAutoNext();
        const theme = state.theme;
        const prefs = { ...state.prefs };
        state = defaultPersistedState();
        state.theme = theme;
        state.prefs = prefs;
        saveState();
        practice.status = "all";
        $("practiceStatus").value = "all";
        buildPracticeList(true);
        showToast("Đã xóa tiến độ — sẵn sàng làm lại từ đầu!");
      }
    );
  }

  function renderPractice() {
    $("practiceSummary").textContent = `${practice.list.length} câu`;
    $("retakeCurrentBtn").disabled = practice.list.length === 0;
    renderPracticePalette();
    renderCompletionBanner();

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
    const entry = ensureCurrentEntry(q);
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

    const explanation = locked ? EXPLANATIONS[String(q.id)] : "";
    const explanationHtml = explanation
      ? `
        <div class="q-explanation">
          <div class="q-explanation-title">💡 Giải thích</div>
          <div class="q-explanation-body">${escapeHtml(explanation)}</div>
        </div>
      `
      : "";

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
        ${explanationHtml}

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
      retryBtn.addEventListener("click", () => {
        clearAutoNext();
        resetCurrentEntry(q);
        renderPractice();
      });
    }

    $("practicePrevBtn").addEventListener("click", () => goPracticeStep(-1));
    $("practiceNextBtn").addEventListener("click", () => goPracticeStep(1));
  }

  function renderCompletionBanner() {
    const el = $("completionBannerContainer");
    if (practice.list.length === 0) {
      el.innerHTML = "";
      return;
    }

    const counts = getListCounts(practice.list);
    const activeQ = practice.list[practice.index];
    const justSubmittedLast =
      practice.index === practice.list.length - 1 &&
      practice.currentEntry?.qId === activeQ?.id &&
      practice.currentEntry?.submitted;

    if (counts.unanswered > 0 && !justSubmittedLast) {
      el.innerHTML = "";
      return;
    }

    const pct = counts.total > 0 ? Math.round((counts.correct / counts.total) * 100) : 0;
    const score10 =
      counts.total > 0 ? ((counts.correct / counts.total) * 10).toFixed(2) : "0.00";
    const isFull = counts.unanswered === 0;

    el.innerHTML = `
      <div class="card completion-banner">
        <div class="completion-info">
          <div class="completion-title">
            ${isFull ? "🎉 Bạn đã hoàn thành phần này!" : "🏁 Bạn đã tới câu cuối cùng!"}
          </div>
          <div class="completion-detail">
            Hoàn thành <strong>${counts.done}/${counts.total}</strong> câu —
            Đúng <strong class="txt-success">${counts.correct}/${counts.total}</strong>
            (${pct}%, ~<strong>${score10}/10</strong> điểm)
          </div>
        </div>
        <div class="completion-actions">
          ${
            counts.wrong > 0
              ? `<button type="button" class="btn btn-danger btn-sm" id="bannerReviewWrongBtn">🎯 Ôn lại ${counts.wrong} câu sai</button>`
              : ""
          }
          <button type="button" class="btn btn-primary btn-sm" id="bannerRetakeBtn">🔁 Thi lại phần này</button>
        </div>
      </div>
    `;

    $("bannerRetakeBtn").addEventListener("click", retakeCurrentSet);
    const wrongBtn = $("bannerReviewWrongBtn");
    if (wrongBtn) {
      wrongBtn.addEventListener("click", reviewWrongQuestions);
    }
  }

  function handlePracticeOptionClick(q, origIdx) {
    const entry = ensureCurrentEntry(q);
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
    const entry = ensureCurrentEntry(q);
    if (entry.submitted || entry.revealed || entry.selected.length === 0) return;
    entry.submitted = true;
    entry.isCorrect = arraysEqualSorted(entry.selected, q.correct);
    recordAttempt(q.id, entry.isCorrect, entry.selected);
    renderPractice();
    scheduleAutoNextIfNeeded(entry.isCorrect);
  }

  function revealPracticeAnswer(q) {
    const entry = ensureCurrentEntry(q);
    if (entry.submitted || entry.revealed) return;
    entry.revealed = true;
    renderPractice();
  }

  function scheduleAutoNextIfNeeded(isCorrect) {
    if (!isCorrect || !state.prefs.autoNext) return;
    if (practice.index >= practice.list.length - 1) return;
    clearAutoNext();
    practice.autoNextTimer = setTimeout(() => {
      practice.autoNextTimer = null;
      if (practice.index < practice.list.length - 1) {
        goPracticeStep(1);
      }
    }, 950);
  }

  function goPracticeStep(delta) {
    clearAutoNext();
    const next = practice.index + delta;
    if (next < 0 || next >= practice.list.length) return;
    practice.index = next;
    // Fresh state on every revisit
    resetCurrentEntry(practice.list[practice.index]);
    renderPractice();
  }

  function renderPracticePalette() {
    const statsEl = $("sidebarStats");
    const counts = getListCounts(practice.list);
    const topicWrong = getCurrentTopicWrongCount();

    statsEl.innerHTML = `
      <div class="sidebar-stats-line">
        <span class="txt-success">Đúng <strong>${counts.correct}</strong></span>
        <span class="sep">·</span>
        <span class="txt-danger">Sai <strong>${counts.wrong}</strong></span>
        <span class="sep">·</span>
        <span class="muted">Chưa làm <strong>${counts.unanswered}</strong></span>
      </div>
      ${
        topicWrong > 0
          ? `<button type="button" class="btn btn-danger btn-sm sidebar-wrong-btn" id="sidebarWrongBtn">🎯 Ôn câu sai (${topicWrong})</button>`
          : ""
      }
    `;

    const wrongBtn = $("sidebarWrongBtn");
    if (wrongBtn) {
      wrongBtn.addEventListener("click", reviewWrongQuestions);
    }

    const grid = $("practicePalette");
    if (practice.list.length === 0) {
      grid.innerHTML =
        '<div class="muted small" style="grid-column:1/-1;text-align:center">Trống</div>';
      return;
    }

    grid.innerHTML = practice.list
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

    grid.querySelectorAll(".p-tile").forEach((btn) => {
      btn.addEventListener("click", () => {
        clearAutoNext();
        practice.index = Number(btn.dataset.pidx);
        // Always open fresh when clicking any tile (including current tile)
        resetCurrentEntry(practice.list[practice.index]);
        closeDrawer();
        renderPractice();
      });
    });

    const curTile = grid.querySelector(".p-tile.current");
    if (curTile) {
      curTile.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }

  // ==================== KEYBOARD SHORTCUTS ====================
  function handleKeydown(e) {
    const tag = (e.target?.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    if (!$("confirmModal").hidden) {
      if (e.key === "Escape") closeConfirm();
      return;
    }

    if (practice.list.length === 0) return;

    const q = practice.list[practice.index];
    const entry = ensureCurrentEntry(q);
    const locked = entry.submitted || entry.revealed;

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
      const dispIdx = Number(e.key) - 1;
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
    }
  }

  // ==================== INIT ====================
  function syncPrefCheckboxes() {
    $("optShuffleQ").checked = Boolean(state.prefs.shuffleQ);
    $("optShuffleA").checked = Boolean(state.prefs.shuffleA);
    $("optShowCount").checked = Boolean(state.prefs.showCount);
    $("optAutoNext").checked = Boolean(state.prefs.autoNext);
  }

  function init() {
    $("brandSub").textContent = `${QUESTIONS.length} câu hỏi trắc nghiệm`;
    applyTheme(state.theme);
    syncPrefCheckboxes();
    updateHeaderMastery();
    populateTopicSelect($("practiceTopic"));

    $("themeToggle").addEventListener("click", () => {
      applyTheme(state.theme === "dark" ? "light" : "dark");
    });
    $("resetAllBtn").addEventListener("click", resetAllProgress);
    $("retakeCurrentBtn").addEventListener("click", retakeCurrentSet);

    $("togglePracticeDrawer").addEventListener("click", openDrawer);
    $("closePracticeDrawer").addEventListener("click", closeDrawer);
    $("drawerBackdrop").addEventListener("click", closeDrawer);

    $("confirmCancelBtn").addEventListener("click", closeConfirm);
    $("confirmOkBtn").addEventListener("click", () => {
      const cb = confirmCallback;
      closeConfirm();
      if (cb) cb();
    });
    $("confirmModal").addEventListener("click", (e) => {
      if (e.target === $("confirmModal")) closeConfirm();
    });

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
      resetCurrentEntry(practice.list[practice.index] || null);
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

    document.addEventListener("keydown", handleKeydown);

    buildPracticeList(true);
  }

  init();
})();
