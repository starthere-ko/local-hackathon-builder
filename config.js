// Supabase Free Tier 연결 및 학교명 설정 (local-hackathon-builder · ap-northeast-2)
// - SCHOOL_NAME: 공급 학교/기관명을 입력하면 상단에 표시됩니다. 비워두면 "입력 예정"으로 보입니다.
//   (URL 파라미터 ?school=학교명 으로도 개별 지정 가능)
window.APP_CONFIG = Object.assign({
  SUPABASE_URL: "https://fdcichhwbvoefodskjcd.supabase.co",
  SUPABASE_ANON_KEY: "sb_publishable_pzetbkmwcbPvrZ2hi5t9gQ_GOg009uU",
  SCHOOL_NAME: ""
}, window.APP_CONFIG || {});
