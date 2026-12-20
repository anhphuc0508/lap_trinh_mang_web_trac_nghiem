import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DOC_ID = "1j8GLEl0W6_pwFtvBHFjOogTMZnW2dOSarPMmucKt-4w";
const DOC_URL = `https://docs.google.com/document/d/${DOC_ID}/edit`;

const TOPICS = [
  { id: 1, start: 1, end: 32, name: "TCP & Kiểm soát tắc nghẽn" },
  { id: 2, start: 33, end: 95, name: "UDP tin cậy, ICMP, Raw Socket & Multicast" },
  { id: 3, start: 96, end: 143, name: "I/O Bất đồng bộ & Event Loop (io_uring, AIO)" },
  { id: 4, start: 144, end: 213, name: "IPC, Zero-Copy & Bộ nhớ chia sẻ (mmap, Pipe, UDS)" },
  { id: 5, start: 214, end: 276, name: "Streaming, Producer-Consumer & Backpressure" },
  { id: 6, start: 277, end: 319, name: "Java RMI & Giao tiếp phân tán" },
  { id: 7, start: 320, end: 364, name: "Web Services, SOAP, WSDL & JAX-WS" },
  { id: 8, start: 365, end: 382, name: "Bảo mật mạng, TLS/SSL & Chứng chỉ số" },
  { id: 9, start: 383, end: 407, name: "QUIC & HTTP/3" },
  { id: 10, start: 408, end: 444, name: "Cân bằng tải (Load Balancing & DSR)" },
  { id: 11, start: 445, end: 458, name: "Mạng ngang hàng P2P & DHT (Kademlia, Chord)" },
  { id: 12, start: 459, end: 492, name: "Connection Pooling (HikariCP, HttpClient)" },
  { id: 13, start: 493, end: 516, name: "Game Server & Mạng thời gian thực" },
  { id: 14, start: 517, end: 537, name: "Giao thức Email (SMTP, IMAP, POP3, MIME)" },
];

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT_DIR, "data");

function fetchDocJson() {
  const cmd = `gdocs readonly read ${DOC_ID} --json --comments=false`;
  const raw = execSync(cmd, {
    maxBuffer: 100 * 1024 * 1024,
    encoding: "utf8",
  });
  return JSON.parse(raw);
}

function getParagraphData(el) {
  const p = el.paragraph;
  const bullet = Boolean(p.bullet);
  let rawText = "";
  let boldNonWs = 0;
  let totalNonWs = 0;

  for (const pe of p.elements || []) {
    if (!pe.textRun) continue;
    const text = pe.textRun.content || "";
    const isBold = Boolean(pe.textRun.textStyle?.bold);
    const nonWsCount = text.replace(/\s+/g, "").length;
    if (nonWsCount > 0) {
      totalNonWs += nonWsCount;
      if (isBold) boldNonWs += nonWsCount;
    }
    rawText += text;
  }

  const text = rawText.replace(/\r?\n$/, "");
  const boldRatio = totalNonWs > 0 ? boldNonWs / totalNonWs : 0;
  return { bullet, text, boldRatio };
}

function findTopicId(seqId) {
  const topic = TOPICS.find((t) => seqId >= t.start && seqId <= t.end);
  if (!topic) {
    throw new Error(`No topic range configured for question id=${seqId}`);
  }
  return topic.id;
}

function parseQuestions(doc) {
  const body = doc.tabs?.length ? doc.tabs[0].documentTab.body : doc.body;
  const content = body?.content || [];

  const groups = [];
  let current = null;

  for (const el of content) {
    if (!el.paragraph) continue;
    const para = getParagraphData(el);
    const trimmed = para.text.trim();
    if (!trimmed) continue;

    if (!current && trimmed === "Ngân hàng câu hỏi Lập trình mạng") {
      continue;
    }

    if (!para.bullet) {
      if (current) groups.push(current);
      current = { questionRaw: trimmed, optionsRaw: [] };
    } else {
      if (!current) {
        throw new Error(`Found bulleted option before any question: ${trimmed}`);
      }
      current.optionsRaw.push({
        text: trimmed,
        boldRatio: para.boldRatio,
      });
    }
  }
  if (current) groups.push(current);

  const questions = groups.map((g, idx) => {
    const id = idx + 1;

    // Extract original doc label ("Câu 1." or "1-19.")
    const labelMatch = g.questionRaw.match(
      /^\s*((?:Câu\s+\d+)|(?:\d+-\d+))\s*[.:]\s*([\s\S]*)$/i
    );
    const docLabel = labelMatch ? labelMatch[1].replace(/\s+/g, " ").trim() : `Câu ${id}`;
    const questionText = (labelMatch ? labelMatch[2] : g.questionRaw).trim();

    if (g.optionsRaw.length !== 4) {
      throw new Error(
        `Question #${id} (${docLabel}) has ${g.optionsRaw.length} options (expected 4)`
      );
    }

    const options = [];
    const correct = [];

    g.optionsRaw.forEach((opt, optIdx) => {
      const trimmedOpt = opt.text.trim();
      const mdBoldMatch = trimmedOpt.match(/^\*\*([\s\S]+)\*\*$/);
      const isMarkdownBold = Boolean(mdBoldMatch);
      const isRichBold = opt.boldRatio >= 0.5;
      const isCorrect = isRichBold || isMarkdownBold;

      let cleaned = isMarkdownBold ? mdBoldMatch[1].trim() : trimmedOpt;
      cleaned = cleaned.replace(/^[A-D]\s*[.)]\s*/i, "").trim();

      if (!cleaned) {
        throw new Error(`Question #${id} (${docLabel}) option ${optIdx} is empty`);
      }
      if (cleaned.startsWith("**") || cleaned.endsWith("**")) {
        throw new Error(
          `Question #${id} (${docLabel}) option ${optIdx} still contains outer ** markers: ${cleaned}`
        );
      }

      options.push(cleaned);
      if (isCorrect) correct.push(optIdx);
    });

    if (!questionText) {
      throw new Error(`Question #${id} (${docLabel}) has empty question text`);
    }
    if (correct.length === 0) {
      throw new Error(`Question #${id} (${docLabel}) has 0 bold answers`);
    }

    const topicId = findTopicId(id);

    return {
      id,
      docLabel,
      topicId,
      type: correct.length > 1 ? "multi" : "single",
      question: questionText,
      options,
      correct,
    };
  });

  return questions;
}

function main() {
  console.log(`Fetching Google Doc ${DOC_ID}...`);
  const doc = fetchDocJson();
  const questions = parseQuestions(doc);

  // Strict validation assertions
  if (questions.length !== 537) {
    throw new Error(`Expected 537 questions, got ${questions.length}`);
  }

  const answerCountDist = { 1: 0, 2: 0, 3: 0, 4: 0 };
  let singleCount = 0;
  let multiCount = 0;

  for (const q of questions) {
    if (q.options.length !== 4) {
      throw new Error(`Q#${q.id}: options.length !== 4`);
    }
    if (!q.question || q.options.some((o) => !o)) {
      throw new Error(`Q#${q.id}: empty question or option`);
    }
    if (q.options.some((o) => o.startsWith("**") || o.endsWith("**"))) {
      throw new Error(`Q#${q.id}: leftover ** marker`);
    }
    if (q.correct.length < 1) {
      throw new Error(`Q#${q.id}: no correct answer`);
    }
    answerCountDist[q.correct.length] = (answerCountDist[q.correct.length] || 0) + 1;
    if (q.type === "multi") multiCount++;
    else singleCount++;
  }

  const topicsWithCounts = TOPICS.map((t) => ({
    id: t.id,
    name: t.name,
    start: t.start,
    end: t.end,
    count: questions.filter((q) => q.topicId === t.id).length,
  }));

  const payload = {
    meta: {
      title: "Ngân hàng câu hỏi Lập trình mạng",
      sourceDocId: DOC_ID,
      sourceDocTitle: doc.title || "Câu hỏi Lập Trình Mạng",
      sourceUrl: DOC_URL,
      syncedAt: new Date().toISOString(),
      totalQuestions: questions.length,
      singleCount,
      multiCount,
      answerCountDist,
    },
    topics: topicsWithCounts,
    questions,
  };

  fs.mkdirSync(DATA_DIR, { recursive: true });
  const jsonPath = path.join(DATA_DIR, "questions.json");
  const jsPath = path.join(DATA_DIR, "questions.js");

  fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2), "utf8");
  fs.writeFileSync(
    jsPath,
    `window.QUESTION_BANK = ${JSON.stringify(payload)};\n`,
    "utf8"
  );

  console.log("Sync complete!");
  console.log(
    `Total: ${questions.length} | Single: ${singleCount} | Multi: ${multiCount}`
  );
  console.log("Answer count distribution:", JSON.stringify(answerCountDist));
  if (
    answerCountDist[1] !== 410 ||
    answerCountDist[2] !== 64 ||
    answerCountDist[3] !== 63
  ) {
    console.warn(
      "NOTE: Answer count distribution differs from baseline (410 / 64 / 63). Source doc may have been updated."
    );
  }
  console.log(`Wrote ${jsonPath}`);
  console.log(`Wrote ${jsPath}`);

  console.log("\n--- Spot check ---");
  for (const spotId of [1, 19, 63, 536, 537]) {
    const q = questions.find((item) => item.id === spotId);
    console.log(
      `#${q.id} [${q.docLabel}] (Topic ${q.topicId}, ${q.type}, correct=${JSON.stringify(
        q.correct
      )}): ${q.question.slice(0, 90)}`
    );
    q.options.forEach((opt, i) => {
      const mark = q.correct.includes(i) ? "*" : " ";
      console.log(`   ${mark} ${String.fromCharCode(65 + i)}. ${opt.slice(0, 85)}`);
    });
  }
}

main();
