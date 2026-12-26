// Supabase Free Tier 연결 및 서비스 설정 (v5)
// - SCHOOL_NAME: 공급 학교/기관명을 입력하면 상단에 표시됩니다.
//   비워두고 비로그인일 때는 "Starthere 체험판", 로그인 후에는 팀 학교명이 표시됩니다.
//   (URL 파라미터 ?school=학교명 으로도 지정 가능)
// - AUTH_IDENTIFIER_MODE: 'student_code' (기본: 학번 또는 닉네임) | 'phone' (전화번호 호환)
// - SLIDE_PHOTO_BUCKET: 4단계 발표 사진 체크리스트용 Private Storage 버킷명
window.APP_CONFIG = Object.assign({
  SUPABASE_URL: "https://fdcichhwbvoefodskjcd.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_pzetbkmwcbPvrZ2hi5t9gQ_GOg009uU",
  SCHOOL_NAME: "",
  AUTH_IDENTIFIER_MODE: "student_code",
  SLIDE_PHOTO_BUCKET: "team-slide-photos"
}, window.APP_CONFIG || {});
