# 회의록 앱 설치 안내

휴대폰으로 회의를 녹음하면 서버가 음성 인식(CLOVA Speech)을 거쳐 Claude로 회의록을 만들고, 검토 후 참석자에게 메일로 보내는 앱입니다.
커핑 노트와 같은 방식(GitHub Pages 웹페이지 + Supabase)이고, 휴대폰 홈 화면에 추가해서 씁니다.

## 먼저 알아 둘 것

- 커핑 노트와 다른 새 Supabase 프로젝트를 씁니다. 녹음 파일을 다루므로 권한 구조를 분리했습니다.
- 직접 만들어야 하는 계정·키는 4가지입니다. 각각 어디에 넣는지 표로 정리했습니다.

| 준비물 | 어디서 | 넣는 곳 |
|---|---|---|
| Supabase 새 프로젝트 주소·Publishable key | supabase.com | `config.js` (공개되어도 되는 값) |
| CLOVA Speech Invoke URL·Secret Key | 네이버 클라우드 플랫폼 | Supabase Edge Function Secrets |
| Anthropic API 키 | console.anthropic.com | Supabase Edge Function Secrets |
| Gmail 앱 비밀번호 | Google 계정 보안 설정 | Supabase Edge Function Secrets |

- 비밀 키(CLOVA, Anthropic, Gmail)는 Supabase의 Secrets 화면에만 넣습니다. `config.js`나 채팅창에는 붙여 넣지 마세요.
- 메뉴 이름은 각 서비스가 화면을 바꾸면서 조금씩 달라질 수 있습니다. 비슷한 이름을 찾아 누르면 됩니다.

## 1단계. Supabase 새 프로젝트 만들기 (약 5분)

1. supabase.com에 로그인 → New project.
2. 이름은 `meeting`, Region은 Northeast Asia (Seoul), DB 비밀번호는 자동 생성으로 두고 만듭니다. 무료 플랜은 프로젝트 2개까지 무료입니다(커핑 노트 + 회의록).
3. 프로젝트가 준비되면 화면 위쪽 Connect 버튼을 눌러 두 값을 메모장에 복사해 둡니다.
   - 주소: `https://`로 시작하고 `.supabase.co`로 끝나는 값
   - Publishable key: `sb_publishable_`로 시작하는 값

## 2단계. 표와 권한 만들기 (약 3분)

1. 왼쪽 메뉴 SQL Editor를 엽니다.
2. `meeting/setup.sql` 파일 전체를 복사해 붙여 넣습니다.
3. 맨 아래 "스케줄러" 부분에서 `https://여기에-프로젝트주소.supabase.co` 두 군데를 1단계에서 복사한 주소로 바꿉니다.
   - 바꾸기 전: `url := 'https://여기에-프로젝트주소.supabase.co/functions/v1/meeting',`
   - 바꾼 뒤 예: `url := 'https://abcdefgh.supabase.co/functions/v1/meeting',`
4. Run을 누르고 Success가 나오면 됩니다. 빨간 글씨가 나오면 그대로 복사해서 클로드에게 보여 주세요.

이 SQL이 하는 일: 회의·녹음 구간·주소록·설정 표 생성, 본인 자료만 보이게 하는 권한 설정, 녹음 파일 보관함(비공개) 생성, 1분마다 처리 대기 중인 회의를 진행시키는 스케줄러 등록.

## 3단계. 로그인 계정 만들고 회원가입 막기 (약 2분)

1. 왼쪽 메뉴 Authentication → Users → Add user → Create new user.
2. 이메일과 비밀번호를 입력하고 Auto Confirm User를 체크한 뒤 만듭니다. 이 계정으로 앱에 로그인합니다.
3. Authentication → Sign In / Providers(또는 Providers)에서 Allow new users to sign up 스위치를 끄고 Save.

3번은 꼭 해 주세요. 켜 두면 주소를 아는 누구나 가입해서 녹음을 올릴 수 있고, 그 음성 인식·Claude 비용이 이 계정으로 청구됩니다.

## 4단계. config.js 고치기 (1분)

`meeting/config.js`의 따옴표 안 두 값을 1단계에서 복사한 값으로 바꿉니다.

```js
window.MEETING_CONFIG = {
  url: 'https://abcdefgh.supabase.co',
  anonKey: 'sb_publishable_xxxxxxxx'
};
```

## 5단계. 외부 서비스 키 준비

### 5-1. CLOVA Speech (음성 인식)

1. 네이버 클라우드 플랫폼(ncloud.com) 가입, 결제 수단 등록.
2. 콘솔 → Services → AI Services → CLOVA Speech → 도메인 생성. 종류는 장문 인식, 언어는 한국어.
3. 만든 도메인의 빌더(Builder)를 열고 설정 → 연동 정보에서 두 값을 복사합니다.
   - CLOVA Speech Invoke URL (`https://clovaspeech-gw.ncloud.com/external/v1/...` 형태)
   - Secret Key

요금은 사용 시간 기준입니다. 공식 요금표: ncloud.com의 CLOVA Speech 요금 안내. 화자 인식(화자 분리)을 켜 두었으므로 그 단가도 함께 확인하세요.

### 5-2. Anthropic API 키 (회의록 작성)

1. console.anthropic.com 로그인(claude.ai와 별도 계정) → Billing에서 크레딧 충전.
2. API Keys → Create Key → 키를 복사합니다(`sk-ant-`로 시작, 한 번만 보입니다).

### 5-3. Gmail 앱 비밀번호 (메일 발송)

회의록은 이 Gmail 주소에서 참석자에게 발송됩니다. 보낸 메일은 Gmail 보낸편지함에 남습니다.

1. Google 계정 → 보안 → 2단계 인증을 켭니다(앱 비밀번호는 2단계 인증이 켜져 있어야 만들 수 있습니다).
2. myaccount.google.com/apppasswords 에서 앱 이름을 `회의록`으로 입력하고 만들기.
3. 나오는 16자리 비밀번호를 복사합니다. 평소 Gmail 비밀번호가 아니라 이 16자리를 씁니다.

## 6단계. 서버 함수 올리기 (약 5분)

1. Supabase 왼쪽 메뉴 Edge Functions → Deploy a new function → Via Editor.
2. 함수 이름을 정확히 `meeting`으로 입력합니다.
3. 편집 칸의 예제 코드를 모두 지우고 `meeting/supabase/functions/meeting/index.ts` 파일 전체를 붙여 넣은 뒤 Deploy function.
4. 배포된 `meeting` 함수를 눌러 상세 화면의 Details(또는 Settings) 탭에서 JWT 검증 스위치(Verify JWT / Enforce JWT verification 등)를 끄고 저장합니다.
   - 끄는 이유: 1분마다 도는 스케줄러와 CLOVA가 로그인 없이 이 함수를 부르기 때문입니다. 메일 발송과 연결 점검은 함수 안에서 로그인 여부를 직접 확인합니다.
5. Edge Functions → Secrets(또는 Manage secrets)에서 아래 5개를 하나씩 추가합니다. Name은 정확히 이대로, Value는 5단계에서 복사한 값입니다.

| Name | Value |
|---|---|
| `CLOVA_INVOKE_URL` | CLOVA Speech Invoke URL |
| `CLOVA_SECRET_KEY` | CLOVA Speech Secret Key |
| `ANTHROPIC_API_KEY` | Anthropic API 키 |
| `GMAIL_USER` | 보내는 Gmail 주소 (예: `abc@gmail.com`) |
| `GMAIL_APP_PASSWORD` | Gmail 앱 비밀번호 16자리 |

선택 항목(넣지 않으면 기본값): `CLAUDE_MODEL`(기본 `claude-opus-5-5`), `CLAUDE_EFFORT`(기본 `medium`), `RETENTION_DAYS`(녹음 파일 보관 일수, 기본 30).

## 7단계. 웹페이지 올리기

이 저장소는 커핑 노트용으로 GitHub Pages가 이미 켜져 있으므로, `meeting` 폴더가 main 브랜치에 들어가면 아래 주소로 열립니다.

`https://내아이디.github.io/easy-cupping/meeting/`

커핑 노트는 그대로 `https://내아이디.github.io/easy-cupping/`에서 열립니다.

## 8단계. 휴대폰에 설치하고 점검하기

1. 휴대폰 브라우저로 7단계 주소를 엽니다.
   - 아이폰: Safari → 공유 버튼 → 홈 화면에 추가
   - 안드로이드: Chrome → 오른쪽 위 메뉴 → 홈 화면에 추가(또는 앱 설치)
2. 홈 화면의 회의록 아이콘으로 열고, 3단계에서 만든 계정으로 로그인합니다.
3. 설정 → 연결 점검을 누릅니다. 네 줄이 모두 OK면 설치가 끝난 것입니다.
4. 점검 메일 나에게 보내기를 눌러 Gmail로 메일이 오는지 확인합니다.
5. 처음 녹음할 때 마이크 권한을 묻습니다. 허용을 누르세요.

## 9단계. 실제 사용 전 확인 (계획서 0단계)

실제 회의에 쓰기 전에 아래를 한 번씩 해 보세요. 결과를 알려 주시면 필요한 부분을 고치겠습니다.

| 확인 | 방법 | 정상 |
|---|---|---|
| 녹음 형식 | 설정 화면 맨 아래 "녹음 형식" | `audio/mp4`로 시작 |
| 긴 녹음 | 화면을 켠 채로 30분 이상 녹음 | 중단 경고 없이 끝남 |
| 중단 복구 | 녹음 중 다른 앱으로 잠깐 넘어갔다 돌아오기 | 중단되면 "이어서 녹음" 버튼이 뜨고, 누르면 이어짐 |
| 음성 인식 | 5분 정도 실제 대화를 녹음해 회의록 생성 | 녹취록에 화자가 나뉘어 표시 |
| 메일 | 내 주소를 참석자로 넣고 발송 | 회의록 본문 + 녹취록 첨부 파일 도착 |

## 쓰는 법 요약

1. 새 회의 녹음 → 회의명, 참석자(이름·메일) 입력 → 녹음 시작
2. 녹음 중에는 화면을 켠 채로 둡니다. 녹음은 1분마다 서버로 자동 저장되고, 인터넷이 끊겨도 휴대폰에 저장해 두었다가 연결되면 올립니다.
3. 녹음 종료 → 앱을 닫아도 서버에서 음성 인식과 회의록 작성이 진행됩니다(1시간 회의 기준 수 분).
4. 목록에 "검토 대기"가 뜨면 열어서 내용, 화자 이름, 받는 사람을 확인·수정
5. 참석자에게 메일 보내기

용어집(설정 화면)에 거래처명, 원두명, 메뉴명, 사람 이름을 적어 두면 인식률이 올라갑니다.

## 문제가 생겼을 때

| 증상 | 확인할 것 |
|---|---|
| 첫 화면에 "config.js에 … 들어가지 않았습니다" | 4단계 값이 맞는지, main 브랜치에 올라갔는지 |
| 로그인이 안 됨 | 3단계에서 Auto Confirm User를 체크했는지 |
| 연결 점검에서 "서버함수 연결 실패" | 6단계 함수 이름이 `meeting`인지, JWT 검증 스위치를 껐는지 |
| "음성 인식 대기"에서 오래 멈춤 | 2단계 SQL의 프로젝트 주소 두 군데를 바꿨는지. 바꾸지 않았다면 고쳐서 SQL을 다시 실행 |
| "음성 인식 요청 실패" 오류 | 연결 점검의 CLOVA 줄, 네이버 클라우드 결제 상태 |
| "Gmail 주소 또는 앱 비밀번호가 올바르지 않습니다" | 앱 비밀번호 16자리를 넣었는지(평소 비밀번호 아님) |
| 그 외 오류 | 오류 화면의 빨간 글씨와 Supabase → Edge Functions → meeting → Logs 내용을 클로드에게 보여 주세요 |

## 개발자용

- 서버 함수 테스트: `cd meeting/supabase/functions/meeting && deno test --allow-env --allow-net --allow-read --allow-sys index_test.ts`
- CLI로 배포하려면: `npx supabase login` 후 `meeting` 폴더에서 `npx supabase functions deploy meeting --project-ref 프로젝트ID --use-api` (`supabase/config.toml`에 JWT 검증 끔 설정이 들어 있음)
- 처리 단계: recording → uploaded → submitting → transcribing → transcribed → summarizing → review → sending → sent. 각 단계는 상태를 조건부로 바꾸는 방식으로 잠가서 스케줄러와 앱이 동시에 불러도 두 번 처리되지 않습니다.
