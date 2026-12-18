// 회의록 앱 Supabase 연결 정보. 따옴표 안 두 값만 바꾸면 됩니다.
// 커핑 노트와 다른, 회의록용 새 Supabase 프로젝트의 값을 넣으세요.
// Supabase 프로젝트 화면 위쪽 Connect 버튼을 누르면 두 값이 같이 나옵니다.
// url     : https://xxxx.supabase.co 형태의 주소
// anonKey : sb_publishable_ 로 시작하는 Publishable key
// secret 키, service_role 키, DB 비밀번호, API 키들은 절대 넣지 마세요. 이 파일은 누구나 볼 수 있습니다.
window.MEETING_CONFIG = {
  url: 'https://여기에-프로젝트주소.supabase.co',
  anonKey: '여기에-publishable-key'
};
