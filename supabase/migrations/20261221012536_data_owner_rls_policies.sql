-- 담당자는 자기 규정만 조회/수정, 로그인 사용자는 카테고리 조회 가능
create policy "담당자는 자기 규정만 조회" on public.data
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy "담당자는 자기 규정만 수정" on public.data
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "로그인 사용자는 카테고리 조회 가능" on public.category
  for select to authenticated
  using (true);
