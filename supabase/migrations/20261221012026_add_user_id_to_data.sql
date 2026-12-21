-- 규정 담당자(auth.users) 연결
alter table public.data add column user_id uuid references auth.users(id) on delete set null;
create index data_user_id_idx on public.data (user_id);
