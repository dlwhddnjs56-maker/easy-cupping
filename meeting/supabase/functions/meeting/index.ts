// 회의록 앱 서버 함수 (Supabase Edge Function "meeting")
//
// 하는 일
//   tick    : 1분마다(스케줄러) 또는 앱에서 호출. 녹음 → 음성 인식 → 회의록 작성 단계를 한 칸씩 진행
//   send    : 회의록을 참석자에게 메일로 발송 (로그인한 본인 회의만)
//   check   : 설치 점검. 비밀값이 다 들어갔는지, 각 서비스에 연결되는지 확인
//   cleanup : 보관 기간이 지난 녹음 파일 삭제 (하루 한 번)
//
// 필요한 비밀값(Edge Function Secrets)
//   ANTHROPIC_API_KEY, CLOVA_INVOKE_URL, CLOVA_SECRET_KEY, GMAIL_USER, GMAIL_APP_PASSWORD
// 선택 비밀값
//   CLAUDE_MODEL(기본 claude-opus-5-5), CLAUDE_EFFORT(기본 medium), RETENTION_DAYS(기본 30)

import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.120.1";
import Anthropic from "npm:@anthropic-ai/sdk@1.22.0";
import nodemailer from "npm:nodemailer@10.6.7";

// ───────────────────────── 설정 ─────────────────────────

const env = (k: string, d = "") => (Deno.env.get(k) ?? d).trim();
const MODEL = () => env("CLAUDE_MODEL", "claude-opus-5-5");
const EFFORT = () => env("CLAUDE_EFFORT", "medium") as "low" | "medium" | "high" | "xhigh" | "max";
const RETENTION_DAYS = () => Number(env("RETENTION_DAYS", "30")) || 30;
const BUCKET = "recordings";
const MAX_ATTEMPTS = 3;
const TZ = "Asia/Seoul";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function serviceKey(): string {
  try {
    const keys = JSON.parse(env("SUPABASE_SECRET_KEYS", "{}"));
    if (keys && typeof keys.default === "string" && keys.default) return keys.default;
  } catch { /* 예전 방식 키 사용 */ }
  return env("SUPABASE_SERVICE_ROLE_KEY");
}

let _db: SupabaseClient | null = null;
function admin(): SupabaseClient {
  if (!_db) {
    _db = createClient(env("SUPABASE_URL"), serviceKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  return _db;
}

// ───────────────────────── 타입 ─────────────────────────

export type Attendee = { name: string; email: string };
export type Line = { s: number; e: number; spk: string; t: string };
export type SegmentRow = { seg: number; transcript: Line[] | null };
export type Minutes = {
  summary: string;
  agenda: { title: string; points: string[] }[];
  decisions: string[];
  pending: string[];
  action_items: { task: string; owner: string; due: string }[];
  next_meeting: string;
  speakers: { label: string; name: string; basis: string }[];
};
type Meeting = {
  id: string;
  owner: string;
  title: string;
  started_at: string;
  ended_at: string | null;
  attendees: Attendee[];
  status: string;
  attempts: number;
  speaker_names: Record<string, string>;
  minutes: Minutes | null;
};
type Settings = { sender_name: string; glossary: string; auto_send: boolean };

// ───────────────────────── 작은 도구 ─────────────────────────

const pad = (n: number, w: number) => String(n).padStart(w, "0");
export const segFolder = (owner: string, meetingId: string, seg: number) => `${owner}/${meetingId}/s${pad(seg, 3)}`;

export function hms(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  return `${pad(Math.floor(t / 3600), 2)}:${pad(Math.floor((t % 3600) / 60), 2)}:${pad(t % 60, 2)}`;
}

export function fmtDate(iso: string): string {
  const d = new Date(iso);
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("ko-KR", {
      timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short",
      hour: "2-digit", minute: "2-digit", hour12: false,
    }).formatToParts(d).map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}(${p.weekday}) ${p.hour}:${p.minute}`;
}

export function fmtRange(startIso: string, endIso: string | null): string {
  if (!endIso) return fmtDate(startIso);
  const mins = Math.round((Date.parse(endIso) - Date.parse(startIso)) / 60000);
  return `${fmtDate(startIso)} ~ ${fmtDate(endIso).slice(-5)} (${mins}분)`;
}

const esc = (s: string) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

export const isEmail = (s: string) => /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/.test(String(s ?? "").trim());

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function background(p: Promise<unknown>) {
  const safe = p.catch((e) => console.error("background error:", e));
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(safe);
}

// ───────────────────────── 녹취록 ─────────────────────────

/** CLOVA 결과의 segments를 저장용으로 줄인다. 시간은 회의 시작 기준(ms). */
// deno-lint-ignore no-explicit-any
export function compactClova(raw: any[], offsetMs: number): Line[] {
  return (raw ?? [])
    .filter((s) => typeof s?.text === "string" && s.text.trim())
    .map((s) => ({
      s: Number(s.start ?? 0) + offsetMs,
      e: Number(s.end ?? 0) + offsetMs,
      spk: String(s.speaker?.label ?? s.diarization?.label ?? "?"),
      t: String(s.textEdited || s.text).trim(),
    }));
}

/** 구간이 여러 개면 구간마다 화자 번호가 따로 매겨지므로 "구간-화자"로 구분한다. */
export function speakerKey(seg: number, spk: string, segCount: number): string {
  return segCount > 1 ? `${seg + 1}-${spk}` : spk;
}

export function speakerLabel(key: string, names: Record<string, string>, guesses: Record<string, string> = {}) {
  return (names[key] || "").trim() || (guesses[key] || "").trim() || `화자 ${key}`;
}

export function guessMap(minutes: Minutes | null): Record<string, string> {
  const m: Record<string, string> = {};
  for (const s of minutes?.speakers ?? []) if (s.name?.trim()) m[s.label] = s.name.trim();
  return m;
}

export function buildTranscript(
  rows: SegmentRow[],
  names: Record<string, string>,
  guesses: Record<string, string> = {},
): string {
  const sorted = [...rows].sort((a, b) => a.seg - b.seg);
  const out: string[] = [];
  for (const r of sorted) {
    for (const l of r.transcript ?? []) {
      const key = speakerKey(r.seg, l.spk, sorted.length);
      out.push(`[${hms(l.s)}] ${speakerLabel(key, names, guesses)}: ${l.t}`);
    }
  }
  return out.join("\n");
}

/** 용어집 → CLOVA 키워드 부스팅. 한 글자 단어와 한글·영문·숫자 외 문자가 섞인 단어는 CLOVA가 받지 않아 제외. */
export function glossaryWords(glossary: string): string[] {
  const seen = new Set<string>();
  for (const raw of String(glossary ?? "").split(/[\n,]/)) {
    const w = raw.trim();
    const spoken = w.includes("|") ? w.split("|")[1].trim() : w;
    if (spoken.replace(/\s/g, "").length < 2) continue;
    if (!/^[0-9A-Za-z가-힣\s|]+$/.test(w)) continue;
    seen.add(w);
    if (seen.size >= 500) break;
  }
  return [...seen];
}

// ───────────────────────── CLOVA Speech ─────────────────────────

function clovaBase(): string {
  return env("CLOVA_INVOKE_URL").replace(/\/+$/, "");
}

const EXT: Record<string, string> = { "audio/mp4": "m4a", "audio/aac": "aac", "audio/mpeg": "mp3", "audio/ogg": "ogg", "audio/wav": "wav", "audio/webm": "webm" };
export const extFor = (mime: string) => EXT[String(mime).split(";")[0].trim()] ?? "m4a";

async function clovaSubmit(audio: Uint8Array<ArrayBuffer>, mime: string, words: string[]): Promise<string> {
  // deno-lint-ignore no-explicit-any
  const params: Record<string, any> = {
    language: "ko-KR",
    completion: "async",
    // CLOVA는 작업이 끝나면 이 주소를 부른다. 결과는 tick이 상태 조회로 가져가므로 이 호출은 "깨우기" 용도.
    callback: `${env("SUPABASE_URL")}/functions/v1/meeting?action=tick`,
    wordAlignment: false,
    fullText: true,
    noiseFiltering: true,
    diarization: { enable: true },
  };
  if (words.length) params.boostings = [{ words: words.join(","), weight: 2 }];

  const fd = new FormData();
  fd.append("media", new Blob([audio], { type: mime.split(";")[0] }), `audio.${extFor(mime)}`);
  fd.append("params", JSON.stringify(params));
  fd.append("type", "application/json");

  const r = await fetch(`${clovaBase()}/recognizer/upload`, {
    method: "POST",
    headers: { "X-CLOVASPEECH-API-KEY": env("CLOVA_SECRET_KEY") },
    body: fd,
  });
  const text = await r.text();
  // deno-lint-ignore no-explicit-any
  let j: any = null;
  try { j = JSON.parse(text); } catch { /* 아래에서 처리 */ }
  if (!r.ok || !j?.token) {
    throw new Error(`음성 인식 요청 실패 (HTTP ${r.status}) ${j?.message ?? text.slice(0, 200)}`);
  }
  return j.token;
}

// deno-lint-ignore no-explicit-any
async function clovaStatus(token: string): Promise<any> {
  const r = await fetch(`${clovaBase()}/recognizer/${encodeURIComponent(token)}`, {
    headers: { "X-CLOVASPEECH-API-KEY": env("CLOVA_SECRET_KEY") },
  });
  const text = await r.text();
  try { return JSON.parse(text); } catch {
    return { result: r.ok ? "UNKNOWN" : "HTTP_ERROR", message: `HTTP ${r.status} ${text.slice(0, 200)}` };
  }
}

// ───────────────────────── Claude ─────────────────────────

export const MINUTES_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["summary", "agenda", "decisions", "pending", "action_items", "next_meeting", "speakers"],
  properties: {
    summary: { type: "string" },
    agenda: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["title", "points"],
        properties: { title: { type: "string" }, points: { type: "array", items: { type: "string" } } },
      },
    },
    decisions: { type: "array", items: { type: "string" } },
    pending: { type: "array", items: { type: "string" } },
    action_items: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["task", "owner", "due"],
        properties: { task: { type: "string" }, owner: { type: "string" }, due: { type: "string" } },
      },
    },
    next_meeting: { type: "string" },
    speakers: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "name", "basis"],
        properties: { label: { type: "string" }, name: { type: "string" }, basis: { type: "string" } },
      },
    },
  },
} as const;

const SYSTEM_PROMPT = `당신은 회의 녹취록을 읽고 회의록을 작성하는 담당자입니다. 이 회의록은 참석자 전원에게 메일로 발송되어 업무 기록과 후속 조치의 근거로 쓰입니다.

녹취록은 휴대폰으로 녹음한 음성을 음성 인식(STT)으로 옮긴 것이라 오탈자, 잘못 인식된 고유명사, 잘못 나뉜 화자가 섞여 있습니다. 앞뒤 맥락으로 뜻이 분명한 오인식은 바로잡아 쓰고, 용어집에 발음이 비슷한 단어가 있으면 용어집 표기를 따르세요. 뜻을 확정할 수 없는 부분은 지어내지 말고 빼거나 "(확인 필요)"를 붙이세요.

작성 기준
- 녹취록에 근거한 내용만 씁니다. 언급되지 않은 수치, 날짜, 담당자를 채워 넣지 않습니다.
- summary: 회의 목적과 핵심 결론을 3~5문장의 평서문으로.
- agenda: 논의 흐름에 따라 안건별로 묶습니다. points에는 핵심 의견, 근거, 수치, 반대 의견을 개조식으로 적습니다.
- decisions: 회의에서 합의되거나 확정된 것만. 의견만 나왔거나 "검토해 보자"로 끝난 것은 pending에 넣습니다.
- action_items: 누가, 무엇을, 언제까지. 담당자가 분명하지 않으면 owner는 "미정", 기한이 언급되지 않았으면 due는 "미정". "다음 주 금요일"처럼 상대적인 기한은 회의 날짜를 기준으로 YYYY-MM-DD(요일)로 바꾸고, 계산할 수 없으면 들은 표현 그대로 씁니다.
- next_meeting: 다음 회의 일정이 언급됐으면 적고, 없으면 빈 문자열.
- 개조식 문장은 "~함", "~하기로 함", "~필요" 형태로 간결하게 씁니다.
- 인사, 잡담, 회의와 관계없는 대화는 뺍니다.

화자 이름
- 사용자가 지정한 화자 이름이 있으면 그대로 씁니다.
- 지정되지 않은 화자는 참석자 명단과 대화 속 호칭(예: "김 매니저님 생각은요?" 다음에 답한 사람)으로 분명히 알 수 있을 때만 이름을 씁니다. 불확실하면 녹취록의 "화자 N" 표기를 그대로 씁니다.
- speakers에는 녹취록에 나온 화자 라벨(예: "1", "2-1")마다 추정 이름과 근거를 한 줄로 적습니다. 추정할 수 없으면 name은 빈 문자열로 둡니다.`;

export function buildUserContent(m: Meeting, transcript: string, glossary: string): string {
  const att = (m.attendees ?? []).map((a) => (a.name ? `${a.name} <${a.email}>` : a.email)).join(", ") || "(입력 없음)";
  const named = Object.entries(m.speaker_names ?? {}).filter(([, v]) => String(v).trim());
  return [
    "<meeting>",
    `회의명: ${m.title}`,
    `일시: ${fmtRange(m.started_at, m.ended_at)}`,
    `참석자: ${att}`,
    "</meeting>",
    "",
    "<glossary>",
    glossary.trim() || "(없음)",
    "</glossary>",
    "",
    "<speaker_names>",
    named.length ? named.map(([k, v]) => `화자 ${k} = ${v}`).join("\n") : "(지정 없음)",
    "</speaker_names>",
    "",
    "<transcript>",
    transcript,
    "</transcript>",
    "",
    "위 녹취록으로 회의록을 작성하세요.",
  ].join("\n");
}

async function writeMinutes(m: Meeting, transcript: string, glossary: string): Promise<Minutes> {
  const client = new Anthropic({ apiKey: env("ANTHROPIC_API_KEY") });
  const stream = client.beta.messages.stream({
    model: MODEL(),
    max_tokens: 32000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: EFFORT(), format: { type: "json_schema", schema: MINUTES_SCHEMA } },
    system: SYSTEM_PROMPT,
    messages: [{ role: "user", content: buildUserContent(m, transcript, glossary) }],
  });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === "refusal") {
    throw new Error(`Claude가 이 녹취록의 정리를 거절했습니다. ${msg.stop_details?.explanation ?? ""}`.trim());
  }
  if (msg.stop_reason === "max_tokens") {
    throw new Error("회의록이 너무 길어 중간에 끊겼습니다. 다시 시도하거나 회의를 나눠서 정리하세요.");
  }
  const text = msg.content.map((b) => (b.type === "text" ? b.text : "")).join("");
  const parsed = JSON.parse(text) as Minutes;
  console.log("claude usage", JSON.stringify(msg.usage));
  return parsed;
}

// ───────────────────────── 메일 ─────────────────────────

export function mailSubject(m: Meeting): string {
  return `[회의록] ${m.title} (${fmtDate(m.started_at).slice(0, 13)})`;
}

const list = (items: string[]) =>
  items.length ? `<ul style="margin:4px 0 0;padding-left:20px">${items.map((x) => `<li style="margin:2px 0">${esc(x)}</li>`).join("")}</ul>` : `<p style="margin:4px 0 0;color:#666">없음</p>`;

export function mailHtml(m: Meeting, mins: Minutes, senderName: string): string {
  const h = (t: string) => `<h3 style="font-size:15px;margin:22px 0 6px;padding-bottom:4px;border-bottom:1px solid #e5e5e5;color:#005b45">${esc(t)}</h3>`;
  const att = (m.attendees ?? []).map((a) => a.name || a.email).join(", ");
  const td = 'style="padding:6px 8px;border-bottom:1px solid #e5e5e5;vertical-align:top"';
  const th = 'style="padding:6px 8px;border-bottom:1px solid #86cab6;text-align:left;font-weight:600;background:#e8f3ef;color:#005b45"';
  const actions = mins.action_items.length
    ? `<table style="border-collapse:collapse;width:100%;font-size:14px"><tr><th ${th}>할 일</th><th ${th}>담당</th><th ${th}>기한</th></tr>${
      mins.action_items.map((a) => `<tr><td ${td}>${esc(a.task)}</td><td ${td}>${esc(a.owner)}</td><td ${td}>${esc(a.due)}</td></tr>`).join("")
    }</table>`
    : `<p style="margin:4px 0 0;color:#666">없음</p>`;
  const agenda = mins.agenda.map((a) => `<p style="margin:12px 0 0;font-weight:600">${esc(a.title)}</p>${list(a.points)}`).join("");
  return `<!doctype html><html><body style="margin:0;padding:16px;font-family:-apple-system,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;font-size:14px;line-height:1.6;color:#111">
<div style="max-width:720px">
<h2 style="font-size:19px;margin:0 0 10px;color:#005b45">${esc(m.title)}</h2>
<table style="border-collapse:collapse;font-size:14px">
<tr><td style="padding:2px 12px 2px 0;color:#666">일시</td><td>${esc(fmtRange(m.started_at, m.ended_at))}</td></tr>
<tr><td style="padding:2px 12px 2px 0;color:#666;vertical-align:top">참석자</td><td>${esc(att || "-")}</td></tr>
</table>
${h("요약")}<p style="margin:4px 0 0">${esc(mins.summary)}</p>
${h("결정 사항")}${list(mins.decisions)}
${mins.pending.length ? h("보류 · 추가 검토") + list(mins.pending) : ""}
${h("실행 항목")}${actions}
${h("안건별 논의")}${agenda || '<p style="margin:4px 0 0;color:#666">없음</p>'}
${mins.next_meeting ? h("다음 회의") + `<p style="margin:4px 0 0">${esc(mins.next_meeting)}</p>` : ""}
<p style="margin:28px 0 0;font-size:12px;color:#777">전체 녹취록은 첨부 파일에 있습니다. 음성 인식과 AI로 정리한 회의록이므로 사실과 다른 부분이 있으면 회신해 주세요.${senderName ? ` (작성: ${esc(senderName)})` : ""}</p>
</div></body></html>`;
}

export function mailText(m: Meeting, mins: Minutes): string {
  const b = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join("\n") : "- 없음");
  return [
    m.title,
    `일시: ${fmtRange(m.started_at, m.ended_at)}`,
    `참석자: ${(m.attendees ?? []).map((a) => a.name || a.email).join(", ")}`,
    "",
    "[요약]", mins.summary, "",
    "[결정 사항]", b(mins.decisions), "",
    ...(mins.pending.length ? ["[보류 · 추가 검토]", b(mins.pending), ""] : []),
    "[실행 항목]",
    mins.action_items.length ? mins.action_items.map((a) => `- ${a.task} / ${a.owner} / ${a.due}`).join("\n") : "- 없음",
    "",
    "[안건별 논의]",
    ...mins.agenda.flatMap((a) => [`* ${a.title}`, b(a.points), ""]),
    ...(mins.next_meeting ? ["[다음 회의]", mins.next_meeting, ""] : []),
    "전체 녹취록은 첨부 파일에 있습니다.",
  ].join("\n");
}

function mailer() {
  return nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user: env("GMAIL_USER"), pass: env("GMAIL_APP_PASSWORD").replace(/\s/g, "") },
  });
}

// ───────────────────────── DB 도우미 ─────────────────────────

async function getSettings(db: SupabaseClient, owner: string): Promise<Settings> {
  const { data } = await db.from("settings").select("sender_name,glossary,auto_send").eq("owner", owner).maybeSingle();
  return { sender_name: data?.sender_name ?? "", glossary: data?.glossary ?? "", auto_send: !!data?.auto_send };
}

/** 상태가 from일 때만 to로 바꾼다(동시에 두 번 처리되는 것 방지). 성공하면 바뀐 행을 돌려준다. */
async function claim(db: SupabaseClient, m: Meeting, from: string, to: string, lockMin: number): Promise<Meeting | null> {
  const { data, error } = await db.from("meetings")
    .update({ status: to, attempts: (m.attempts ?? 0) + 1, locked_until: new Date(Date.now() + lockMin * 60000).toISOString(), error: null })
    .eq("id", m.id).eq("status", from).select().maybeSingle();
  if (error) throw error;
  return data as Meeting | null;
}

async function fail(db: SupabaseClient, id: string, from: string, retryStatus: string, message: string) {
  console.error(`meeting ${id} failed at ${from}: ${message}`);
  await db.from("meetings")
    .update({ status: "error", error: message, retry_status: retryStatus, locked_until: null })
    .eq("id", id).eq("status", from);
}

async function loadSegmentAudio(db: SupabaseClient, owner: string, meetingId: string, seg: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const folder = segFolder(owner, meetingId, seg);
  const { data: files, error } = await db.storage.from(BUCKET).list(folder, { limit: 1000, sortBy: { column: "name", order: "asc" } });
  if (error) throw new Error(`녹음 파일 목록을 읽지 못했습니다: ${error.message}`);
  const names = (files ?? []).map((f) => f.name).filter((n) => /^p\d+\./.test(n)).sort();
  if (!names.length) return null;
  const parts: Uint8Array[] = [];
  for (const n of names) {
    const { data, error: e } = await db.storage.from(BUCKET).download(`${folder}/${n}`);
    if (e || !data) throw new Error(`녹음 조각 ${n}을 내려받지 못했습니다: ${e?.message ?? ""}`);
    parts.push(new Uint8Array(await data.arrayBuffer()));
  }
  const total = parts.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}

// ───────────────────────── 단계별 처리 ─────────────────────────

/** 시간 초과로 멈춘 작업을 되살린다. */
async function reclaimStale(db: SupabaseClient) {
  const { data } = await db.from("meetings").select("id,status,attempts")
    .in("status", ["submitting", "summarizing", "sending"]).lt("locked_until", new Date().toISOString());
  for (const m of data ?? []) {
    if (m.status === "sending") {
      await db.from("meetings").update({
        status: "review", locked_until: null,
        error: "메일 발송 결과를 확인하지 못했습니다. 보낸편지함을 확인한 뒤 필요하면 다시 발송하세요.",
      }).eq("id", m.id).eq("status", "sending");
      continue;
    }
    const back = m.status === "submitting" ? "uploaded" : "transcribed";
    if ((m.attempts ?? 0) >= MAX_ATTEMPTS) {
      await fail(db, m.id, m.status, back, `${m.status === "submitting" ? "음성 인식 요청" : "회의록 작성"} 단계가 ${MAX_ATTEMPTS}번 시간 초과로 실패했습니다.`);
    } else {
      await db.from("meetings").update({ status: back, locked_until: null }).eq("id", m.id).eq("status", m.status);
    }
  }
}

/** 음성 인식이 끝났는지 확인하고, 모든 구간이 끝난 회의는 다음 단계로 넘긴다. */
async function pollTranscriptions(db: SupabaseClient) {
  const { data: meetings } = await db.from("meetings").select("id,owner").eq("status", "transcribing");
  for (const m of meetings ?? []) {
    const { data: segs } = await db.from("meeting_segments").select("seg,status,stt_token,offset_ms,error").eq("meeting_id", m.id);
    for (const s of segs ?? []) {
      if (s.status !== "submitted" || !s.stt_token) continue;
      const r = await clovaStatus(s.stt_token);
      if (r.result === "COMPLETED") {
        s.status = "done";
        await db.from("meeting_segments").update({ status: "done", transcript: compactClova(r.segments, Number(s.offset_ms) || 0), error: null })
          .eq("meeting_id", m.id).eq("seg", s.seg);
      } else if (r.result !== "WAITING" && r.result !== "PROCESSING") {
        s.status = "failed";
        s.error = `음성 인식 실패: ${r.result} ${r.message ?? ""}`.trim();
        await db.from("meeting_segments").update({ status: "failed", error: s.error }).eq("meeting_id", m.id).eq("seg", s.seg);
      }
    }
    const failed = (segs ?? []).find((s) => s.status === "failed");
    if (failed) {
      await fail(db, m.id, "transcribing", "uploaded", failed.error ?? "음성 인식 실패");
    } else if ((segs ?? []).every((s) => s.status === "done")) {
      await db.from("meetings").update({ status: "transcribed", attempts: 0, locked_until: null }).eq("id", m.id).eq("status", "transcribing");
    }
  }
}

/** 업로드가 끝난 회의 하나를 음성 인식에 보낸다. 무거운 작업이라 했으면 true. */
async function submitOne(db: SupabaseClient): Promise<boolean> {
  const { data: m } = await db.from("meetings").select("*").eq("status", "uploaded").order("updated_at").limit(1).maybeSingle();
  if (!m) return false;
  const c = await claim(db, m as Meeting, "uploaded", "submitting", 10);
  if (!c) return false;
  try {
    const { data: segs } = await db.from("meeting_segments").select("seg,mime,status").eq("meeting_id", c.id).order("seg");
    if (!segs?.length) throw new Error("녹음 파일이 없습니다.");
    const words = glossaryWords((await getSettings(db, c.owner)).glossary);
    for (const s of segs) {
      if (s.status === "submitted" || s.status === "done") continue;
      const audio = await loadSegmentAudio(db, c.owner, c.id, s.seg);
      if (!audio) {
        await db.from("meeting_segments").update({ status: "done", transcript: [] }).eq("meeting_id", c.id).eq("seg", s.seg);
        continue;
      }
      const token = await clovaSubmit(audio, s.mime, words);
      await db.from("meeting_segments").update({ status: "submitted", stt_token: token, error: null }).eq("meeting_id", c.id).eq("seg", s.seg);
    }
    await db.from("meetings").update({ status: "transcribing", attempts: 0, locked_until: null }).eq("id", c.id).eq("status", "submitting");
  } catch (e) {
    await fail(db, c.id, "submitting", "uploaded", errMsg(e));
  }
  return true;
}

/** 음성 인식이 끝난 회의 하나의 회의록을 쓴다. */
async function summarizeOne(db: SupabaseClient) {
  const { data: m } = await db.from("meetings").select("*").eq("status", "transcribed").order("updated_at").limit(1).maybeSingle();
  if (!m) return;
  const c = await claim(db, m as Meeting, "transcribed", "summarizing", 7);
  if (!c) return;
  try {
    const { data: rows } = await db.from("meeting_segments").select("seg,transcript").eq("meeting_id", c.id);
    const transcript = buildTranscript((rows ?? []) as SegmentRow[], c.speaker_names ?? {});
    if (!transcript.trim()) throw new Error("녹음에서 인식된 말소리가 없습니다. 마이크 권한과 녹음 상태를 확인하세요.");
    const settings = await getSettings(db, c.owner);
    const minutes = await writeMinutes(c, transcript, settings.glossary);
    const { data: done } = await db.from("meetings")
      .update({ minutes, status: "review", attempts: 0, locked_until: null, error: null, retry_status: null })
      .eq("id", c.id).eq("status", "summarizing").select().maybeSingle();
    if (done && settings.auto_send && (c.attendees ?? []).some((a) => isEmail(a.email))) {
      try { await sendMeeting(db, c.id, null); } catch (e) { console.error("auto send failed", e); }
    }
  } catch (e) {
    await fail(db, c.id, "summarizing", "transcribed", errMsg(e));
  }
}

async function tick() {
  const db = admin();
  await reclaimStale(db);
  await pollTranscriptions(db);
  // 함수 한 번의 실행 시간 제한(무료 150초) 안에 끝나도록 무거운 작업은 한 번에 하나만
  const heavy = await submitOne(db);
  if (!heavy) await summarizeOne(db);
}

/** 회의록 메일 발송. userId가 있으면 그 사람의 회의인지 확인한다. */
async function sendMeeting(db: SupabaseClient, id: string, userId: string | null) {
  const { data: m } = await db.from("meetings").select("*").eq("id", id).maybeSingle();
  if (!m || (userId && m.owner !== userId)) throw new Error("회의를 찾을 수 없습니다.");
  if (!m.minutes) throw new Error("아직 회의록이 없습니다.");
  if (m.status !== "review" && m.status !== "sent") throw new Error("발송할 수 있는 상태가 아닙니다.");
  const prev = m.status;
  const recipients = (m.attendees as Attendee[] ?? []).filter((a) => isEmail(a.email));
  if (!recipients.length) throw new Error("메일 주소가 입력된 참석자가 없습니다.");
  const c = await claim(db, m as Meeting, prev, "sending", 3);
  if (!c) throw new Error("다른 곳에서 이미 처리 중입니다. 잠시 후 다시 확인하세요.");
  try {
    const settings = await getSettings(db, c.owner);
    const { data: rows } = await db.from("meeting_segments").select("seg,transcript").eq("meeting_id", c.id);
    const transcript = buildTranscript((rows ?? []) as SegmentRow[], c.speaker_names ?? {}, guessMap(c.minutes));
    const mins = c.minutes as Minutes;
    const from = env("GMAIL_USER");
    await mailer().sendMail({
      from: { name: settings.sender_name || from, address: from },
      to: recipients.map((a) => ({ name: a.name || a.email, address: a.email.trim() })),
      replyTo: from,
      subject: mailSubject(c),
      text: mailText(c, mins),
      html: mailHtml(c, mins, settings.sender_name),
      attachments: [{
        filename: `${c.title.replace(/[\\/:*?"<>|]/g, "_")}_녹취록.txt`,
        content: "\uFEFF" + `${c.title}\n${fmtRange(c.started_at, c.ended_at)}\n\n${transcript}\n`,
        contentType: "text/plain; charset=utf-8",
      }],
    });
    await db.from("meetings").update({
      status: "sent", sent_at: new Date().toISOString(), sent_to: recipients, attempts: 0, locked_until: null, error: null,
    }).eq("id", c.id);
    return { sent_to: recipients.length };
  } catch (e) {
    await db.from("meetings").update({ status: prev, locked_until: null, error: `메일 발송 실패: ${errMsg(e)}` }).eq("id", c.id);
    throw e;
  }
}

/** 보관 기간이 지난 녹음 파일 삭제 */
async function cleanup() {
  const db = admin();
  const cutoff = new Date(Date.now() - RETENTION_DAYS() * 86400000).toISOString();
  const { data } = await db.from("meetings").select("id,owner")
    .is("audio_deleted_at", null).lt("created_at", cutoff).in("status", ["review", "sent", "error"]).limit(50);
  for (const m of data ?? []) {
    const { data: segs } = await db.from("meeting_segments").select("seg").eq("meeting_id", m.id);
    for (const s of segs ?? []) {
      const folder = segFolder(m.owner, m.id, s.seg);
      const { data: files } = await db.storage.from(BUCKET).list(folder, { limit: 1000 });
      const paths = (files ?? []).map((f) => `${folder}/${f.name}`);
      if (paths.length) await db.storage.from(BUCKET).remove(paths);
    }
    await db.from("meetings").update({ audio_deleted_at: new Date().toISOString() }).eq("id", m.id);
  }
}

/** 설치 점검 */
async function check(sendTest: boolean) {
  const need = ["ANTHROPIC_API_KEY", "CLOVA_INVOKE_URL", "CLOVA_SECRET_KEY", "GMAIL_USER", "GMAIL_APP_PASSWORD"];
  const missing = need.filter((k) => !env(k));
  const out: Record<string, string> = {};
  out.secrets = missing.length ? `빠짐: ${missing.join(", ")}` : "OK";

  if (env("ANTHROPIC_API_KEY")) {
    try {
      await new Anthropic({ apiKey: env("ANTHROPIC_API_KEY") }).models.retrieve(MODEL());
      out.claude = "OK";
    } catch (e) {
      out.claude = e instanceof Anthropic.AuthenticationError ? "API 키가 올바르지 않습니다" : `연결 실패: ${errMsg(e)}`;
    }
  }
  if (env("CLOVA_INVOKE_URL") && env("CLOVA_SECRET_KEY")) {
    try {
      const r = await fetch(`${clovaBase()}/recognizer/connection-check`, { headers: { "X-CLOVASPEECH-API-KEY": env("CLOVA_SECRET_KEY") } });
      // 없는 작업 번호로 조회해서 "토큰 없음" 답이 오면 주소와 키가 맞는 것
      const t = await r.text();
      out.clova = /TOKEN/i.test(t)
        ? "OK"
        : r.status === 401 || r.status === 403
        ? "Secret Key가 올바르지 않습니다"
        : `확인 필요 (HTTP ${r.status}) ${t.slice(0, 120)}`;
    } catch (e) {
      out.clova = `연결 실패: ${errMsg(e)}`;
    }
  }
  if (env("GMAIL_USER") && env("GMAIL_APP_PASSWORD")) {
    try {
      const t = mailer();
      await t.verify();
      if (sendTest) {
        await t.sendMail({
          from: env("GMAIL_USER"), to: env("GMAIL_USER"),
          subject: "[회의록 앱] 메일 발송 점검", text: "이 메일이 보이면 회의록 메일 발송 설정이 끝난 것입니다.",
        });
        out.gmail = "OK (점검 메일을 보냈습니다)";
      } else out.gmail = "OK";
    } catch (e) {
      out.gmail = /Invalid login|BadCredentials|535/i.test(errMsg(e)) ? "Gmail 주소 또는 앱 비밀번호가 올바르지 않습니다" : `연결 실패: ${errMsg(e)}`;
    }
  }
  return out;
}

// ───────────────────────── 요청 처리 ─────────────────────────

async function userFrom(req: Request): Promise<string | null> {
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return null;
  const { data, error } = await admin().auth.getUser(jwt);
  return error ? null : data.user?.id ?? null;
}

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const url = new URL(req.url);
  // deno-lint-ignore no-explicit-any
  let body: any = {};
  let action = url.searchParams.get("action");
  if (!action) {
    try { body = await req.json(); } catch { body = {}; }
    action = body.action ?? "tick";
  }

  try {
    switch (action) {
      case "tick":
        background(tick());
        return json({ ok: true });
      case "cleanup":
        background(cleanup());
        return json({ ok: true });
      case "send": {
        const uid = await userFrom(req);
        if (!uid) return json({ error: "로그인이 필요합니다." }, 401);
        if (typeof body.meeting_id !== "string") return json({ error: "meeting_id가 없습니다." }, 400);
        return json(await sendMeeting(admin(), body.meeting_id, uid));
      }
      case "check": {
        const uid = await userFrom(req);
        if (!uid) return json({ error: "로그인이 필요합니다." }, 401);
        return json(await check(!!body.send_test));
      }
      default:
        return json({ error: "알 수 없는 요청입니다." }, 400);
    }
  } catch (e) {
    return json({ error: errMsg(e) }, 400);
  }
}

if (!Deno.env.get("MEETING_TEST")) Deno.serve(handler);
