-- 016: inquiries — 선수 문의 (마이 → 설정 → 문의하기)
--
-- 선수가 앱 안에서 쓴 문의·불편 사항. 운영진은 /admin/inquiries 에서 본다.
--
-- 설계 노트
--  · RLS 정책을 일부러 하나도 만들지 않는다. 읽기·쓰기 모두 서버 API가
--    service-role 로 하고(본인 확인은 API가 세션으로), 클라이언트가 직접
--    건드리면 하루 10건 제한이 무력해진다.
--  · id 는 폰에서 만든다 — 전송이 끊겨 다시 보내도 같은 문의가 두 번 쌓이지 않게.
--  · recent_clips: 보내는 순간 직전에 본 clip_id 최대 3개.
--
-- 실행: Supabase Dashboard → SQL Editor 에 붙여넣고 Run (여러 번 실행해도 안전)

create table if not exists public.inquiries (
  id            uuid primary key default gen_random_uuid(),
  player_id     uuid not null references public.profiles(id) on delete cascade,
  kind          text not null check (kind in ('bug', 'question', 'idea')),
  message       text not null check (char_length(message) between 1 and 500),
  status        text not null default 'new' check (status in ('new', 'read', 'done')),
  device        text,
  app_version   text,
  recent_clips  text[] not null default '{}',
  created_at    timestamptz not null default now()
);

alter table public.inquiries enable row level security;
revoke all on public.inquiries from anon, authenticated;
grant select, insert, update, delete on public.inquiries to service_role;

create index if not exists inquiries_created_idx on public.inquiries (created_at desc);
create index if not exists inquiries_player_created_idx on public.inquiries (player_id, created_at desc);
