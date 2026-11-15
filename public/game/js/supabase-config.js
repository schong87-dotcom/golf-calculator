// Supabase 접속 정보. anon(publishable) key는 브라우저에 공개되는 것이 정상이며, 실제 보호는 RLS가 한다.
// service_role key는 절대 여기에 넣지 않는다.
// 2026-11-15 : 쟈베스업무관리시스템이 옛 프로젝트(cgkocnezpitydxrflxom)를 혼자 쓰게 하려고
// 이 앱모음이 yun-secretary 프로젝트(rigjtnxlxiuxcopymdcc)로 옮겨 왔다.
window.SUPABASE_CONFIG = {
  url: 'https://rigjtnxlxiuxcopymdcc.supabase.co',
  anonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJpZ2p0bnhseGl1eGNvcHltZGNjIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODY3NTIyNDYsImV4cCI6MjEwMjMyODI0Nn0.Z3KQpmGQjlcU0GkXk8elHw-pVHWalgG3L4rSlu_7YZ0',
};
