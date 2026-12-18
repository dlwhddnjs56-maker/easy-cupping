// 실행: deno test --allow-env --allow-net --allow-read index_test.ts
Deno.env.set("MEETING_TEST", "1");
Deno.env.set("SUPABASE_URL", "http://localhost:54321");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test");

import { assert, assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import nodemailer from "npm:nodemailer@10.6.7";
import { SMTPServer } from "npm:smtp-server@3.14.0";

const m = await import("./index.ts");

const minutes = {
  summary: "원두 발주 주기를 주 2회로 바꾸기로 함.",
  agenda: [{ title: "원두 재고", points: ["에티오피아 재고 3kg <부족>", "케냐 소진 예상"] }],
  decisions: ["발주를 화·금 주 2회로 변경"],
  pending: ["디카페인 원두 교체 여부"],
  action_items: [{ task: "거래처에 발주 일정 변경 통보", owner: "김민수", due: "2026-12-22(월)" }],
  next_meeting: "",
  speakers: [{ label: "1", name: "김민수", basis: "호칭" }, { label: "2", name: "", basis: "" }],
};
const meeting = {
  id: "00000000-0000-0000-0000-000000000001",
  owner: "u1",
  title: "주간 운영 회의",
  started_at: "2026-12-18T05:00:00Z",
  ended_at: "2026-12-18T06:02:00Z",
  attendees: [{ name: "김민수", email: "minsu@example.com" }, { name: "", email: "lee@example.com" }],
  status: "review",
  attempts: 0,
  speaker_names: {},
  minutes,
};

Deno.test("CLOVA 결과를 회의 시작 기준 시간으로 줄인다", () => {
  const raw = [
    { start: 8160, end: 12950, text: "입장료가 얼마예요?", speaker: { label: "1", name: "A" } },
    { start: 13000, end: 14000, text: "  ", speaker: { label: "2" } },
    { start: 15000, end: 16000, text: "5천 원이에요", diarization: { label: "2" } },
  ];
  assertEquals(m.compactClova(raw, 60000), [
    { s: 68160, e: 72950, spk: "1", t: "입장료가 얼마예요?" },
    { s: 75000, e: 76000, spk: "2", t: "5천 원이에요" },
  ]);
});

Deno.test("구간이 여러 개면 화자를 구간별로 구분하고 이름을 붙인다", () => {
  const rows = [
    { seg: 1, transcript: [{ s: 3_600_000, e: 3_601_000, spk: "1", t: "이어서 말하면" }] },
    { seg: 0, transcript: [{ s: 5_000, e: 6_000, spk: "1", t: "시작합니다" }, { s: 7_000, e: 8_000, spk: "2", t: "네" }] },
  ];
  const text = m.buildTranscript(rows, { "1-1": "김민수" }, { "1-2": "이영희" });
  assertEquals(text.split("\n"), [
    "[00:00:05] 김민수: 시작합니다",
    "[00:00:07] 이영희: 네",
    "[01:00:00] 화자 2-1: 이어서 말하면",
  ]);
  assertEquals(m.buildTranscript([rows[1]], {}).split("\n")[0], "[00:00:05] 화자 1: 시작합니다");
});

Deno.test("용어집에서 CLOVA가 받지 않는 단어를 거른다", () => {
  const words = m.glossaryWords("에티오피아 구지\n콜드브루, 샷\nV60\n크래프톤|크래프톤\n#해시\n\n에티오피아 구지");
  assertEquals(words, ["에티오피아 구지", "콜드브루", "V60", "크래프톤|크래프톤"]);
});

Deno.test("한국 시간으로 일시를 쓴다", () => {
  assertEquals(m.fmtDate("2026-12-18T05:00:00Z"), "2026-12-18(금) 14:00");
  assertEquals(m.fmtRange("2026-12-18T05:00:00Z", "2026-12-18T06:02:00Z"), "2026-12-18(금) 14:00 ~ 15:02 (62분)");
  assertEquals(m.mailSubject(meeting), "[회의록] 주간 운영 회의 (2026-12-18(금))");
});

Deno.test("메일 본문은 HTML을 이스케이프하고 모든 항목을 담는다", () => {
  const html = m.mailHtml(meeting, minutes, "이종원");
  assertStringIncludes(html, "에티오피아 재고 3kg &lt;부족&gt;");
  for (const s of ["요약", "결정 사항", "보류 · 추가 검토", "실행 항목", "거래처에 발주 일정 변경 통보", "김민수, lee@example.com"]) {
    assertStringIncludes(html, s);
  }
  assert(!html.includes("다음 회의"));
  const text = m.mailText(meeting, minutes);
  assertStringIncludes(text, "- 거래처에 발주 일정 변경 통보 / 김민수 / 2026-12-22(월)");
});

Deno.test("구조화 출력 스키마: 모든 객체가 필수 항목과 additionalProperties=false를 갖춘다", () => {
  // deno-lint-ignore no-explicit-any
  const walk = (s: any) => {
    if (s.type === "object") {
      assertEquals(s.additionalProperties, false);
      assertEquals([...s.required].sort(), Object.keys(s.properties).sort());
      Object.values(s.properties).forEach(walk);
    }
    if (s.type === "array") walk(s.items);
  };
  walk(m.MINUTES_SCHEMA);
});

Deno.test("메일 주소 검사와 파일 확장자", () => {
  assert(m.isEmail(" a.b@krafton.com "));
  assert(!m.isEmail("a@b"));
  assert(!m.isEmail("홍길동"));
  assertEquals(m.extFor("audio/mp4;codecs=mp4a.40.2"), "m4a");
  assertEquals(m.extFor("audio/webm;codecs=opus"), "webm");
  assertEquals(m.segFolder("u", "mid", 2), "u/mid/s002");
});

Deno.test("요청 처리: CORS, 로그인 없는 발송 거부, 모르는 요청", async () => {
  const opt = await m.handler(new Request("http://x/meeting", { method: "OPTIONS" }));
  assertEquals(opt.headers.get("Access-Control-Allow-Origin"), "*");
  const send = await m.handler(new Request("http://x/meeting", { method: "POST", body: JSON.stringify({ action: "send", meeting_id: "x" }) }));
  assertEquals(send.status, 401);
  const bad = await m.handler(new Request("http://x/meeting", { method: "POST", body: JSON.stringify({ action: "nope" }) }));
  assertEquals(bad.status, 400);
});

Deno.test({
  name: "nodemailer가 Deno에서 한글 제목·본문·첨부를 보낸다 (로컬 SMTP)",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    let raw = "";
    const server = new SMTPServer({
      authOptional: true,
      disabledCommands: ["STARTTLS"],
      onData(stream: ReadableStream & { on: (e: string, f: (c?: Uint8Array) => void) => void }, _s: unknown, cb: () => void) {
        const chunks: Uint8Array[] = [];
        stream.on("data", (c) => chunks.push(c!));
        stream.on("end", () => { raw = new TextDecoder().decode(new Uint8Array(chunks.flatMap((c) => [...c]))); cb(); });
      },
    });
    await new Promise<void>((r) => server.listen(2526, "127.0.0.1", r));
    try {
      const t = nodemailer.createTransport({ host: "127.0.0.1", port: 2526, secure: false, ignoreTLS: true });
      await t.sendMail({
        from: { name: "이종원", address: "me@example.com" },
        to: meeting.attendees.map((a) => ({ name: a.name || a.email, address: a.email })),
        subject: m.mailSubject(meeting),
        text: m.mailText(meeting, minutes),
        html: m.mailHtml(meeting, minutes, "이종원"),
        attachments: [{ filename: "주간 운영 회의_녹취록.txt", content: "\uFEFF녹취록", contentType: "text/plain; charset=utf-8" }],
      });
      assertStringIncludes(raw, "To:");
      assertStringIncludes(raw, "minsu@example.com");
      assertStringIncludes(raw, "Subject: =?UTF-8?");
      assertStringIncludes(raw, "Content-Disposition: attachment");
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  },
});
